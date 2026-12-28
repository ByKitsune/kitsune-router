import { describe, expect, it, vi } from "vitest";
import { FORMATS as F } from "open-sse/translator/formats.js";
import { initState, translateResponse } from "open-sse/translator/index.js";
import { buildUsage, mergeClaudeUsage, toClaudeUsage, toGeminiUsage, toOpenAIUsage } from "open-sse/translator/concerns/usage.js";
import { toResponsesUsage } from "open-sse/translator/concerns/responsesUsage.js";
import { createSSEStream } from "open-sse/utils/stream.js";
import { canonicalizeUsage, extractUsage, mergeUsageSnapshot, normalizeUsage } from "open-sse/utils/usageTracking.js";
import { hasIncurredUsage } from "open-sse/utils/incurredUsage.js";
import { calculateCostFromTokens } from "open-sse/providers/pricing.js";

vi.mock("@/lib/usageDb.js", () => ({ appendRequestLog: async () => {} }));

const json = value => JSON.parse(JSON.stringify(value));
const canonical = value => canonicalizeUsage(normalizeUsage(json(value)));
const start = usage => ({ type: "message_start", message: { id: "msg_fixture", model: "test", usage } });
const delta = (usage, final = false) => ({ type: "message_delta", delta: final ? { stop_reason: "end_turn" } : {}, usage });
const stop = { type: "message_stop" };
const chat = { choices: [{ index: 0, delta: { content: "answer" }, finish_reason: "stop" }] };

async function stream(targetFormat, sourceFormat, records) {
  const complete = vi.fn();
  const input = new Response(records.map(event => `data: ${JSON.stringify(event)}\n\n`).join(""));
  const wire = await new Response(input.body.pipeThrough(createSSEStream({
    targetFormat, sourceFormat, provider: "fixture", onStreamComplete: complete,
  }))).text();
  const events = wire.split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
  expect(complete).toHaveBeenCalledOnce();
  const [, usage, , outcome] = complete.mock.calls[0];
  expect(outcome.failed).toBe(false);
  return { events, tokens: canonical(usage) };
}

const nativeClaude = {
  input_tokens: "14", cache_read_input_tokens: "60", cache_creation_input_tokens: "26",
  cache_creation: { ephemeral_5m_input_tokens: "0", ephemeral_1h_input_tokens: "26" },
  output_tokens: "12", output_tokens_details: { thinking_tokens: "7" },
};
const expectedClaude = {
  prompt_tokens: 100, completion_tokens: 12, total_tokens: 112, cached_tokens: 60,
  cache_creation_input_tokens: 26, cache_creation_5m_tokens: 0, cache_creation_1h_tokens: 26, reasoning_tokens: 7,
};

