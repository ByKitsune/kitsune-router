// A Claude stream translated to OpenAI chat chunks must surface the prompt-cache
// split to the client and log it without double-counting. Observed on a live
// gateway: Anthropic answered input_tokens=13 / cache_read_input_tokens=22548,
// the client received prompt_tokens=24561 with no prompt_tokens_details (cache
// billed at full price by the caller), and the usage log recorded 45109 prompt
// tokens (cache folded into an already cache-inclusive prompt).
import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/usageDb.js", () => ({
  saveRequestUsage: vi.fn(),
  appendRequestLog: vi.fn(),
  saveRequestDetail: vi.fn(),
  trackPendingRequest: vi.fn(),
}));

import { claudeToOpenAIResponse } from "../../open-sse/translator/response/claude-to-openai.js";
import { canonicalizeUsage, filterUsageForFormat, normalizeUsage } from "../../open-sse/utils/usageTracking.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

function runStream(state) {
  const start = claudeToOpenAIResponse({
    type: "message_start",
    message: {
      id: "msg_011abc",
      model: "claude-opus-5",
      usage: { input_tokens: 13, output_tokens: 1, cache_read_input_tokens: 22548, cache_creation_input_tokens: 0 },
    },
  }, state);
  const delta = claudeToOpenAIResponse({
    type: "message_delta",
    delta: { stop_reason: "end_turn" },
    usage: { output_tokens: 6 },
  }, state);
  return { start, final: delta.at(-1) };
}

describe("claude -> openai stream usage keeps the cache split", () => {
  it("final chunk carries a cache-inclusive prompt and prompt_tokens_details.cached_tokens", () => {
    const { final } = runStream({});
    expect(final.usage).toEqual({
      prompt_tokens: 22561,
      completion_tokens: 6,
      total_tokens: 22567,
      prompt_tokens_details: { cached_tokens: 22548, cache_creation_tokens: 0 },
    });
  });

  it("keeps measured prompt and cache counts in the client-facing OpenAI usage", () => {
    const state = {};
    runStream(state);
    const client = filterUsageForFormat(state.usage, FORMATS.OPENAI);
    expect(client.prompt_tokens_details).toEqual({ cached_tokens: 22548, cache_creation_tokens: 0 });
    expect(client.cached_tokens).toBe(22548);
    expect(client.prompt_tokens).toBe(22561);
    expect(client.cache_read_input_tokens).toBeUndefined();
  });

  it("state.usage canonicalizes for logging without folding the cache twice", () => {
    const state = {};
    runStream(state);
    const logged = canonicalizeUsage(state.usage);
    expect(logged.prompt_tokens).toBe(22561);
    expect(logged.cached_tokens).toBe(22548);
    expect(logged.cache_creation_input_tokens).toBe(0);
  });

  it("reports a cache write on the first turn", () => {
    const state = {};
    claudeToOpenAIResponse({
      type: "message_start",
      message: { id: "msg_1", model: "m", usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 500 } },
    }, state);
    const final = claudeToOpenAIResponse({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } }, state).at(-1);
    expect(final.usage.prompt_tokens).toBe(510);
    expect(final.usage.prompt_tokens_details).toEqual({ cached_tokens: 0, cache_creation_tokens: 500 });
    expect(canonicalizeUsage(state.usage).prompt_tokens).toBe(510);
  });

  it("maps normalized native cache counters to OpenAI details without changing token totals", () => {
    const native = { input_tokens: 100, output_tokens: 7, cache_read_input_tokens: 5000, cache_creation_input_tokens: 300 };
    const client = filterUsageForFormat(normalizeUsage(native), FORMATS.OPENAI);
    expect(client).toEqual({
      prompt_tokens: 100,
      completion_tokens: 7,
      prompt_tokens_details: { cached_tokens: 5000, cache_creation_tokens: 300 },
    });
    expect(filterUsageForFormat(native, FORMATS.CLAUDE)).toEqual(native);
  });

  it.each([
    [{ cached_tokens: 0, audio_tokens: 9 }, { cached_tokens: 0, audio_tokens: 9, cache_creation_tokens: 300 }],
    [{ cached_tokens: 40, cache_creation_tokens: 0 }, { cached_tokens: 40, cache_creation_tokens: 0 }],
  ])("fills only missing details while preserving supplied zero counters (%j)", (details, expected) => {
    const usage = {
      prompt_tokens: 5400,
      completion_tokens: 7,
      total_tokens: 5407,
      cache_read_input_tokens: 5000,
      cache_creation_input_tokens: 300,
      prompt_tokens_details: { ...details },
    };
    const client = filterUsageForFormat(usage, FORMATS.OPENAI);
    expect(client.prompt_tokens_details).toEqual(expected);
    expect(usage.prompt_tokens_details).toEqual(details);
    expect(client.prompt_tokens).toBe(5400);
    expect(client.total_tokens).toBe(5407);
  });
});
