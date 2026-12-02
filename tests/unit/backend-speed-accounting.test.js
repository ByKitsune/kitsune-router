import { beforeEach, describe, expect, it, vi } from "vitest";
import "../translator/registerAll.js";

vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(), appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}), enqueueRequestUsage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
}));
import { saveRequestDetail, enqueueRequestUsage } from "@/lib/usageDb.js";
import { handleNonStreamingResponse } from "../../open-sse/handlers/chatCore/nonStreamingHandler.js";
import { handleForcedSSEToJson } from "../../open-sse/handlers/chatCore/sseToJsonHandler.js";
import { buildOnStreamComplete } from "../../open-sse/handlers/chatCore/streamingHandler.js";
import { createSSEStream } from "../../open-sse/utils/stream.js";
import { calculateCostBreakdown, MODEL_PRICING, getPricingForModel } from "../../open-sse/providers/pricing.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";

beforeEach(() => vi.clearAllMocks());
const logger = { logProviderResponse() {}, logConvertedResponse() {} };
const tokens = { input_tokens: 20, output_tokens: 5, total_tokens: 25 };
const reply = actual => ({
  id: "resp_fixture", object: "response", model: "gpt-6.1-sol", status: "completed",
  ...(actual == null ? {} : { service_tier: actual }), usage: tokens,
  output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] }],
});
const sse = events => events.map(event => `data: ${JSON.stringify(event)}\n\n`).join("");
function context(requested, sourceFormat = "openai") {
  return {
    provider: "openai", model: "gpt-6.1-sol", sourceFormat, targetFormat: "openai-responses",
    body: { model: "gpt-6.1-sol", ...(requested == null ? {} : { service_tier: requested }) },
    serviceTier: { requestedServiceTier: requested ?? null, wireServiceTier: requested ?? null },
    stream: false, requestStartTime: Date.now(), connectionId: "offline-speed",
    trackDone() {}, appendLog() {}, reqLogger: logger,
  };
}

describe("first-party Claude Fable 5.2 pricing", () => {
  const model = "claude-fable-5-2";
  const timestamp = "2026-12-02T12:00:00Z";
  const nativeUsage = { input_tokens: 20, cache_read_input_tokens: 5, output_tokens: 5 };
  const reply = usage => ({ id: "msg_fixture", type: "message", role: "assistant", model,
    stop_reason: "end_turn", content: [{ type: "text", text: "ok" }], usage,
  });
  const options = { ...context("fast", "claude"), provider: "anthropic", model, targetFormat: "claude" };

  it.each([["standard", "default", 0.000361], ["fast", "fast", 0.000722], [undefined, null, null]])(
    "prices the delivered native usage.speed %s", async (speed, delivered, expected) => {
      const result = await handleNonStreamingResponse({ ...options, providerResponse: Response.json(reply({ ...nativeUsage, speed })) });
      expect(result.success).toBe(true);
      const { tokens } = enqueueRequestUsage.mock.calls[0][0];
      expect(tokens).toMatchObject({ requestedServiceTier: "fast", actualServiceTier: delivered });
      const pricing = getPricingForModel("anthropic", model, { timestamp });
      expect(pricing).toMatchObject({ cache_creation: 10, cache_creation_1h: 16, service_tiers: { fast: { cache_creation: 20, cache_creation_1h: 32 } } });
      const cost = calculateCostBreakdown(tokens, pricing).totalCost;
      if (expected === null) expect(cost).toBeNull();
      else expect(cost).toBeCloseTo(expected, 12);
      expect(calculateCostBreakdown(tokens, getPricingForModel("anthropic", model, { timestamp: "2026-11-08T12:00:00Z" })).totalCost).toBeNull();
      expect(calculateCostBreakdown(tokens, getPricingForModel("claude", model, { timestamp })).totalCost).toBeNull();
    });

  it("carries the final delivery evidence through streamed Messages and forced JSON", async () => {
    const events = [
      { type: "message_start", message: { ...reply({ input_tokens: 20, cache_read_input_tokens: 5, speed: "fast" }), content: [], stop_reason: null } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
      { type: "content_block_stop", index: 0 },
      { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 5, speed: "standard" } },
      { type: "message_stop" },
    ];
    const { onStreamComplete } = buildOnStreamComplete({ ...options, stream: true });
    const transform = createSSEStream({ provider: "anthropic", model, sourceFormat: "claude", targetFormat: "claude", onStreamComplete });
    await expect(new Response(new Response(sse(events)).body.pipeThrough(transform)).text()).resolves.toContain('"speed":"standard"');
    const providerResponse = new Response(sse(events), { headers: { "content-type": "text/event-stream" } });
    const result = await handleForcedSSEToJson({ ...options, providerResponse });
    expect(result.success).toBe(true);
    expect(enqueueRequestUsage.mock.calls).toHaveLength(2);
    for (const [entry] of enqueueRequestUsage.mock.calls) {
      expect(entry.tokens).toMatchObject({ requestedServiceTier: "fast", actualServiceTier: "default" });
    }
  });
});