describe("native counters survive format and JSON boundaries", () => {
  it("counts Claude cache writes and measured thinking once through Messages, Chat and buffered Responses", () => {
    const upstream = structuredClone(nativeClaude);
    let usage = toOpenAIUsage(upstream, "claude");
    for (let round = 0; round < 3; round++) {
      expect(canonical(usage)).toEqual(expectedClaude);
      const response = json(toResponsesUsage(usage, true));
      expect(response).toEqual({ input_tokens: 100, output_tokens: 12, total_tokens: 112,
        input_tokens_details: { cached_tokens: 60, cache_creation_tokens: 26, cache_creation_5m_tokens: 0, cache_creation_1h_tokens: 26 },
        output_tokens_details: { reasoning_tokens: 7 } });
      const messages = json(toClaudeUsage(response, "responses"));
      expect(messages).toMatchObject({ input_tokens: 14, output_tokens: 12, cache_read_input_tokens: 60,
        cache_creation_input_tokens: 26, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 26 } });
      usage = toOpenAIUsage(messages, "claude");
    }
    expect(upstream).toEqual(nativeClaude);
  });

  it("compares normalized numeric counters rather than concatenating cache subsets", () => {
    const wire = buildUsage({ promptTokens: "100", completionTokens: "12", totalTokens: "112", cachedTokens: "60",
      cacheCreationTokens: "26", cacheCreation5mTokens: "0", cacheCreation1hTokens: "26", reasoningTokens: "7" });
    expect(canonical(wire)).toEqual(expectedClaude);
    expect(wire.prompt_tokens_details).toEqual({ cached_tokens: 60, cache_creation_tokens: 26,
      cache_creation_5m_tokens: 0, cache_creation_1h_tokens: 26 });
  });

  it("keeps OpenAI 30m/12h writes in accounting when the destination cannot name them", async () => {
    const usage = { input_tokens: "100", output_tokens: "12", total_tokens: "112", input_tokens_details: {
      cached_tokens: "60", cache_write_tokens: 30, cache_write_tokens_details: { ttl_30m_tokens: 0, ttl_12h_tokens: 30 },
    }, output_tokens_details: { reasoning_tokens: "7" } };
    const expected = { prompt_tokens: 100, completion_tokens: 12, total_tokens: 112, cached_tokens: 60,
      cache_creation_input_tokens: 0, cache_write_tokens: 30, cache_write_30m_tokens: 0, cache_write_12h_tokens: 30, reasoning_tokens: 7 };
    let projected = toOpenAIUsage(usage, "codex");
    for (let round = 0; round < 3; round++) {
      expect(canonical(projected)).toEqual(expected);
      projected = toOpenAIUsage(json(toResponsesUsage(projected)), "responses");
    }
    const result = await stream(F.OPENAI_RESPONSES, F.CLAUDE, [{ type: "response.completed", response: {
      id: "resp_fixture", status: "completed", output: [], usage,
    } }]);
    expect(result.tokens).toEqual(expected);
    expect(result.events.at(-2).usage).toEqual({ input_tokens: 40, output_tokens: 12, cache_read_input_tokens: 60, reasoning_tokens: 7 });
    expect(result.events.at(-1).type).toBe("message_stop");
  });

  it("gives primary detail zeroes priority over stale compatibility fields in each direction", () => {
    const report = { prompt_tokens: "14", completion_tokens: "8", prompt_tokens_details: { cached_tokens: 0 },
      completion_tokens_details: { reasoning_tokens: "0" }, cached_tokens: 11, prompt_cache_hit_tokens: 10,
      reasoning_tokens: 7, input_tokens_details: { cached_tokens: 9 }, output_tokens_details: { reasoning_tokens: 6 } };
    expect(toGeminiUsage(report)).toEqual({ promptTokenCount: 14, candidatesTokenCount: 8, totalTokenCount: 22,
      cachedContentTokenCount: 0, thoughtsTokenCount: 0 });
    expect(toClaudeUsage(report, "openai")).toEqual({ input_tokens: 14, output_tokens: 8, reasoning_tokens: 0 });
    expect(toOpenAIUsage(report, "responses")).toMatchObject({ prompt_tokens_details: { cached_tokens: 9 },
      completion_tokens_details: { reasoning_tokens: 6 } });
  });

  it.each([
    ["openai", { prompt_tokens: 100, completion_tokens: 12,
      input_tokens_details: { cached_tokens: "60" }, output_tokens_details: { reasoning_tokens: "7" } }],
    ["responses", { input_tokens: 100, output_tokens: 12,
      prompt_tokens_details: { cached_tokens: "60" }, completion_tokens_details: { reasoning_tokens: "7" } }],
  ])("recognizes alternate detail names when a compatible %s provider mixes dialects", (kind, report) => {
    const projected = toOpenAIUsage(report, kind);
    expect(canonical(projected)).toMatchObject({ prompt_tokens: 100, completion_tokens: 12, total_tokens: 112,
      cached_tokens: 60, reasoning_tokens: 7 });
    expect(toClaudeUsage(json(projected), "openai")).toEqual({
      input_tokens: 40, output_tokens: 12, cache_read_input_tokens: 60, reasoning_tokens: 7,
    });
  });

  it("validates native cache writes against Responses input rather than a stale Chat zero", () => {
    const raw = { input_tokens: "100", output_tokens: 8, prompt_tokens: 0, completion_tokens: 0,
      input_tokens_details: { cached_tokens: "80", cache_creation_tokens: 0, cache_write_tokens: 15,
        cache_write_tokens_details: { ttl_30m_tokens: 10, ttl_12h_tokens: 5 } },
      prompt_tokens_details: { cached_tokens: 0, cache_creation_tokens: 24 } };
    const projected = toOpenAIUsage(raw, "responses");
    expect(projected.prompt_tokens_details).toMatchObject({ cached_tokens: 80, cache_creation_tokens: 0, cache_write_tokens: 15 });
    expect(canonical(projected)).toEqual({ prompt_tokens: 100, completion_tokens: 8, total_tokens: 108,
      cached_tokens: 80, cache_creation_input_tokens: 0, cache_write_tokens: 15, cache_write_30m_tokens: 10, cache_write_12h_tokens: 5 });
  });

  it("does not inflate output by projecting an impossible reasoning subset as extra thoughts", () => {
    const native = toGeminiUsage({ input_tokens: 8, output_tokens: 3, output_tokens_details: { reasoning_tokens: 9 } });
    const accounted = canonical(toOpenAIUsage(json(native), "gemini"));
    expect(accounted).toMatchObject({ prompt_tokens: 8, completion_tokens: 3, total_tokens: 11, usage_invalid: true });
  });
});

