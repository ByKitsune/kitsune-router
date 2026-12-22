import { beforeEach, describe, expect, it, vi } from "vitest";
import "../translator/registerAll.js";

const upstream = vi.hoisted(() => vi.fn());
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: upstream }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(), appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  enqueueRequestUsage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
}));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {},
  logProviderResponse() {}, logConvertedResponse() {}, logError() {},
  appendProviderChunk() {}, appendConvertedChunk() {}, flush() {},
}) }));

import { enqueueRequestUsage } from "@/lib/usageDb.js";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { calculateCostFromTokens, getPricingForModel } from "../../open-sse/providers/pricing.js";
import { getServiceTierAccounting, prepareServiceTierRequest, supportsServiceTiers } from "../../open-sse/providers/serviceTiers.js";

const at = { timestamp: "2026-12-22T18:00:00Z" };
const routes = [
  ["perplexity-agent", "openai/gpt-6.1-terra", "flex", 0.003],
  ["vercel-ai-gateway", "google/gemini-2.5-flash", "priority", 0.00504],
  ["morph", "morph-glm53-744b", "batch", 0.001531],
];

beforeEach(() => { vi.clearAllMocks(); });

describe.each(routes)("delivered service tiers on %s", (provider, model, tier, total) => {
  it.each([false, true])("records actual usage with the original request unchanged (stream=%s)", async stream => {
    const responses = provider === "perplexity-agent";
    const body = {
      model, stream, service_tier: tier,
      ...(responses ? { input: "Test" } : { messages: [{ role: "user", content: "Test" }] }),
    };
    expect(supportsServiceTiers(provider)).toBe(false);
    expect(prepareServiceTierRequest(provider, model, body, "fast")).toBeNull();
    const reply = responses ? {
      id: "resp_1", object: "response", status: "completed", model, service_tier: tier,
      output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "OK" }] }],
      usage: { input_tokens: 1000, output_tokens: 1000, total_tokens: 2000 },
    } : {
      id: "chat_1", object: "chat.completion", model, service_tier: tier,
      choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1000, completion_tokens: 1000, total_tokens: 2000 },
    };
    const event = responses
      ? { type: "response.completed", response: reply }
      : { ...reply, object: "chat.completion.chunk", choices: [{ index: 0, delta: { content: "OK" }, finish_reason: "stop" }] };
    const sse = "data: " + JSON.stringify(event) + "\n\n" + (responses ? "" : "data: [DONE]\n\n");
    upstream.mockResolvedValueOnce(stream
      ? new Response(sse, { headers: { "content-type": "text/event-stream" } })
      : Response.json(reply));
    const result = await handleChatCore({
      modelInfo: { provider, model }, body, credentials: { apiKey: "offline-tier-test" },
      connectionId: "offline-tier", sourceFormatOverride: responses ? "openai-responses" : "openai",
      log: { debug() {}, info() {}, warn() {} },
    });
    expect(result.success).toBe(true);
    await result.response.text();
    expect(upstream).toHaveBeenCalledTimes(1);
    expect(JSON.parse(upstream.mock.calls[0][1].body)).toMatchObject({ model, service_tier: tier });
    expect(enqueueRequestUsage).toHaveBeenCalledTimes(1);
    const { tokens } = enqueueRequestUsage.mock.calls[0][0];
    expect(tokens).toMatchObject({ requestedServiceTier: tier, actualServiceTier: tier });
    expect(calculateCostFromTokens(tokens, getPricingForModel(provider, model, at))).toBeCloseTo(total, 12);
  });

  it("preserves uncertain and downgraded deliveries", () => {
    const selection = { requestedServiceTier: tier };
    const quote = getPricingForModel(provider, model, at);
    const usage = { prompt_tokens: 1000, completion_tokens: 1000 };
    const price = reply => calculateCostFromTokens({ ...usage, ...getServiceTierAccounting(provider, selection, reply) }, quote);
    expect(price(null)).toBeNull();
    expect(price({ type: "response.in_progress", response: { service_tier: tier } })).toBeNull();
    expect(price({ service_tier: "auto" })).toBeNull();
    expect(price({ service_tier: "future-service" })).toBeNull();
    expect(price({ service_tier: "default" })).toBeCloseTo(calculateCostFromTokens(usage, quote), 12);
    expect(price({ type: "response.completed", response: { service_tier: tier } })).toBeCloseTo(total, 12);
    expect(getServiceTierAccounting(provider)).toBeNull();
  });
});

it("limits evidence to exact gateway identities", () => {
  for (const provider of ["pa", "pplx-responses", "vercel", "morphllm"]) {
    expect(getServiceTierAccounting(provider, null, { service_tier: "priority" })).toMatchObject({ actualServiceTier: "priority" });
  }
  expect(getServiceTierAccounting("perplexity", null, { service_tier: "priority" })).toBeNull();
  expect(getServiceTierAccounting("custom", null, { service_tier: "priority" })).toBeNull();
});
