import { describe, expect, it, vi } from "vitest";
import { FORMATS as F } from "open-sse/translator/formats.js";
import { mergeOpenAIUsage, toClaudeUsage, toGeminiUsage, toOpenAIUsage } from "open-sse/translator/concerns/usage.js";
import { toResponsesUsage } from "open-sse/translator/concerns/responsesUsage.js";
import { translateNonStreamingResponse } from "open-sse/handlers/chatCore/nonStreamingHandler.js";
import { parseSSEToOpenAIResponse } from "open-sse/handlers/chatCore/sseToJsonHandler.js";
import { canonicalizeUsage, estimateInputTokens, extractUsage, filterUsageForFormat, mergeUsageSnapshot } from "open-sse/utils/usageTracking.js";
import { calculateCostFromTokens } from "open-sse/providers/pricing.js";
import { createSSEStream } from "open-sse/utils/stream.js";

vi.mock("@/lib/usageDb.js", () => ({ appendRequestLog: async () => {} }));

const answer = { choices: [{ index: 0, delta: { content: "Confirmed" }, finish_reason: "stop" }] };
const receipt = usage => ({ choices: [], usage });
const wire = frames => frames.map(frame => `data: ${JSON.stringify(frame)}\n\n`).join("") + "data: [DONE]\n\n";
const response = usage => ({ id: "resp_fixture", object: "response", status: "completed", output: [
  { type: "message", role: "assistant", content: [{ type: "output_text", text: "Confirmed" }] },
], usage });
const roundTrip = value => JSON.parse(JSON.stringify(value));
const collect = frames => frames.reduce((snapshot, chunk) => mergeUsageSnapshot(snapshot, chunk), null);

async function live(targetFormat, sourceFormat, frames) {
  const onStreamComplete = vi.fn();
  const input = new Response(wire(frames));
  const text = await new Response(input.body.pipeThrough(createSSEStream({
    targetFormat, sourceFormat, provider: "fixture", body: { messages: [{ role: "user", content: "test" }] }, onStreamComplete,
  }))).text();
  const events = text.split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
  expect(onStreamComplete).toHaveBeenCalledOnce();
  const [content, usage, , result] = onStreamComplete.mock.calls[0];
  expect(result.failed).toBe(false);
  return { events, content, tokens: canonicalizeUsage(roundTrip(usage)) };
}