describe("partial measurements never become a fabricated free split", () => {
  it.each([
    [{ total_tokens: 37 }, { total_tokens: 37 }],
    [{ total_tokens: 0 }, { total_tokens: 0 }],
    [{ input_tokens: "14", total_tokens: "22" }, { prompt_tokens: 14, total_tokens: 22 }],
    [{ input_tokens: 14 }, { prompt_tokens: 14 }],
    [{ output_tokens: 8 }, { completion_tokens: 8 }],
    [{ input_tokens: 14, total_tokens: 14, token_counts_partial: true }, { prompt_tokens: 14, total_tokens: 14 }],
  ])("preserves just the observed legs of %j", (report, observed) => {
    const expected = { ...observed, token_counts_partial: true };
    const usage = toOpenAIUsage(report, "responses");
    const throughMessages = toOpenAIUsage(json(toClaudeUsage(usage, "openai")), "claude");
    const throughGoogle = toOpenAIUsage(json(toGeminiUsage(usage)), "gemini");
    for (const result of [usage, throughMessages, throughGoogle]) {
      expect(json(result)).toEqual(expected);
      const tokens = canonical(canonical(result));
      expect(tokens).toEqual(expected);
      expect(toOpenAIUsage(json(tokens), "openai")).toEqual(expected);
      expect(calculateCostFromTokens(tokens, { input: 1, output: 1 })).toBeNull();
    }
  });

  it("keeps an embedding's explicit matching total and a charge-only report distinct", () => {
    expect(toOpenAIUsage({ prompt_tokens: 8, total_tokens: 8 }, "openai")).toEqual({ prompt_tokens: 8, total_tokens: 8 });
    const receipt = toOpenAIUsage({ cost: 0.25 }, "responses");
    expect(canonical(receipt)).toEqual({ cost: 0.25, token_counts_missing: true });
    expect(toClaudeUsage(receipt, "openai")).toEqual({});
  });

  it("keeps a measured cache subset on a subtotal without turning a missing output into zero", () => {
    const usage = { input_tokens: 14, input_tokens_details: { cached_tokens: 5 }, total_tokens: 22 };
    const messages = toClaudeUsage(usage, "responses");
    expect(messages).toEqual({ input_tokens: 9, cache_read_input_tokens: 5, total_tokens: 22, token_counts_partial: true });
    const expected = { prompt_tokens: 14, cached_tokens: 5, total_tokens: 22, token_counts_partial: true };
    expect(canonical(canonical(messages))).toEqual(expected);
    expect(canonical(toOpenAIUsage(json(messages), "claude"))).toEqual(expected);
    const measuredZero = toOpenAIUsage({ total_tokens: 22, input_tokens_details: { cached_tokens: "0" } }, "responses");
    expect(canonical(canonical(measuredZero))).toEqual({ cached_tokens: 0, total_tokens: 22, token_counts_partial: true });
  });

  it("retains a measured CommandCode subtotal, not an inferred completion or a cache surcharge", () => {
    const report = toOpenAIUsage({ inputTokens: "42", inputTokenDetails: { cacheReadTokens: "32" } }, "commandcode");
    expect(report).toEqual({ prompt_tokens: 42, prompt_tokens_details: { cached_tokens: 32 }, token_counts_partial: true });
  });

  it("delivers a total-only Chat trailer to Messages without inventing zero input or output", async () => {
    const { events, tokens } = await stream(F.OPENAI, F.CLAUDE, [chat, { choices: [], usage: { total_tokens: "37" } }]);
    expect(events.at(-2).usage).toEqual({ total_tokens: 37, token_counts_partial: true });
    expect(tokens).toMatchObject({ total_tokens: 37, token_counts_partial: true });
    expect(tokens).not.toHaveProperty("prompt_tokens");
    expect(tokens).not.toHaveProperty("completion_tokens");
  });
});

