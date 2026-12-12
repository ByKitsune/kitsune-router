import { beforeEach, describe, expect, it, vi } from "vitest";
import { getModelSupportedFormats, getModelUpstreamId } from "../../open-sse/config/providerModels.js";
import { CodexExecutor } from "../../open-sse/executors/codex.js";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { getReviewedModelMetadata } from "../../open-sse/providers/metadata/reviewed.js";
import { getPricingForModel } from "../../open-sse/providers/pricing.js";
import { getServiceTierAvailability } from "../../open-sse/providers/serviceTiers.js";
import { resolveTransport } from "../../open-sse/services/provider.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {},
  enqueueRequestUsage: async entry => ({ accepted: true, eventId: entry.eventId }),
}));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));

const model = "gpt-6.3-astra";
const fixedEfforts = ["low", "medium", "high", "xhigh", "max"];
const input = [{ role: "user", content: [{ type: "input_audio", file_id: "file_fixture" }] }];

beforeEach(() => proxyAwareFetch.mockReset());

describe("GPT-6.3 Astra route contracts", () => {
  it("registers the native API endpoints and exact Codex Responses model ID", () => {
    expect(getModelSupportedFormats("openai", model)).toEqual([FORMATS.OPENAI, FORMATS.OPENAI_RESPONSES]);
    expect(resolveTransport("openai", FORMATS.OPENAI, model).baseUrl).toBe("https://api.openai.com/v1/chat/completions");
    expect(resolveTransport("openai", FORMATS.OPENAI_RESPONSES, model).baseUrl).toBe("https://api.openai.com/v1/responses");
    expect(getModelUpstreamId("cx", model)).toBe(model);
    expect(new CodexExecutor().buildUrl(model, true)).toBe("https://chatgpt.com/backend-api/codex/responses");
  });

  it("keeps the public API limits and subscription context and rates separate", () => {
    expect(getCapabilitiesForModel("openai", model)).toMatchObject({
      contextWindow: 1050000, maxInput: 922000, maxOutput: 128000,
      audioInput: true, vision: true, pdf: true, videoInput: false, thinkingEfforts: fixedEfforts,
    });
    expect(getCapabilitiesForModel("codex", model)).toMatchObject({ audioInput: true, pdf: false, videoInput: false, thinkingEfforts: fixedEfforts });
    const codex = getReviewedModelMetadata("codex", model);
    expect(codex.limits).toMatchObject({ cliDefaultContext: 272000, cliMaxContext: 872000, cliMinimumVersion: "0.177.0",
      cliReasoningEfforts: [...fixedEfforts, "ultra", "persistent"], authenticatedRouteVerified: false });
    expect(codex.billing.planPricing).toMatchObject({ input: 200, cached: 10, output: 1000, currency: "credits" });
    expect(getPricingForModel("codex", model)).toMatchObject({ input: null, output: null, cached: null });
  });

  it("prices Standard, Fast and Batch text separately and rejects unsupported speeds", () => {
    const pricing = getPricingForModel("openai", model);
    expect(pricing).toMatchObject({ input: 8, output: 40, cached: 0.4, cache_write_30m: 10, cache_write_12h: 20,
      tier: { threshold: 272000, inclusive: false, input: 16, output: 60, cached: 0.8 },
      service_tiers: { fast: { input: 16, tier: { input: 32, output: 120 } }, batch: { input: 4, tier: { input: 8, output: 30 } } } });
    expect(pricing.service_tiers).not.toHaveProperty("ultrafast");
    expect(getServiceTierAvailability("openai", model, "fast").status).toBe("supported");
    expect(getServiceTierAvailability("openai", model, "flex").status).toBe("unsupported");
    for (const provider of ["openai", "codex"]) {
      expect(getServiceTierAvailability(provider, model, "ultrafast").status).toBe("unsupported");
    }
  });

  it("preserves native Responses audio and validates direct API controls", () => {
    const translate = body => translateRequest(FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI_RESPONSES, model, body, true, null, "openai");
    expect(translate({ model, input, prompt_cache_options: { ttl: "12h" }, reasoning: { effort: "max" } })).toMatchObject({
      model, input, prompt_cache_options: { ttl: "12h" }, reasoning: { effort: "max" },
    });
    expect(() => translate({ model, input, reasoning: { mode: "pro" } })).toThrow(expect.objectContaining({ param: "reasoning.mode" }));
  });

  it("uses native Chat for text and Responses for Chat requests with tools", async () => {
    const send = extra => handleChatCore({
      body: { model, messages: [{ role: "user", content: "Continue." }], ...extra },
      modelInfo: { provider: "openai", model }, credentials: { apiKey: "fixture" }, sourceFormatOverride: FORMATS.OPENAI,
    });
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ error: { message: "Fixture response" } }, { status: 400 }));
    await send({});
    expect(proxyAwareFetch.mock.calls[0][0]).toBe("https://api.openai.com/v1/chat/completions");

    proxyAwareFetch.mockResolvedValueOnce(Response.json({ error: { message: "Fixture response" } }, { status: 400 }));
    await send({ reasoning_effort: "high", tools: [{ type: "function", function: { name: "lookup", parameters: { type: "object" } } }] });
    expect(proxyAwareFetch.mock.calls[1][0]).toBe("https://api.openai.com/v1/responses");
    expect(JSON.parse(proxyAwareFetch.mock.calls[1][1].body)).toMatchObject({
      reasoning: { effort: "high" }, tools: [{ type: "function", name: "lookup" }],
    });

    const result = await send({ messages: [{ role: "user", content: input[0].content }] });
    expect(result.status).toBe(400);
    expect(result.diagnostics).toMatchObject({ code: "unsupported_parameter", param: "messages.0.content.0" });
    expect(proxyAwareFetch).toHaveBeenCalledTimes(2);
  });

  it("preserves native Codex audio with the fixed low default and opt-in summary", () => {
    const executor = new CodexExecutor();
    const wire = executor.transformRequest(model, { model, input: structuredClone(input) }, true, {});
    expect(wire).toMatchObject({ model, input, reasoning: { effort: "low" } });
    expect(wire.reasoning).not.toHaveProperty("summary");
    for (const effort of ["ultra", "persistent"]) {
      expect(() => executor.transformRequest(model, { model, input, reasoning: { effort } }, true, {})).toThrow(/reasoning effort/);
    }
  });
});