describe("cumulative Chat snapshots", () => {
  it.each([{ choices: [] }, { choices: [{ index: 0, delta: {} }] }])("accounts a final usage-only frame after null placeholders (#6101) %#", async ({ choices }) => {
    const usage = { prompt_tokens: 77, completion_tokens: 4, total_tokens: 81, cost: 0.01 };
    const frames = [{ choices: [{ index: 0, delta: { role: "assistant" } }], usage: null }, answer, { choices, usage }];
    const { tokens, content } = await live(F.OPENAI, F.OPENAI, frames);
    expect(tokens).toMatchObject(usage);
    expect(tokens).not.toHaveProperty("estimated");
    expect(content.content).toBe("Confirmed");
  });

  it("retains the finish reason's reasoning and a later cache report on both sides of the Messages boundary", async () => {
    const counts = { prompt_tokens: 140025, completion_tokens: 741, total_tokens: 140766 };
    const frames = [
      { ...answer, usage: { ...counts, prompt_tokens_details: {}, completion_tokens_details: { reasoning_tokens: 529 }, cost: 1.5 } },
      receipt({ ...counts, input_tokens_details: { cached_tokens: 139136 }, cost: 0 }),
    ];
    const { tokens, events } = await live(F.OPENAI, F.CLAUDE, frames);
    expect(tokens).toMatchObject({ ...counts, cached_tokens: 139136, reasoning_tokens: 529, cost: 0 });
    expect(events.filter(event => event.type === "message_delta").map(event => event.usage)).toEqual([
      { input_tokens: 889, cache_read_input_tokens: 139136, output_tokens: 741, reasoning_tokens: 529 },
    ]);
    expect(parseSSEToOpenAIResponse(wire(frames), "fixture").usage).toMatchObject({ ...counts, cost: 0,
      prompt_tokens_details: { cached_tokens: 139136 }, completion_tokens_details: { reasoning_tokens: 529 } });
  });

  it("does not erase an earlier cache split when a final pair of counts has empty details", async () => {
    const frames = [{ ...answer, usage: { prompt_tokens: 100, completion_tokens: 2, cost: 0.02,
      prompt_tokens_details: { cached_tokens: 72, cache_creation_tokens: 8 } } },
    receipt({ prompt_tokens: 100, completion_tokens: 4, prompt_tokens_details: {}, completion_tokens_details: { reasoning_tokens: 2 } })];
    const { events, tokens } = await live(F.OPENAI, F.CLAUDE, frames);
    expect(events.at(-2).usage).toEqual({ input_tokens: 20, cache_read_input_tokens: 72, cache_creation_input_tokens: 8,
      output_tokens: 4, reasoning_tokens: 2 });
    expect(tokens).toEqual({ prompt_tokens: 100, cached_tokens: 72, cache_creation_input_tokens: 8,
      completion_tokens: 4, total_tokens: 104, reasoning_tokens: 2, cost: 0.02 });
    expect(parseSSEToOpenAIResponse(wire(frames), "fixture").usage).toMatchObject({ prompt_tokens: 100, completion_tokens: 4,
      prompt_tokens_details: { cached_tokens: 72, cache_creation_tokens: 8 }, cost: 0.02 });
  });

  it("applies sparse zero corrections to opening Messages cache buckets and earlier reasoning", async () => {
    const frames = [receipt({ prompt_tokens: 100, prompt_tokens_details: { cached_tokens: 70, cache_creation_tokens: 20,
      cache_creation_1h_tokens: 20 } }), answer, receipt({ completion_tokens: 6, reasoning_tokens: 4, cost: 0.125 }),
    receipt({ prompt_cache_hit_tokens: 0, cache_creation_input_tokens: 0, thinking_tokens: 0, cost: 0 })];
    const { events, tokens } = await live(F.OPENAI, F.CLAUDE, frames);
    const opening = events[0].message.usage;
    expect(opening).toMatchObject({ input_tokens: 10, cache_read_input_tokens: 70, cache_creation_input_tokens: 20 });
    expect(events.at(-2).usage).toEqual({ input_tokens: 100, output_tokens: 6, cache_read_input_tokens: 0,
      cache_creation_input_tokens: 0, reasoning_tokens: 0 });
    expect(tokens).toEqual({ prompt_tokens: 100, completion_tokens: 6, total_tokens: 106, cached_tokens: 0,
      cache_creation_input_tokens: 0, reasoning_tokens: 0, cost: 0 });
  });

  it("uses later cumulative values, not maxima or sums; an estimate cannot overwrite a measurement in either order", () => {
    const estimate = receipt({ prompt_tokens: 999, completion_tokens: 99, estimated: true, cost: 0.5 });
    const measured = receipt({ prompt_tokens: 20, completion_tokens: 8, total_tokens: 28, prompt_tokens_details: { cached_tokens: 3 } });
    for (const start of [[estimate, measured], [measured, estimate]]) {
      const tokens = canonicalizeUsage(collect([...start, receipt({ output_tokens: 2 }), receipt({ cost: "invalid" })]));
      expect(tokens).toEqual({ prompt_tokens: 20, completion_tokens: 2, total_tokens: 22, cached_tokens: 3,
        cache_creation_input_tokens: 0, cost: 0.5 });
    }
    const partial = collect([estimate, receipt({ total_tokens: 0 }), estimate]);
    expect(canonicalizeUsage(partial)).toEqual({ total_tokens: 0, token_counts_partial: true, cost: 0.5 });
  });

  it("separates a newly reported total from stale incompatible legs and declines an invented price", () => {
    const changed = collect([receipt({ prompt_tokens: 23, completion_tokens: 2, total_tokens: 25 }), receipt({ total_tokens: 41 })]);
    expect(canonicalizeUsage(changed)).toMatchObject({ total_tokens: 41, token_counts_partial: true });
    expect(calculateCostFromTokens(canonicalizeUsage(changed), { input: 1, output: 1 })).toBeNull();
  });

  it("uses hit + miss only when both are measured, including a zero and split DeepSeek frames", () => {
    const usage = collect([receipt({ prompt_cache_hit_tokens: "9" }), receipt({ prompt_cache_miss_tokens: 0, completion_tokens: 2 })]);
    expect(canonicalizeUsage(usage)).toMatchObject({ prompt_tokens: 9, completion_tokens: 2, total_tokens: 11, cached_tokens: 9 });
    expect(filterUsageForFormat({ prompt_cache_hit_tokens: 9, prompt_cache_miss_tokens: 2, completion_tokens: 4 }, F.OPENAI))
      .toMatchObject({ prompt_tokens: 11, completion_tokens: 4, prompt_tokens_details: { cached_tokens: 9 } });
    expect(canonicalizeUsage(extractUsage(receipt({ prompt_cache_miss_tokens: 2 })))).toEqual({
      prompt_cache_miss_tokens: 2, token_counts_partial: true,
    });
    expect(extractUsage(receipt({ prompt_tokens: 0, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 5 })).prompt_tokens).toBe(0);
    const revised = mergeUsageSnapshot(usage, receipt({ prompt_cache_miss_tokens: 3 }));
    expect(canonicalizeUsage(revised)).toMatchObject({ prompt_tokens: 12, total_tokens: 14, cached_tokens: 9 });
  });

  it("reconciles split OpenAI write lifetimes before validating the aggregate, then drops stale TTLs on correction", () => {
    const first = { input_tokens: 50, input_tokens_details: { cached_tokens: 20, cache_write_tokens: 7,
      cache_write_tokens_details: { ttl_30m_tokens: 3 } } };
    const last = { output_tokens: 4, input_tokens_details: { cache_write_tokens_details: { ttl_12h_tokens: 4 } } };
    const raw = structuredClone(first);
    const merged = mergeOpenAIUsage(first, last, true);
    expect(merged).toMatchObject({ input_tokens: 50, output_tokens: 4, total_tokens: 54, input_tokens_details: {
      cached_tokens: 20, cache_write_tokens: 7, cache_write_tokens_details: { ttl_30m_tokens: 3, ttl_12h_tokens: 4 },
    } });
    expect(first).toEqual(raw);
    const usage = collect([first, last].map(usage => ({ response: { usage } })));
    expect(canonicalizeUsage(usage)).toEqual({ prompt_tokens: 50, completion_tokens: 4, total_tokens: 54,
      cached_tokens: 20, cache_creation_input_tokens: 0, cache_write_tokens: 7, cache_write_30m_tokens: 3, cache_write_12h_tokens: 4 });
    const correction = mergeUsageSnapshot(usage, receipt({ cache_write_tokens: 0 }));
    expect(canonicalizeUsage(correction)).toEqual({ prompt_tokens: 50, completion_tokens: 4, total_tokens: 54,
      cached_tokens: 20, cache_creation_input_tokens: 0, cache_write_tokens: 0 });
  });
});

