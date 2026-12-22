import { beforeEach, describe, expect, it, vi } from "vitest";
import "../translator/registerAll.js";
import { getDefaultModel, getModelUpstreamId, getProviderModels } from "../../open-sse/config/providerModels.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { getReviewedModelMetadata } from "../../open-sse/providers/metadata/reviewed.js";
import { getPricingForModel } from "../../open-sse/providers/pricing.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { normalizeClaudePassthrough, prepareClaudeRequest } from "../../open-sse/translator/formats/claude.js";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {},
  enqueueRequestUsage: async entry => ({ accepted: true, eventId: entry.eventId }),
}));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
beforeEach(() => proxyAwareFetch.mockReset().mockImplementation(async () => Response.json({
  id: "msg_fixture", type: "message", role: "assistant", content: [{ type: "text", text: "ok" }],
  stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
})));

const request = (model, fields = {}) => ({
  model, max_tokens: 1024, messages: [{ role: "user", content: "Explain this." }], ...fields,
});
const dispatch = (provider, body, providerThinking) => handleChatCore({
  body, modelInfo: { provider, model: body.model }, credentials: { apiKey: "fixture", accessToken: "fixture" },
  sourceFormatOverride: "claude", providerThinking, connectionId: "fixture",
  clientRawRequest: { endpoint: "/v1/messages", body, headers: { "user-agent": "claude-cli/fixture" } },
});