describe("first-party Claude Opus Fast pricing", () => {
  it.each([
    ["claude-opus-5-5", { input: 8, output: 40, cached: 0.4, cache_creation: 10, cache_creation_1h: 16 }, 0.012],
    ["claude-opus-5", { input: 10, output: 50, cached: 1, cache_creation: 12.5, cache_creation_1h: 20 }, 0.015],
  ])("prices delivered %s Fast on the native API", (model, rates, expected) => {
    const native = getPricingForModel("anthropic", model);
    const usage = { prompt_tokens: 1000, completion_tokens: 100, actualServiceTier: "fast" };
    expect(native.service_tiers.fast).toMatchObject(rates);
    expect(calculateCostBreakdown(usage, native).totalCost).toBeCloseTo(expected, 12);
    expect(calculateCostBreakdown(usage, getPricingForModel("claude", model)).totalCost).toBeNull();
  });
});

describe("requested versus delivered processing speed", () => {
  it.each([
    ["fast", "default", 0.00009], ["fast", "priority", 0.00018], ["ultrafast", "ultrafast", 0.00054],
    ["fast", null, null], ["auto", null, null], [null, "fast", 0.00018],
    [null, null, 0.00009], ["default", null, 0.00009],
  ])("accounts for request %s / actual %s without assuming Standard", async (requested, actual, expectedCost) => {
    const result = await handleNonStreamingResponse({ ...context(requested), providerResponse: Response.json(reply(actual)) });
    expect(result.success).toBe(true);
    const row = enqueueRequestUsage.mock.calls[0][0];
    expect(row.tokens).toMatchObject({ requestedServiceTier: requested, actualServiceTier: actual });
    expect(saveRequestDetail.mock.calls.at(-1)[0]).toMatchObject({ requestedServiceTier: requested, actualServiceTier: actual });
    const cost = calculateCostBreakdown(row.tokens, getPricingForModel("openai", "gpt-6.1-sol")).totalCost;
    if (expectedCost === null) expect(cost).toBeNull();
    else expect(cost).toBeCloseTo(expectedCost, 10);
    const body = await result.response.json();
    if (actual == null) expect(body).not.toHaveProperty("service_tier");
    else expect(body.service_tier).toBe(actual);
  });

  it("preserves actual tier in forced Responses-SSE to Chat JSON and usage", async () => {
    const providerResponse = new Response(sse([{ type: "response.completed", response: reply("default") }]), { headers: { "content-type": "text/event-stream" } });
    const result = await handleForcedSSEToJson({ ...context("fast"), providerResponse });
    expect((await result.response.json()).service_tier).toBe("default");
    expect(enqueueRequestUsage.mock.calls[0][0].tokens).toMatchObject({ requestedServiceTier: "fast", actualServiceTier: "default" });
    expect(saveRequestDetail.mock.calls.at(-1)[0]).toMatchObject({ requestedServiceTier: "fast", actualServiceTier: "default" });
  });

  it.each(["openai", "openai-responses"])("tracks actual tier in streamed %s output independently of requested Fast", async sourceFormat => {
    const { onStreamComplete } = buildOnStreamComplete({ ...context("fast", sourceFormat), stream: true });
    const transform = createSSEStream({ provider: "openai", model: "gpt-6.1-sol", sourceFormat, targetFormat: "openai-responses", onStreamComplete });
    const events = [
      { type: "response.created", response: { id: "resp_fixture", service_tier: "default" } },
      { type: "response.output_text.delta", delta: "ok" },
      { type: "response.completed", response: reply("default") },
    ];
    const wire = await new Response(new Response(sse(events)).body.pipeThrough(transform)).text();
    expect(wire).toContain('"service_tier":"default"');
    expect(enqueueRequestUsage.mock.calls[0][0].tokens).toMatchObject({ requestedServiceTier: "fast", actualServiceTier: "default" });
    expect(saveRequestDetail.mock.calls.at(-1)[0]).toMatchObject({ requestedServiceTier: "fast", actualServiceTier: "default" });
  });

  it("retains a Chat provider's actual tier on Responses SSE translation", async () => {
    const { onStreamComplete } = buildOnStreamComplete({ ...context("fast", "openai-responses"), targetFormat: "openai", stream: true });
    const transform = createSSEStream({ provider: "openai", model: "gpt-6.1-sol", sourceFormat: "openai-responses", targetFormat: "openai", onStreamComplete });
    const events = [
      { id: "chat_fixture", choices: [{ delta: { content: "ok" }, finish_reason: null }] },
      { id: "chat_fixture", choices: [{ delta: {}, finish_reason: "stop" }] },
      { id: "chat_fixture", service_tier: "priority", choices: [], usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 } },
    ];
    const wire = await new Response(new Response(sse(events)).body.pipeThrough(transform)).text();
    expect(wire).toContain('"service_tier":"priority"');
    expect(enqueueRequestUsage.mock.calls[0][0].tokens).toMatchObject({ requestedServiceTier: "fast", actualServiceTier: "priority" });
    expect(calculateCostBreakdown(enqueueRequestUsage.mock.calls[0][0].tokens, getPricingForModel("openai", "gpt-6.1-sol")).totalCost).toBeCloseTo(0.00018, 10);
  });

  it("keeps delivered speed unknown when an Ultrafast stream never confirms it", async () => {
    const { onStreamComplete } = buildOnStreamComplete({ ...context("ultrafast"), stream: true });
    const transform = createSSEStream({ provider: "openai", model: "gpt-6.1-sol", targetFormat: "openai-responses", sourceFormat: "openai", onStreamComplete });
    const wire = await new Response(new Response(sse([{ type: "response.completed", response: reply(null) }])).body.pipeThrough(transform)).text();
    expect(wire).not.toContain('"service_tier":"ultrafast"');
    expect(enqueueRequestUsage.mock.calls[0][0].tokens).toMatchObject({ requestedServiceTier: "ultrafast", actualServiceTier: null });
    expect(calculateCostBreakdown(enqueueRequestUsage.mock.calls[0][0].tokens, MODEL_PRICING["gpt-6.1-sol"]).totalCost).toBeNull();
  });

  it("marks implicit Codex premium defaults unconfirmed when the response has no tier", async () => {
    const ctx = context(null);
    ctx.provider = "codex";
    ctx.serviceTier.wireServiceTier = "ultrafast";
    await handleNonStreamingResponse({ ...ctx, providerResponse: Response.json(reply(null)) });
    const row = enqueueRequestUsage.mock.calls[0][0];
    expect(row.tokens).toMatchObject({ requestedServiceTier: null, actualServiceTier: null });
    expect(calculateCostBreakdown(row.tokens, MODEL_PRICING["gpt-6.1-sol"]).totalCost).toBeNull();
  });

  it("treats explicit native null as unconfirmed Auto rather than a Standard cost guarantee", async () => {
    const ctx = context(null);
    ctx.body.service_tier = null;
    ctx.serviceTier.selection = null;
    await handleNonStreamingResponse({ ...ctx, providerResponse: Response.json(reply(null)) });
    const row = enqueueRequestUsage.mock.calls[0][0];
    expect(row.tokens).toMatchObject({ requestedServiceTier: null, actualServiceTier: null });
    expect(calculateCostBreakdown(row.tokens, MODEL_PRICING["gpt-6.1-sol"]).totalCost).toBeNull();
  });
});

describe("executor boundary tier validation", () => {
  it("does not permit direct executors to send Ultrafast to Chat Completions", () => {
    const executor = new DefaultExecutor("openai");
    expect(() => executor.transformRequest("gpt-6-astra", { model: "gpt-6-astra", messages: [], service_tier: "ultrafast" }, true, {})).toThrow(/Responses/);
  });
  it("rejects direct executor typos rather than leaking an invalid paid request", () => {
    const executor = new DefaultExecutor("openai");
    expect(() => executor.transformRequest("gpt-6.1-sol", { input: "hi", service_tier: "turbo" }, true, {})).toThrow(/Invalid service_tier/);
  });
});