describe("documented native details and charges", () => {
  it.each([0, 0.125])("projects a charge without fabricating counters in Responses JSON and on native Ollama (%s)", cost => {
    const chat = translateNonStreamingResponse(response({ cost, diagnostics: "private" }), F.OPENAI_RESPONSES, F.OPENAI);
    expect(chat.usage).toEqual({ cost });
    expect(canonicalizeUsage(extractUsage({ done: true, cost }))).toEqual({ cost, token_counts_missing: true });
    expect(canonicalizeUsage(extractUsage({ done: true, prompt_eval_count: "11", eval_count: 0,
      prompt_eval_cached_count: 8, usage: { cost } }))).toMatchObject({ prompt_tokens: 11, completion_tokens: 0, cached_tokens: 8, cost });
  });

  it.each([undefined, 0, 10])("keeps the actual tier and native write observation %s without inventing an Anthropic bucket", async writes => {
    const details = { cached_tokens: 7, ...(writes !== undefined && { cache_write_tokens: writes }) };
    const native = { ...response({ input_tokens: 25, output_tokens: 4, input_tokens_details: details }), service_tier: "default" };
    const json = translateNonStreamingResponse(native, F.OPENAI_RESPONSES, F.OPENAI);
    const { events } = await live(F.OPENAI_RESPONSES, F.OPENAI, [{ type: "response.completed", response: native }]);
    for (const result of [json, events.findLast(event => event.usage)]) {
      expect(result.service_tier).toBe("default");
      expect(result.usage).toEqual({ prompt_tokens: 25, completion_tokens: 4, total_tokens: 29, prompt_tokens_details: details });
    }
  });

  it("keeps only numeric modality, cache and prediction fields on buffered and streamed Responses → Chat", async () => {
    const native = response({ input_tokens: "30", output_tokens: "7", total_tokens: "37", cost: 0,
      input_tokens_details: { text_tokens: 10, image_tokens: 20, cached_tokens: 5, secret: "private",
        cached_tokens_details: { image_tokens: 5, text_tokens: 0, note: "private" } },
      output_tokens_details: { audio_tokens: 0, accepted_prediction_tokens: 1, rejected_prediction_tokens: 0, note: "private" },
      completion_tokens_details: { reasoning_tokens: "3" }, unknown: "private" });
    const expected = { prompt_tokens: 30, completion_tokens: 7, total_tokens: 37, cost: 0,
      prompt_tokens_details: { text_tokens: 10, image_tokens: 20, cached_tokens: 5, cached_tokens_details: { text_tokens: 0, image_tokens: 5 } },
      completion_tokens_details: { audio_tokens: 0, reasoning_tokens: 3, accepted_prediction_tokens: 1, rejected_prediction_tokens: 0 } };
    const json = translateNonStreamingResponse(native, F.OPENAI_RESPONSES, F.OPENAI);
    const { events, tokens } = await live(F.OPENAI_RESPONSES, F.OPENAI, [{ type: "response.completed", response: native }]);
    expect(json.usage).toEqual(expected);
    expect(events.findLast(frame => frame.usage).usage).toEqual(expected);
    expect(tokens).toMatchObject({ prompt_tokens: 30, completion_tokens: 7, total_tokens: 37, cached_tokens: 5, reasoning_tokens: 3,
      prompt_tokens_details: { image_tokens: 20, cached_tokens_details: { text_tokens: 0, image_tokens: 5 } },
      completion_tokens_details: { accepted_prediction_tokens: 1, rejected_prediction_tokens: 0, audio_tokens: 0 } });
    expect(JSON.stringify(tokens)).not.toContain("private");
    expect(toResponsesUsage(expected)).toEqual({ input_tokens: 30, output_tokens: 7, total_tokens: 37,
      input_tokens_details: expected.prompt_tokens_details, output_tokens_details: expected.completion_tokens_details });
  });

  it.each([0, 3, undefined])("keeps reasoning=%s distinct from missing across both Messages paths", async reasoning => {
    const usage = { input_tokens: 7, output_tokens: 4 };
    if (reasoning !== undefined) usage.output_tokens_details = { reasoning_tokens: reasoning };
    const native = response(usage);
    const expected = { input_tokens: 7, output_tokens: 4, ...(reasoning !== undefined && { reasoning_tokens: reasoning }) };
    const json = translateNonStreamingResponse(native, F.OPENAI_RESPONSES, F.CLAUDE);
    const { events } = await live(F.OPENAI_RESPONSES, F.CLAUDE, [{ type: "response.completed", response: native }]);
    expect(json.usage).toEqual(expected);
    expect(events.at(-2).usage).toEqual(expected);
  });

  it.each([{ thinking_tokens: "4" }, { reasoning_tokens: "4" }, { completion_tokens_details: { thinking_tokens: "4" } }])
    ("uses measured compatible reasoning %j as a subset rather than extra output", fields => {
      const usage = { prompt_tokens: "10", completion_tokens: "6", ...fields };
      expect(toResponsesUsage(usage, true)).toEqual({ input_tokens: 10, output_tokens: 6, total_tokens: 16,
        output_tokens_details: { reasoning_tokens: 4 } });
      expect(toGeminiUsage(usage)).toEqual({ promptTokenCount: 10, candidatesTokenCount: 2, totalTokenCount: 16, thoughtsTokenCount: 4 });
      expect(toClaudeUsage(usage, "openai")).toEqual({ input_tokens: 10, output_tokens: 6, reasoning_tokens: 4 });
    });

  it("never treats an inclusive creation-only report as an observation of zero reads", () => {
    const record = extractUsage(receipt({ prompt_tokens: 30, completion_tokens: 3, cache_creation_input_tokens: 10 }));
    expect(toResponsesUsage(record, true)).toEqual({ input_tokens: 30, output_tokens: 3, total_tokens: 33,
      input_tokens_details: { cache_creation_tokens: 10 } });
    expect(canonicalizeUsage(record)).toMatchObject({ prompt_tokens: 30, total_tokens: 33, cache_creation_input_tokens: 10 });
  });

  it("distinguishes empty envelopes from measured zero subsets, total-only reports and missing counters", () => {
    for (const usage of [null, {}, { prompt_tokens_details: { note: "ignored" } }, { cost: "0.02" }]) {
      expect(extractUsage(receipt(usage))).toBeNull();
    }
    expect(canonicalizeUsage({ token_counts_missing: true })).toEqual({ token_counts_missing: true });
    expect(canonicalizeUsage({ prompt_tokens: 7 })).toEqual({ prompt_tokens: 7, token_counts_partial: true });
    expect(extractUsage({ error: { message: "example" }, cost: 99 })).toBeNull();
    expect(canonicalizeUsage(extractUsage(receipt({ thinking_tokens: 0 })))).toEqual({ reasoning_tokens: 0, token_counts_partial: true });
    expect(canonicalizeUsage(extractUsage(receipt({ input_tokens_details: { cached_tokens: 0 } }))))
      .toEqual({ cached_tokens: 0, token_counts_partial: true });
    expect(toResponsesUsage({ total_tokens: "42" }, true)).toEqual({ total_tokens: 42 });
    expect(toResponsesUsage({ total_tokens: 42 })).toBeNull();
    expect(toResponsesUsage({ input_tokens: Number.MAX_SAFE_INTEGER, output_tokens: 1 })).toBeNull();
  });

  it.each(["bad", "0x20", null, true, -1, 1.25, Number.MAX_SAFE_INTEGER + 1])("keeps malformed reasoning %j unpriced even without total counts", value => {
    const observation = extractUsage(receipt({ completion_tokens_details: { thinking_tokens: value } }));
    const tokens = canonicalizeUsage(roundTrip(observation));
    expect(tokens).toMatchObject({ usage_invalid: true, token_counts_partial: true });
    expect(tokens).not.toHaveProperty("prompt_tokens");
    expect(tokens).not.toHaveProperty("completion_tokens");
    expect(calculateCostFromTokens(tokens, { input: 1, output: 1 })).toBeNull();
  });

  it("uses complementary fields from one Groq frame without letting the extension override the primary measurement", () => {
    const raw = { usage: { cost: 0, thinking_tokens: 0, prompt_tokens_details: { cached_tokens: 8 } },
      x_groq: { usage: { prompt_tokens: 25, completion_tokens: 6, reasoning_tokens: 4, cost: 0.25 } } };
    expect(canonicalizeUsage(extractUsage(raw))).toMatchObject({ prompt_tokens: 25, completion_tokens: 6, total_tokens: 31,
      cached_tokens: 8, reasoning_tokens: 0, cost: 0 });
  });

  it("keeps measurements above a missing marker and merges nested detail shards without retaining provider diagnostics", () => {
    const first = { usage: { token_counts_missing: true, cost: 0.1 }, x_groq: { usage: {
      prompt_tokens: 35, prompt_tokens_details: { cached_tokens_details: { image_tokens: 4, other: "private" } },
    } } };
    const final = receipt({ completion_tokens: 5, prompt_tokens_details: { cached_tokens: 12, cached_tokens_details: { text_tokens: 8 } } });
    const tokens = canonicalizeUsage(collect([first, final]));
    expect(tokens).toEqual({ prompt_tokens: 35, completion_tokens: 5, total_tokens: 40, cost: 0.1, cached_tokens: 12,
      cache_creation_input_tokens: 0, prompt_tokens_details: { cached_tokens_details: { image_tokens: 4, text_tokens: 8 } } });
  });

  it.each([F.GEMINI, F.ANTIGRAVITY])("uses inclusive %s input on both sides of the Messages pivot", async upstream => {
    const wrap = frame => upstream === F.GEMINI ? frame : { response: frame };
    const candidate = { index: 0, content: { role: "model", parts: [{ text: "Confirmed" }] } };
    const usage = { promptTokenCount: 50, cachedContentTokenCount: 40, thoughtsTokenCount: 3, totalTokenCount: 58 };
    const body = wrap({ candidates: [{ ...candidate, finishReason: "STOP" }], usageMetadata: usage });
    const json = translateNonStreamingResponse(body, upstream, F.CLAUDE);
    const { events, tokens } = await live(upstream, F.CLAUDE, [
      wrap({ candidates: [candidate], cpaUsageMetadata: usage }),
      wrap({ candidates: [{ index: 0, finishReason: "STOP" }] }),
    ]);
    const expected = { input_tokens: 10, output_tokens: 8, reasoning_tokens: 3, cache_read_input_tokens: 40 };
    expect(json.usage).toMatchObject(expected);
    expect(events[0].message.usage).toMatchObject({ input_tokens: 10, cache_read_input_tokens: 40 });
    expect(events.at(-2).usage).toMatchObject(expected);
    expect(tokens).toMatchObject({ prompt_tokens: 50, cached_tokens: 40, completion_tokens: 8, total_tokens: 58, reasoning_tokens: 3 });
  });

  it("retains typed Google counts from early, wrapped and charge-only frames without adding cached tokens to output", () => {
    const tokens = collect([
      { usageMetadata: { promptTokenCount: 0, candidatesTokenCount: 0, totalTokenCount: 0 } },
      { response: { cpa_usage_metadata: { prompt_token_count: 50, cached_content_token_count: 40,
        prompt_tokens_details: [{ modality: "TEXT", token_count: 10 }, { modality: "IMAGE", token_count: 40 }],
        cache_tokens_details: [{ modality: "IMAGE", token_count: 40 }] } }, usage: { cost: 0.1 } },
      { usage: { cost: 0 } },
      { usageMetadata: { candidatesTokenCount: 0, thoughtsTokenCount: 3, totalTokenCount: 53,
        candidatesTokensDetails: [{ modality: "AUDIO", tokenCount: 0 }] } },
    ]);
    expect(canonicalizeUsage(tokens)).toMatchObject({ prompt_tokens: 50, cached_tokens: 40, completion_tokens: 3,
      reasoning_tokens: 3, total_tokens: 53, cost: 0,
      prompt_tokens_details: { text_tokens: 10, image_tokens: 40, cached_tokens_details: { image_tokens: 40 } },
      completion_tokens_details: { audio_tokens: 0 } });
    expect(toClaudeUsage(tokens, "openai")).toMatchObject({ input_tokens: 10, cache_read_input_tokens: 40, output_tokens: 3 });
    expect(toGeminiUsage(tokens)).toMatchObject({ candidatesTokenCount: 0, thoughtsTokenCount: 3, cachedContentTokenCount: 40,
      cacheTokensDetails: [{ modality: "IMAGE", tokenCount: 40 }], candidatesTokensDetails: [{ modality: "AUDIO", tokenCount: 0 }] });
  });
});

