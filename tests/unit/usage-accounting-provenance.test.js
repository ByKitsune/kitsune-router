import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { toOpenAIUsage } from "../../open-sse/translator/concerns/usage.js";
import { canonicalizeUsage, extractUsage, filterUsageForFormat, mergeUsage, mergeUsageSnapshot, normalizeUsage } from "../../open-sse/utils/usageTracking.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

const nativeCounters = [
  ["openai", { prompt_tokens: "100", completion_tokens: "10", total_tokens: "110", prompt_tokens_details: { cached_tokens: "20" } }, 100, 10],
  ["responses", { input_tokens: "100", output_tokens: "10", total_tokens: "110", input_tokens_details: { cached_tokens: "20" } }, 100, 10],
  ["codex", { input_tokens: "100", output_tokens: "10", total_tokens: "110", input_tokens_details: { cached_tokens: "20" } }, 100, 10],
  ["claude", { input_tokens: "80", output_tokens: "10", cache_read_input_tokens: "20" }, 100, 10],
  ["gemini", { promptTokenCount: "100", candidatesTokenCount: "7", thoughtsTokenCount: "3", totalTokenCount: "110", cachedContentTokenCount: "20" }, 100, 10],
  ["kiro", { inputTokens: "100", outputTokens: "10", cachedTokens: "20" }, 100, 10],
  ["ollama", { prompt_eval_count: "100", eval_count: "10", prompt_eval_cached_count: "20" }, 100, 10],
  ["commandcode", { inputTokens: "100", outputTokens: "10", totalTokens: "110", cachedInputTokens: "20" }, 100, 10],
];