describe.each(["opus", "sonnet"])("Claude %s 5.6", family => {
  const model = `claude-${family}-5-6`;
  const dotted = `claude-${family}-5.6`;

  it.each(["anthropic", "claude", "cc"])("keeps 5.5 default with explicit 5.6 routing on %s", provider => {
    expect(getDefaultModel(provider)).toBe("claude-opus-5-5");
    expect(getProviderModels(provider).filter(row => row.id === model)).toHaveLength(1);
    expect(getModelUpstreamId(provider, dotted + "(max)")).toBe(model + "(max)");
    expect(getCapabilitiesForModel(provider, dotted)).toMatchObject({
      contextWindow: 1000000, maxOutput: 128000, thinkingFormat: "claude-adaptive",
      thinkingCanDisable: false, forcedToolChoice: false, thinkingEfforts: ["low", "medium", "high", "xhigh", "max"],
    });
    expect(getReviewedModelMetadata(provider, model)).toMatchObject({
      billing: { kind: provider === "anthropic" ? "api" : "api-reference" },
      limits: { authenticatedRouteVerified: false, apiDefaultEffort: "medium" },
    });
    expect(getPricingForModel(provider, dotted)).toMatchObject(family === "opus"
      ? { input: 4, output: 20, cached: 0.20, cache_creation: 5, cache_creation_1h: 8 }
      : { input: 2, output: 10, cached: 0.10, cache_creation: 2.5, cache_creation_1h: 4 });
  });

  it.each(["anthropic", "claude"])("preserves explicit modes, caller extensions and system turns on %s", provider => {
    for (const effort of [null, "low", "medium", "high", "xhigh", "max"]) {
      const body = request(model, {
        thinking: { type: "adaptive", display: "omitted", block_binding: { prefix_mismatch_behavior: "error" } },
        ...(effort ? { output_config: { effort } } : {}),
      });
      body.messages.push({ role: "assistant", content: "Prior." }, { role: "system", content: "Keep it short." },
        { role: "user", content: "Continue." });
      const before = structuredClone(body);
      const out = translateRequest("claude", "claude", model, body, false, null, provider);
      expect(out.thinking).toMatchObject(before.thinking);
      expect(out.output_config?.effort).toBe(effort ?? undefined);
      expect(out.messages.map(m => m.role)).toEqual(["user", "assistant", "system", "user"]);
      expect(body).toEqual(before);
    }
  });

  it.each([
    [{ thinking: { type: "disabled" } }, "thinking.type"],
    [{ thinking: { type: "between_tools" } }, "thinking.type"],
    [{ thinking: { type: "enabled", budget_tokens: 1024 } }, "thinking.type"],
    [{ thinking: { type: "adaptive", budget_tokens: 20 } }, "thinking.budget_tokens"],
    [{ reasoning_effort: "none" }, "reasoning_effort"],
    [{ reasoning: { enabled: false } }, "reasoning.enabled"],
    [{ output_config: { effort: "ultra" } }, "output_config.effort"],
    [{ temperature: null }, "temperature"], [{ thinking: null }, "thinking"],
    [{ temperature: 0 }, "temperature"], [{ top_p: 1 }, "top_p"], [{ top_k: 0 }, "top_k"],
    [{ generationConfig: { topP: 0.2 } }, "generationConfig.topP"],
    [{ messages: [{ role: "assistant", content: "Prefill" }] }, "messages.0.role"],
    [{ tool_choice: { type: "tool", name: "run" } }, "tool_choice"],
    [{ tool_choice: { type: "any" } }, "tool_choice"],
    [{ tools: [{ type: "computer_20251124" }] }, "tools.0.type"],
    [{ tools: [{ type: "text_editor_20250124" }] }, "tools.0.type"],
    [{ tools: [{ type: "advisor_20260301", model: "claude-sonnet-5-5" }] }, "tools.0.model"],
    [{ fallbacks: [{ model: "claude-haiku-5-5" }] }, "fallbacks.0.model"],
    [{ max_tokens: 128001 }, "max_tokens"],
  ])("rejects unsupported intent %j before normalization", (fields, param) => {
    const body = request(dotted, fields);
    const before = structuredClone(body);
    for (const run of [
      () => translateRequest("claude", "claude", dotted, body, false, null, "anthropic"),
      () => normalizeClaudePassthrough(body, dotted, null, "claude"),
      () => prepareClaudeRequest(body, "anthropic"),
    ]) expect(run).toThrow(expect.objectContaining({ code: "unsupported_parameter", param }));
    expect(body).toEqual(before);
  });

  it("validates aliases and other source formats before losing intent", () => {
    for (const [from, id, fields, param] of [
      ["openai", `cc/${dotted}(off)`, {}, "model"],
      ["openai", `${model}(1024)`, {}, "model"],
      ["openai", dotted, { tool_choice: "required" }, "tool_choice"],
      ["openai-responses", model, { reasoning: { effort: "none" } }, "reasoning.effort"],
      ["openai-responses", model, { input: [{ role: "assistant", content: "prefill" }] }, "input.0.role"],
    ]) expect(() => translateRequest(from, "claude", id, request(id, fields), true, null, "cc"))
      .toThrow(expect.objectContaining({ code: "unsupported_parameter", param }));
  });

  it("preserves mid-conversation instructions on a provider-prefixed dotted model", () => {
    const body = request("cc/" + dotted);
    body.messages.push({ role: "system", content: "Keep it short." }, { role: "user", content: "Continue." });
    const out = translateRequest("claude", "claude", model, body, false, null, "claude");
    expect(out.messages.map(m => m.role)).toEqual(["user", "system", "user"]);
  });

  it("passes native allowed fallbacks and tools without replacing their meaning", () => {
    const body = request(model, {
      tools: [{ type: "advisor_20260301", name: "advisor", model }, { type: "computer_toolset_20260801" }],
      tool_choice: { type: "auto" }, fallbacks: [{ model: `claude-${family}-5-5` }],
    });
    const original = structuredClone(body);
    normalizeClaudePassthrough(body, model, null, "anthropic");
    expect(body.tools).toEqual(original.tools);
    expect(body.fallbacks).toEqual(original.fallbacks);
  });

  it.each(["anthropic", "claude"])("returns 400 before any network call on %s", async provider => {
    const result = await dispatch(provider, request(dotted, { top_k: 0 }));
    expect(result.response.status).toBe(400);
    expect(await result.response.json()).toMatchObject({ error: { param: "top_k", code: "unsupported_parameter" } });
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it.each(["anthropic", "claude"])("sends the selected canonical model and keeps automatic effort implicit on %s", async provider => {
    const result = await dispatch(provider, request(dotted), { mode: "on" });
    expect(result.success).toBe(true);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    const wire = JSON.parse(proxyAwareFetch.mock.calls[0][1].body);
    expect(wire.model).toEqual(model);
    expect(wire.thinking).toEqual({ type: "adaptive" });
    expect(wire.output_config?.effort).toBeUndefined();
  });
});