describe("Claude message-iteration TTL provenance", () => {
  it("preserves explicitly measured zero reads and creation without supplying either when absent", () => {
    const counts = { input_tokens: 10, output_tokens: 2 };
    expect(toOpenAIUsage(counts, "claude")).not.toHaveProperty("prompt_tokens_details");
    expect(toOpenAIUsage({ ...counts, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, "claude").prompt_tokens_details)
      .toEqual({ cached_tokens: 0, cache_creation_tokens: 0 });
  });

  const iteration = (five, hour) => ({ type: "message", cache_creation: {
    ephemeral_5m_input_tokens: five, ephemeral_1h_input_tokens: hour,
  } });
  const usage = { input_tokens: 20, cache_read_input_tokens: 10, output_tokens: 4, cache_creation_input_tokens: 12,
    iterations: [iteration(3, 1), { type: "compaction", cache_creation_input_tokens: 80 }, iteration(0, 8), { type: "advisor" }] };

  it("carries a reconciled message-only split through JSON and the live Responses pivot", async () => {
    const { events, tokens } = await live(F.CLAUDE, F.OPENAI_RESPONSES, [
      { type: "message_start", message: { id: "msg_fixture", model: "fixture", usage: { ...usage, output_tokens: 1 } } },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 4 } }, { type: "message_stop" },
    ]);
    const expected = { input_tokens: 42, output_tokens: 4, total_tokens: 46, input_tokens_details: {
      cached_tokens: 10, cache_creation_tokens: 12, cache_creation_5m_tokens: 3, cache_creation_1h_tokens: 9,
    } };
    expect(events.at(-1).response.usage).toEqual(expected);
    expect(toResponsesUsage(toOpenAIUsage(usage, "claude"), true)).toEqual(expected);
    expect(tokens).toMatchObject({ prompt_tokens: 42, completion_tokens: 4, cache_creation_5m_tokens: 3, cache_creation_1h_tokens: 9 });
  });

  it.each([[iteration(12, undefined)], [iteration(-1, 13)], [iteration(1, 3)], [iteration(3, 9), { type: "unknown" }],
    [iteration(3, 9), { type: "message" }], [iteration(Number.MAX_SAFE_INTEGER, 1)]])
    ("leaves an unconfirmed lifetime unknown for incomplete or conflicting iterations %#", (...iterations) => {
      expect(toOpenAIUsage({ ...usage, iterations }, "claude").prompt_tokens_details).toEqual({ cached_tokens: 10, cache_creation_tokens: 12 });
    });
});

describe("inline payloads in text-only estimates", () => {
  const data = "ABCD".repeat(2048);
  const media = data => ({ inline_data: { mime_type: "image/png", data } });
  it.each(["result", "output", "content", "parts"])("skips typed Struct %s attachments but counts lookalike JSON", key => {
    const body = (bytes, literal) => ({ contents: [{ role: "user", parts: [{ functionResponse: { name: "capture", response: {
      [key]: [media(bytes), { ...media(literal), revision: 2 }, { example: media(literal) }],
    } } }] }] });
    const expected = Math.ceil(JSON.stringify(body("", data)).length / 4);
    expect(estimateInputTokens(body(data, data))).toBe(expected);
    expect(estimateInputTokens(body(data, ""))).toBeLessThan(200);
  });

  it("skips native Ollama images and typed video bytes without stripping literal tool arguments and metadata", () => {
    const body = bytes => ({ messages: [{ role: "user", images: [bytes], content: [{ type: "input_video", input_video: bytes }] },
      { role: "assistant", content: [{ type: "tool_use", input: { role: "user", images: [data] } }] }], metadata: media(data) });
    expect(estimateInputTokens(body(data))).toBe(Math.ceil(JSON.stringify(body("")).length / 4));
  });
});