describe("accepted native accounting counters survive the shared usage bridge", () => {
  it.each(nativeCounters)("retains numeric-string %s counters through extraction and canonicalization", (kind, raw, prompt, completion) => {
    const original = structuredClone(raw);
    const wire = toOpenAIUsage(raw, kind);
    expect(wire).toMatchObject({ prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion });
    const tokens = canonicalizeUsage(extractUsage({ usage: JSON.parse(JSON.stringify(wire)) }));
    expect(tokens).toMatchObject({ prompt_tokens: prompt, completion_tokens: completion, cached_tokens: 20 });
    expect(tokens).not.toHaveProperty("usage_invalid");
    expect(raw).toEqual(original);
  });

  it.each([
    ["responses", { input_tokens: 0, prompt_tokens: 100, output_tokens: 0, completion_tokens: 10 }, 0, 0, 0],
    ["openai", { prompt_tokens: 100, completion_tokens: 10, prompt_tokens_details: { cached_tokens: 0 }, prompt_cache_hit_tokens: 40, cached_tokens: 50 }, 100, 10, 0],
    ["commandcode", { inputTokens: 100, outputTokens: 10, cachedInputTokens: 0, inputTokenDetails: { cacheReadTokens: 40 } }, 100, 10, 0],
    ["kiro", { inputTokens: 100, outputTokens: 10, cache_read_input_tokens: 0, cachedTokens: 40 }, 100, 10, 0],
  ])("keeps explicit primary zeroes above stale %s aliases", (kind, raw, prompt, completion, cached) => {
    const usage = canonicalizeUsage(extractUsage({ usage: toOpenAIUsage(raw, kind) }));
    expect(usage).toMatchObject({ prompt_tokens: prompt, completion_tokens: completion, cached_tokens: cached });
  });

  it("does not present an estimate as measured after conversion, merging and JSON round trips", () => {
    const native = { promptTokenCount: 100, candidatesTokenCount: 10, totalTokenCount: 110, estimated: true };
    let usage = extractUsage({ usageMetadata: native });
    expect(usage).toHaveProperty("estimated", true);
    usage = mergeUsage(usage, { completion_tokens: 12 });
    usage = canonicalizeUsage(normalizeUsage(JSON.parse(JSON.stringify(usage))));
    expect(usage).toMatchObject({ prompt_tokens: 100, completion_tokens: 12, estimated: true });
    expect(mergeUsage({ prompt_tokens: 100 }, usage)).toHaveProperty("estimated", true);
  });

  it.each(["responses", "codex", "openai"])("keeps only observed counters on a partial %s terminal", kind => {
    const estimate = { prompt_tokens: 100, completion_tokens: 23, total_tokens: 123, estimated: true, cost: 0.21 };
    const raw = { [kind === "openai" ? "prompt_tokens" : "input_tokens"]: 10, total_tokens: 12 };
    for (const usage of [raw, toOpenAIUsage(raw, kind)]) {
      const result = canonicalizeUsage(mergeUsageSnapshot(estimate, { usage }));
      expect(result).toMatchObject({ prompt_tokens: 10, total_tokens: 12, cost: 0.21, token_counts_partial: true });
      expect(result).not.toHaveProperty("completion_tokens");
      expect(result).not.toHaveProperty("estimated");
    }
    const aggregate = canonicalizeUsage(mergeUsageSnapshot(estimate, { response: { usage: toOpenAIUsage({ total_tokens: 12 }, kind) } }));
    expect(aggregate).toMatchObject({ total_tokens: 12, token_counts_partial: true });
    expect(aggregate).not.toHaveProperty("prompt_tokens");
    expect(aggregate).not.toHaveProperty("completion_tokens");
    expect(canonicalizeUsage({ prompt_tokens: 7, total_tokens: 7 })).not.toHaveProperty("token_counts_partial");
  });

  it("uses a final Groq report even when an empty usage object accompanies it", () => {
    const aggregate = mergeUsageSnapshot({ estimated: true, prompt_tokens: 300, completion_tokens: 200 }, {
      response: { usage: {} }, usage: {}, x_groq: { usage: { prompt_tokens: 7, completion_tokens: 3 } },
    });
    expect(aggregate).toEqual({ prompt_tokens: 7, completion_tokens: 3 });
  });

  it("uses native detail zeroes above stale flat counters and keeps wire dialect precedence", () => {
    const raw = { prompt_tokens: 4, input_tokens: 6, completion_tokens: 5, output_tokens: 3,
      cached_tokens: 2, prompt_cache_hit_tokens: 1, reasoning_tokens: 2,
      input_tokens_details: { cached_tokens: 3 }, prompt_tokens_details: { cached_tokens: 0 },
      output_tokens_details: { reasoning_tokens: 1 }, completion_tokens_details: { reasoning_tokens: 0 } };
    expect(canonicalizeUsage(extractUsage({ usage: raw }))).toMatchObject({ prompt_tokens: 4, completion_tokens: 5, cached_tokens: 0, reasoning_tokens: 0 });
    expect(canonicalizeUsage(extractUsage({ response: { usage: raw } }))).toMatchObject({ prompt_tokens: 6, completion_tokens: 3, cached_tokens: 3, reasoning_tokens: 1 });
  });

  it("does not fabricate absent cache, creation or output through a partial accounting round trip", () => {
    const total = canonicalizeUsage(extractUsage({ usage: { total_tokens: 72 } }));
    expect(canonicalizeUsage(JSON.parse(JSON.stringify(total)))).toEqual({ total_tokens: 72, token_counts_partial: true });
    let usage = mergeUsageSnapshot(null, { choices: [], usage: { prompt_tokens: 7, prompt_tokens_details: { cached_tokens: 0 } } });
    expect(canonicalizeUsage(usage)).toEqual({ prompt_tokens: 7, cached_tokens: 0, token_counts_partial: true });
    usage = mergeUsageSnapshot(usage, { choices: [], usage: { completion_tokens: 0 } });
    expect(canonicalizeUsage(usage)).toMatchObject({ prompt_tokens: 7, completion_tokens: 0, total_tokens: 7, cached_tokens: 0 });
    expect(usage).not.toHaveProperty("token_counts_partial");
  });

  it("uses final measured usage even when it is lower than the estimated snapshot", () => {
    const estimate = { prompt_tokens: 500, completion_tokens: 50, estimated: true, cost: 0.25 };
    const final = { usage: { prompt_tokens: 100, completion_tokens: 10 } };
    const observed = mergeUsageSnapshot(estimate, final);
    expect(observed).toEqual({ prompt_tokens: 100, completion_tokens: 10, cost: 0.25 });
    expect(mergeUsageSnapshot(observed, { usage: { cost: 0 } })).toEqual({ prompt_tokens: 100, completion_tokens: 10, cost: 0 });
  });

  it.each([null, -1, "0.12", Infinity, NaN, { amount: 0.12 }])("omits invalid cost %j without invalidating token counters", cost => {
    const usage = { prompt_tokens: 100, completion_tokens: 10, cost };
    expect(filterUsageForFormat(usage, FORMATS.OPENAI)).not.toHaveProperty("cost");
    expect(extractUsage({ usage })).toEqual({ prompt_tokens: 100, completion_tokens: 10 });
    expect(toOpenAIUsage(usage, "openai")).not.toHaveProperty("cost");
  });

  it("keeps the provider cost extension on Chat without adding it to the other wire protocols", () => {
    const usage = { prompt_tokens: 100, completion_tokens: 10, cost: 0 };
    expect(filterUsageForFormat(usage, FORMATS.OPENAI)).toMatchObject({ cost: 0 });
    for (const format of [FORMATS.CLAUDE, FORMATS.GEMINI, FORMATS.OPENAI_RESPONSES]) {
      expect(filterUsageForFormat(usage, format)).not.toHaveProperty("cost");
    }
  });
});