describe("streaming usage watermarks", () => {
  it("accepts an explicit full-hit correction without hanging on to old creation TTLs", async () => {
    const { events, tokens } = await stream(F.CLAUDE, F.OPENAI, [start(nativeClaude),
      delta({ input_tokens: 0, cache_read_input_tokens: "100", cache_creation_input_tokens: 0,
        output_tokens: 12, output_tokens_details: { thinking_tokens: 0 } }, true), stop]);
    expect(events.at(-1).usage).toEqual({ prompt_tokens: 100, completion_tokens: 12, total_tokens: 112,
      prompt_tokens_details: { cached_tokens: 100, cache_creation_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } });
    expect(tokens).toMatchObject({ prompt_tokens: 100, completion_tokens: 12, cached_tokens: 100, cache_creation_input_tokens: 0 });
    expect(tokens).not.toHaveProperty("cache_creation_1h_tokens");
    expect(tokens).not.toHaveProperty("usage_invalid");
  });

  it("merges disjoint native TTL deltas and nullable inputs before publishing the final usage", async () => {
    const frames = [start({ input_tokens: 14, cache_read_input_tokens: 60, output_tokens: 1,
      cache_creation: { ephemeral_5m_input_tokens: 6 }, cost: 0.12 }),
    delta({ input_tokens: null, cache_read_input_tokens: null, output_tokens: 12,
      cache_creation: { ephemeral_1h_input_tokens: "20" }, output_tokens_details: { thinking_tokens: "7" } }),
    delta({ input_tokens: 14, output_tokens: 12, cost: 0 }, true), stop];
    const expected = { ...expectedClaude, cache_creation_5m_tokens: 6, cache_creation_1h_tokens: 20, cost: 0 };
    const { events, tokens } = await stream(F.CLAUDE, F.OPENAI, frames);
    expect(canonical(events.at(-1).usage)).toEqual(expected);
    expect(tokens).toEqual(expected);
    const responses = await stream(F.CLAUDE, F.OPENAI_RESPONSES, frames);
    expect(responses.events.at(-1).response.usage).toMatchObject({ input_tokens: 100, output_tokens: 12, total_tokens: 112,
      input_tokens_details: { cached_tokens: 60 }, output_tokens_details: { reasoning_tokens: 7 } });
    expect(responses.tokens).toEqual(expected);
  });

  it("uses the real start output when no later counter arrives and keeps the provider payload private", () => {
    const state = initState(F.OPENAI);
    const frames = [start({ ...nativeClaude, diagnostics: { secret: "not-a-counter" } }), stop];
    const events = frames.flatMap(frame => translateResponse(F.CLAUDE, F.OPENAI, frame, state));
    expect(canonical(events.at(-1).usage)).toEqual(expectedClaude);
    expect(JSON.stringify(events)).not.toContain("not-a-counter");
  });

  it.each(["bad", [], -2, 1.5, Number.MAX_SAFE_INTEGER + 1, 13])("retains invalid thinking evidence %j through later updates", value => {
    const first = mergeClaudeUsage(null, { ...nativeClaude, output_tokens_details: { thinking_tokens: value } });
    const result = mergeClaudeUsage(json(first), { output_tokens: 13, output_tokens_details: { thinking_tokens: 2 } });
    const usage = toOpenAIUsage(json(result), "claude");
    expect(canonical(usage)).toMatchObject({ prompt_tokens: 100, completion_tokens: 13, reasoning_tokens: 2, usage_invalid: true });
  });

  it("projects early input and a later output for both the public translator and the live SSE destination", async () => {
    const frames = [
      { choices: [], usage: { prompt_tokens: "100", prompt_tokens_details: { cached_tokens: 60,
        cache_creation_tokens: 26, cache_creation_5m_tokens: 0, cache_creation_1h_tokens: 26 } } },
      chat, { choices: [], usage: { completion_tokens: "12", completion_tokens_details: { reasoning_tokens: 7 } } },
    ];
    const state = initState(F.CLAUDE);
    const projected = [...frames, null].flatMap(frame => translateResponse(F.OPENAI, F.CLAUDE, frame, state));
    const { events, tokens } = await stream(F.OPENAI, F.CLAUDE, frames);
    for (const result of [projected, events]) {
      expect(result[0].message.usage).toMatchObject({ input_tokens: 14, output_tokens: 0, cache_read_input_tokens: 60,
        cache_creation_input_tokens: 26 });
      expect(result.at(-2).type).toBe("message_delta");
      expect(canonical(result.at(-2).usage)).toEqual(expectedClaude);
      expect(result.at(-1).type).toBe("message_stop");
    }
    expect(tokens).toEqual(expectedClaude);
  });

  it("clears earlier nonzero cache fields for Messages consumers that apply cumulative deltas", async () => {
    const { events, tokens } = await stream(F.OPENAI, F.CLAUDE, [
      { choices: [], usage: { prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 60, cache_creation_tokens: 26 } } },
      chat, { choices: [], usage: { prompt_tokens: 100, completion_tokens: 9,
        prompt_tokens_details: { cached_tokens: 0, cache_creation_tokens: 0 }, cached_tokens: 60 } },
    ]);
    const initial = events[0].message.usage;
    expect(initial).toMatchObject({ input_tokens: 14, cache_read_input_tokens: 60, cache_creation_input_tokens: 26 });
    expect({ ...initial, ...events.at(-2).usage }).toEqual({ input_tokens: 100, output_tokens: 9,
      cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
    expect(tokens).toMatchObject({ prompt_tokens: 100, completion_tokens: 9, cached_tokens: 0, cache_creation_input_tokens: 0 });
  });

  it("keeps flat Chat cache counters inside the inclusive prompt on both sides of the Messages boundary", async () => {
    const usage = { prompt_tokens: 100, completion_tokens: 12, cache_read_input_tokens: 60, cache_creation_input_tokens: 26 };
    const { events, tokens } = await stream(F.OPENAI, F.CLAUDE, [chat, { choices: [], usage }]);
    expect(events.at(-2).usage).toEqual({ input_tokens: 14, output_tokens: 12, cache_read_input_tokens: 60, cache_creation_input_tokens: 26 });
    expect(tokens).toEqual({ prompt_tokens: 100, completion_tokens: 12, total_tokens: 112, cached_tokens: 60, cache_creation_input_tokens: 26 });
  });

  it("keeps Groq counts even when the standard usage field only contains the charge", async () => {
    const { events, tokens } = await stream(F.OPENAI, F.CLAUDE, [{ ...chat, usage: { cost: 0 },
      x_groq: { usage: { prompt_tokens: 10, completion_tokens: 4, prompt_cache_hit_tokens: 6 } } }]);
    expect(events.at(-2).usage).toEqual({ input_tokens: 4, cache_read_input_tokens: 6, output_tokens: 4 });
    expect(tokens).toMatchObject({ prompt_tokens: 10, completion_tokens: 4, total_tokens: 14, cached_tokens: 6, cost: 0 });
  });

  it("retains measured Google usage across wrapped placeholders and rejects a later estimate", () => {
    let usage = null;
    for (const usageMetadata of [
      { prompt_token_count: "60", tool_use_prompt_token_count: "4", cached_content_token_count: 40 },
      { candidatesTokenCount: 5, thoughtsTokenCount: 3, totalTokenCount: 72 },
      { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0, cost: 0 },
      { promptTokenCount: 9999, candidatesTokenCount: 888, estimated: true },
    ]) usage = mergeUsageSnapshot(usage, { response: { usageMetadata } });
    expect(canonical(usage)).toMatchObject({ prompt_tokens: 64, completion_tokens: 8, total_tokens: 72, cached_tokens: 40,
      reasoning_tokens: 3, cost: 0 });
    expect(usage).not.toHaveProperty("estimated");
    const google = toGeminiUsage(json(usage));
    expect(google).toMatchObject({ promptTokenCount: 64, candidatesTokenCount: 5, thoughtsTokenCount: 3, totalTokenCount: 72 });
    expect(canonical(extractUsage({ usageMetadata: google }))).toMatchObject({ prompt_tokens: 64, completion_tokens: 8, total_tokens: 72 });
  });

  it("does not derive extra candidates from malformed or missing Google input", () => {
    const invalid = toOpenAIUsage({ promptTokenCount: "bad", toolUsePromptTokenCount: 6, totalTokenCount: 37 }, "gemini");
    expect(invalid).toMatchObject({ usage_invalid: true, total_tokens: 37 });
    expect(invalid).not.toHaveProperty("completion_tokens");
    const partial = toOpenAIUsage({ thoughtsTokenCount: 4, totalTokenCount: 37 }, "gemini");
    expect(partial).toEqual({ total_tokens: 37, completion_tokens_details: { reasoning_tokens: 4 }, token_counts_partial: true });
  });

  it("does not merge estimated contents into an aggregate-only Google report or lose tool-only work", () => {
    const estimated = { prompt_tokens: 80, completion_tokens: 16, estimated: true };
    const total = mergeUsageSnapshot(estimated, { usageMetadata: { totalTokenCount: 12 } });
    expect(total).toEqual({ total_tokens: 12, token_counts_partial: true });
    const partial = canonical(extractUsage({ usage_metadata: { tool_use_prompt_token_count: "6" } }));
    expect(partial).toMatchObject({ tool_use_prompt_token_count: 6, token_counts_partial: true });
    expect(hasIncurredUsage(partial)).toBe(true);
    expect(partial).not.toHaveProperty("prompt_tokens");
    expect(partial).not.toHaveProperty("total_tokens");
  });
});