const globals = ["_dbAdapter", "_pendingRequests", "_lastErrorProvider", "_statsEmitter", "_pendingTimers", "_recentRing", "_connectionMapCache", "_statsEmitTimers", "_requestFailureCounts"];
const events = ["beforeExit", "exit", "SIGINT", "SIGTERM"];
let directory, previousGlobals, listeners, db, usage, tracking, saveUsageStats;
const provider = "native-counter-fixture", model = "exact-model";
const chatUsage = { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 };
const reportedCost = 0.078125;

function chatContext(providerResponse, stream = false) {
  return {
    providerResponse, provider, model, sourceFormat: FORMATS.OPENAI, targetFormat: FORMATS.OPENAI,
    body: { model, messages: [{ role: "user", content: "fixture" }], stream },
    stream, requestStartTime: Date.now(), clientRawRequest: { endpoint: "/v1/chat/completions" },
    trackDone: vi.fn(), appendLog: vi.fn(), reqLogger: { logProviderResponse: vi.fn(), logConvertedResponse: vi.fn() },
  };
}

const chatSSE = (...chunks) => new Response(chunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n",
  { headers: { "Content-Type": "text/event-stream" } });
const chatChunk = { id: "chatcmpl-fixture", choices: [{ index: 0, delta: { content: "Test" }, finish_reason: "stop" }] };

describe("native usage accuracy at the actual SQLite acceptance boundary", () => {
  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "kitsune-native-counter-"));
    previousGlobals = new Map(globals.map(key => [key, Object.getOwnPropertyDescriptor(global, key)]));
    listeners = new Map(events.map(event => [event, new Set(process.listeners(event))]));
    vi.stubEnv("DATA_DIR", join(directory, "data"));
    vi.stubEnv("TMPDIR", directory);
    for (const key of globals) delete global[key];
    vi.resetModules();
    const pricing = await import("../../src/lib/db/repos/pricingRepo.js");
    usage = await import("../../src/lib/db/repos/usageRepo.js");
    tracking = await import("../../open-sse/utils/usageTracking.js");
    ({ saveUsageStats } = await import("../../open-sse/handlers/chatCore/requestDetail.js"));
    db = await (await import("../../src/lib/db/driver.js")).getAdapter();
    await pricing.updatePricing({ [provider]: { [model]: { input: 2, output: 10, cached: 0.1 } } });
  });

  afterEach(async () => {
    const details = await import("../../src/lib/db/repos/requestDetailsRepo.js");
    await usage.flushUsageQueue({ stop: true });
    await details.flushRequestDetails();
    for (const timer of Object.values(global._pendingTimers || {})) clearTimeout(timer);
    for (const timer of Object.values(global._statsEmitTimers || {})) clearTimeout(timer);
    await global._dbAdapter?.instance?.close();
    for (const event of events) for (const listener of process.listeners(event)) {
      if (!listeners.get(event).has(listener)) process.removeListener(event, listener);
    }
    for (const [key, descriptor] of previousGlobals) {
      if (descriptor) Object.defineProperty(global, key, descriptor);
      else delete global[key];
    }
    vi.unstubAllEnvs();
    vi.resetModules();
    await rm(directory, { recursive: true, force: true });
  });

  it("retains one input subtotal with unknown total, completion and price through acceptance and projection", async () => {
    const { handleNonStreamingResponse } = await import("../../open-sse/handlers/chatCore/nonStreamingHandler.js");
    const result = await handleNonStreamingResponse(chatContext(Response.json({ choices: [
      { index: 0, message: { role: "assistant", content: "Output with no measured count" }, finish_reason: "stop" },
    ], usage: { prompt_tokens: 17 } })));
    expect((await result.response.json()).usage).toEqual({ prompt_tokens: 17 });
    await usage.flushUsageQueue();
    const [row] = await usage.getUsageHistory();
    expect(row.cost).toBeNull();
    expect(row.tokens).toMatchObject({ prompt_tokens: 17, token_counts_partial: true });
    expect(row.tokens).not.toHaveProperty("completion_tokens");
    const stats = await usage.getUsageStats("all");
    expect(stats).toMatchObject({ totalRequests: 1, totalPromptTokens: 17, totalCompletionTokens: null, totalCost: null });
  });

  it.each(["json", "sse", "forced"])("records exactly one explicit total of zero without fabricating its split on %s", async mode => {
    const { handleNonStreamingResponse } = await import("../../open-sse/handlers/chatCore/nonStreamingHandler.js");
    const { handleForcedSSEToJson } = await import("../../open-sse/handlers/chatCore/sseToJsonHandler.js");
    const report = { total_tokens: 0 };
    const upstream = mode === "json" ? Response.json({ choices: [{ message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
      usage: report }) : chatSSE(chatChunk, { choices: [], usage: report });
    const handler = mode === "forced" ? handleForcedSSEToJson : handleNonStreamingResponse;
    const result = await handler(chatContext(upstream));
    expect(result.response.status).toBe(200);
    await result.response.text();
    await usage.flushUsageQueue();
    const rows = await usage.getUsageHistory();
    expect(rows).toHaveLength(1);
    expect(rows[0].tokens).toMatchObject({ total_tokens: 0, token_counts_partial: true });
    expect(rows[0].tokens).not.toHaveProperty("prompt_tokens");
    expect(rows[0].tokens).not.toHaveProperty("completion_tokens");
    expect((await usage.getUsageStats("all")).totalRequests).toBe(1);
  });

  it("does not silently skip a native numeric-string request as zero usage", async () => {
    const native = toOpenAIUsage({ inputTokens: "100", outputTokens: "10", cachedInputTokens: "20" }, "commandcode");
    const tokens = tracking.canonicalizeUsage(tracking.extractUsage({ usage: native }));
    const saved = saveUsageStats({ provider, model, tokens, silent: true });
    expect(saved).toBeInstanceOf(Promise);
    await saved;
    const row = db.get("SELECT promptTokens, completionTokens, cost, tokens FROM usageHistory");
    expect(row).toMatchObject({ promptTokens: 100, completionTokens: 10 });
    expect(row.cost).toBeCloseTo(0.000262, 12);
    const stats = await usage.getUsageStats("all");
    expect(stats).toMatchObject({ totalRequests: 1, totalPromptTokens: 100, totalCompletionTokens: 10, totalCachedTokens: 20 });
  });

  it("retains a Google total-only report as one unpriced request without inventing a token split", async () => {
    const { handleNonStreamingResponse } = await import("../../open-sse/handlers/chatCore/nonStreamingHandler.js");
    const result = await handleNonStreamingResponse({
      ...chatContext(Response.json({ response: {
        candidates: [{ content: { parts: [{ text: "Result" }] }, finish_reason: "STOP" }],
        usage_metadata: { total_token_count: 72 },
      } })),
      targetFormat: FORMATS.ANTIGRAVITY,
    });
    expect((await result.response.json()).usage).toEqual({ total_tokens: 72 });
    await usage.flushUsageQueue();
    const [row] = await usage.getUsageHistory();
    expect(row).toMatchObject({ cost: null, tokens: { total_tokens: 72, token_counts_partial: true } });
    expect(row.tokens).not.toHaveProperty("prompt_tokens");
    expect(row.tokens).not.toHaveProperty("completion_tokens");
    for (const period of ["all", "today"]) {
      const stats = await usage.getUsageStats(period);
      expect(stats).toMatchObject({ totalRequests: 1, totalCost: null,
        costCoverage: { totalCost: { unknownRequests: 1, knownCost: 0 } } });
    }
  });

  it("retains approximate-counter provenance in durable tokens rather than pretending they were measured", async () => {
    const tokens = tracking.extractUsage({ usage: { prompt_tokens: 100, completion_tokens: 10, estimated: true } });
    await saveUsageStats({ provider, model, tokens, silent: true });
    expect(JSON.parse(db.get("SELECT tokens FROM usageHistory").tokens)).toMatchObject({ estimated: true });
  });

  it("retains approximate counters in flushed request details while redacting request bodies", async () => {
    vi.stubEnv("OBSERVABILITY_ENABLED", "true");
    const { buildRequestDetail } = await import("../../open-sse/handlers/chatCore/requestDetail.js");
    const details = await import("../../src/lib/db/repos/requestDetailsRepo.js");
    const tokens = tracking.canonicalizeUsage(tracking.extractUsage({ usage: {
      prompt_tokens: 100, completion_tokens: 10, estimated: true,
    } }));
    const accepted = await details.saveRequestDetail(buildRequestDetail({
      provider, model, tokens, request: { messages: [{ role: "user", content: "private fixture prompt" }] },
    }));
    expect(accepted).toEqual({ accepted: true });
    expect(await details.flushRequestDetails()).toMatchObject({ drained: true });
    const record = JSON.parse(db.get("SELECT data FROM requestDetails").data);
    expect(record.tokens).toMatchObject({ prompt_tokens: 100, completion_tokens: 10, estimated: true });
    expect(record.request).toEqual({ redacted: true });
    expect(JSON.stringify(record)).not.toContain("private fixture prompt");
  });

  it("returns and persists billed cost independently from the local tariff for native JSON", async () => {
    vi.stubEnv("OBSERVABILITY_ENABLED", "true");
    const { handleNonStreamingResponse } = await import("../../open-sse/handlers/chatCore/nonStreamingHandler.js");
    const details = await import("../../src/lib/db/repos/requestDetailsRepo.js");
    const result = await handleNonStreamingResponse(chatContext(Response.json({
      id: "chatcmpl-fixture", choices: [{ index: 0, message: { role: "assistant", content: "Test" }, finish_reason: "stop" }],
      usage: { ...chatUsage, cost: reportedCost },
    })));
    expect((await result.response.json()).usage).toMatchObject({ ...chatUsage, cost: reportedCost });
    await usage.flushUsageQueue();
    await vi.waitFor(async () => expect(await details.getRequestDetailQueueMetrics()).toMatchObject({ accepted: 1 }));
    await details.flushRequestDetails();
    const [row] = await usage.getUsageHistory();
    expect(row).toMatchObject({ status: "ok", tokens: { ...chatUsage, cost: reportedCost } });
    expect(row.cost).toBeCloseTo(0.0003, 12);
    expect(JSON.parse(db.get("SELECT data FROM requestDetails").data).tokens).toMatchObject({ cost: reportedCost });
  });

  it("keeps counters and a corrected zero reported on a separate SSE trailer when aggregating JSON", async () => {
    const { handleForcedSSEToJson } = await import("../../open-sse/handlers/chatCore/sseToJsonHandler.js");
    const result = await handleForcedSSEToJson(chatContext(chatSSE(
      chatChunk,
      { choices: [], usage: { ...chatUsage, cost: reportedCost } },
      { choices: [], usage: { cost: 0 } },
    )));
    expect((await result.response.json()).usage).toMatchObject({ ...chatUsage, cost: 0 });
    await usage.flushUsageQueue();
    const [row] = await usage.getUsageHistory();
    expect(row).toMatchObject({ status: "ok", tokens: { ...chatUsage, cost: 0 } });
    expect(row.cost).toBeCloseTo(0.0003, 12);
  });

  it.each(["json", "sse"])("preserves Responses cache-inclusive billing and Messages uncached input via %s (#3890)", async mode => {
    const { handleNonStreamingResponse } = await import("../../open-sse/handlers/chatCore/nonStreamingHandler.js");
    const { handleForcedSSEToJson } = await import("../../open-sse/handlers/chatCore/sseToJsonHandler.js");
    const response = { id: "resp_cache", object: "response", model, status: "completed", output: [
      { type: "message", id: "msg_one", role: "assistant", status: "completed", content: [{ type: "output_text", text: "OK" }] },
    ], usage: { input_tokens: 21729, input_tokens_details: { cached_tokens: 20992, cache_write_tokens: 0 },
      output_tokens: 11, total_tokens: 21740, output_tokens_details: { reasoning_tokens: 0 } } };
    const upstream = mode === "sse" ? chatSSE({ type: "response.completed", response }) : Response.json(response);
    const run = mode === "sse" ? handleForcedSSEToJson : handleNonStreamingResponse;
    const result = await run({ ...chatContext(upstream), sourceFormat: FORMATS.CLAUDE, targetFormat: FORMATS.OPENAI_RESPONSES });
    expect((await result.response.json()).usage).toMatchObject({ input_tokens: 737, cache_read_input_tokens: 20992, output_tokens: 11 });
    await usage.flushUsageQueue();
    expect(await usage.getUsageHistory()).toMatchObject([{ tokens: { prompt_tokens: 21729, cached_tokens: 20992,
      completion_tokens: 11, total_tokens: 21740 } }]);
  });

  it("stores a reported charge without counters while leaving the tariff estimate unknown", async () => {
    const { handleForcedSSEToJson } = await import("../../open-sse/handlers/chatCore/sseToJsonHandler.js");
    const result = await handleForcedSSEToJson(chatContext(chatSSE(chatChunk, { choices: [], usage: { cost: reportedCost } })));
    expect((await result.response.json()).usage).toEqual({ cost: reportedCost });
    await usage.flushUsageQueue();
    expect(await usage.getUsageHistory()).toMatchObject([{ status: "ok", cost: null, tokens: { cost: reportedCost, token_counts_missing: true } }]);
  });

  it.each([false, true])("retains an output-only count and any earlier measured prompt count (split=%s)", async split => {
    const { handleForcedSSEToJson } = await import("../../open-sse/handlers/chatCore/sseToJsonHandler.js");
    const first = split ? [{ choices: [], usage: { prompt_tokens: 100 } }] : [];
    const result = await handleForcedSSEToJson(chatContext(chatSSE(
      ...first, chatChunk, { choices: [], usage: { completion_tokens: 10, cost: reportedCost } },
    )));
    const publicUsage = (await result.response.json()).usage;
    expect(publicUsage).toEqual(split ? { ...chatUsage, cost: reportedCost } : { completion_tokens: 10, cost: reportedCost });
    await usage.flushUsageQueue();
    const [row] = await usage.getUsageHistory();
    expect(row.tokens).toMatchObject(split ? { ...chatUsage, cost: reportedCost }
      : { completion_tokens: 10, cost: reportedCost, token_counts_partial: true });
    if (split) expect(row.cost).toBeCloseTo(0.0003, 12);
    else {
      expect(row.cost).toBeNull();
      expect(row.tokens).not.toHaveProperty("prompt_tokens");
      expect(row.tokens).not.toHaveProperty("total_tokens");
    }
  });

  it("keeps failed and successful aggregations independent of missing or separate counters", async () => {
    const { handleForcedSSEToJson } = await import("../../open-sse/handlers/chatCore/sseToJsonHandler.js");
    const result = await handleForcedSSEToJson(chatContext(chatSSE(chatChunk, { choices: [], usage: { prompt_tokens: 17 } })));
    expect((await result.response.json()).usage).toEqual({ prompt_tokens: 17 });
    await usage.flushUsageQueue();
    const [record] = await usage.getUsageHistory();
    expect(record.cost).toBeNull();
    expect(record.tokens).toMatchObject({ prompt_tokens: 17, token_counts_partial: true });
    expect(record.tokens).not.toHaveProperty("completion_tokens");
  });

  it("returns real cost on streaming usage frames and keeps it when counters arrive separately", async () => {
    const { handleStreamingResponse, buildOnStreamComplete } = await import("../../open-sse/handlers/chatCore/streamingHandler.js");
    const { createStreamController } = await import("../../open-sse/utils/streamHandler.js");
    const ctx = chatContext(chatSSE(chatChunk, { choices: [], usage: { cost: reportedCost } }, { choices: [], usage: chatUsage }), true);
    const streamController = createStreamController({ provider, model });
    const result = await handleStreamingResponse({ ...ctx, ...buildOnStreamComplete(ctx), streamController });
    const wire = await result.response.text();
    expect(wire).toContain(JSON.stringify({ ...chatUsage, cost: reportedCost }));
    await usage.flushUsageQueue();
    expect(await usage.getUsageHistory()).toMatchObject([{ status: "ok", tokens: { ...chatUsage, cost: reportedCost } }]);
  });

  it.each([undefined, 0])("keeps measured counters and a failed outcome with SSE error cost %j", async errorCost => {
    const { handleForcedSSEToJson } = await import("../../open-sse/handlers/chatCore/sseToJsonHandler.js");
    const result = await handleForcedSSEToJson(chatContext(chatSSE(
      { choices: [], usage: { prompt_tokens: 500, completion_tokens: 50, estimated: true } },
      { choices: [], usage: { ...chatUsage, cost: reportedCost } },
      { error: { type: "server_error", message: "test failure" }, ...(errorCost === undefined ? {} : { usage: { cost: errorCost } }) },
    )));
    expect(result.success).toBe(false);
    await usage.flushUsageQueue();
    const rows = await usage.getUsageHistory();
    expect(rows).toMatchObject([{ status: "error", tokens: { ...chatUsage, cost: errorCost ?? reportedCost } }]);
    expect(rows[0].tokens).not.toHaveProperty("estimated");
  });

  it.each([false, true])("never marks an HTTP-200 Codex failure as successful in SQLite (stream=%s, #4104)", async stream => {
    vi.stubEnv("OBSERVABILITY_ENABLED", "true");
    const details = await import("../../src/lib/db/repos/requestDetailsRepo.js");
    const { handleForcedSSEToJson } = await import("../../open-sse/handlers/chatCore/sseToJsonHandler.js");
    const { handleStreamingResponse, buildOnStreamComplete } = await import("../../open-sse/handlers/chatCore/streamingHandler.js");
    const { createStreamController } = await import("../../open-sse/utils/streamHandler.js");
    const response = { id: "resp_failure", object: "response", model, status: "in_progress", output: [] };
    const error = { type: "server_error", code: "server_error", message: "fixture upstream failure" };
    const receipt = { input_tokens: 29, input_tokens_details: { cached_tokens: 23 }, output_tokens: 5, total_tokens: 34 };
    const upstream = chatSSE(
      { type: "response.created", response },
      { type: "response.in_progress", response: { ...response, usage: receipt } },
      { type: "error", ...error },
      { type: "response.failed", response: { ...response, status: "failed", error, usage: receipt } },
    );
    const ctx = {
      ...chatContext(upstream, stream), provider: "codex", onRequestSuccess: vi.fn(),
      sourceFormat: FORMATS.OPENAI_RESPONSES, targetFormat: FORMATS.OPENAI_RESPONSES,
      clientRawRequest: { endpoint: "/v1/responses" },
    };
    if (stream) {
      const streamController = createStreamController(ctx);
      const result = await handleStreamingResponse({ ...ctx, ...buildOnStreamComplete(ctx), streamController });
      const wire = await result.response.text();
      expect(wire).toMatch(/"(?:error|response\.failed)"/);
      expect(wire).not.toContain("response.completed");
    } else {
      const result = await handleForcedSSEToJson(ctx);
      expect(result.success).toBe(false);
      expect(result.response.status).toBeGreaterThanOrEqual(400);
      expect(result.response.headers.get("x-should-retry")).toBe("false");
    }
    expect(ctx.onRequestSuccess).not.toHaveBeenCalled();
    const tokens = { prompt_tokens: 29, cached_tokens: 23, completion_tokens: 5, total_tokens: 34 };
    await usage.flushUsageQueue();
    expect(await usage.getUsageHistory()).toMatchObject([{ provider: "codex", status: "error", tokens }]);
    await vi.waitFor(async () => {
      await details.flushRequestDetails();
      const rows = db.all("SELECT status, data FROM requestDetails");
      expect(rows).toMatchObject([{ status: "failed" }]);
      expect(JSON.parse(rows[0].data)).toMatchObject({ status: "failed", tokens });
    });
  });

  it("stores a streaming abort or terminal failure as exactly one non-success usage record", async () => {
    const { buildOnStreamComplete } = await import("../../open-sse/handlers/chatCore/streamingHandler.js");
    const failed = buildOnStreamComplete(chatContext(null, true));
    await failed.onStreamComplete({}, chatUsage, null, { failed: true, status: 502 });
    await failed.onStreamAborted({ usage: chatUsage }, "late abort");
    const aborted = buildOnStreamComplete(chatContext(null, true));
    await aborted.onStreamAborted({ usage: chatUsage }, "client disconnect");
    await aborted.onStreamComplete({}, chatUsage, null, { failed: false });
    await usage.flushUsageQueue();
    expect(await usage.getUsageHistory()).toMatchObject([
      { status: "error", tokens: chatUsage },
      { status: "aborted", tokens: chatUsage },
    ]);
  });
});
