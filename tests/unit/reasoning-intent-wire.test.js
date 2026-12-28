import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { getDeclaredModelCaps } from "../../open-sse/providers/declaredCaps.js";
import { setCatalogSource } from "../../open-sse/providers/capabilities.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { applyThinking, extractThinking } from "../../open-sse/translator/concerns/thinkingUnified.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";

// Exercise real admission, model resolution, translators and executor serialization.
// Stop at the transport boundary; the fixture does not perform inference.
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: vi.fn() }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {},
  enqueueRequestUsage: async entry => ({ accepted: true, eventId: entry.eventId }),
}));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {}, logOpenAIRequest() {},
  logProviderResponse() {}, logConvertedResponse() {}, logError() {},
}) }));

const compatible = "openai-compatible-chat-custom";
const vendor = "anthropic-compatible-custom";
const messages = [{ role: "user", content: "Reply briefly." }];
const contents = [{ role: "user", parts: [{ text: "Reply briefly." }] }];
const tool = { type: "function", name: "lookup", parameters: { type: "object", properties: {} } };
const translate = (source, target, model, fields, provider = compatible) =>
  translateRequest(source, target, model, fields, false, null, provider);

beforeEach(() => {
  vi.clearAllMocks();
  getDeclaredModelCaps.mockResolvedValue(undefined);
  proxyAwareFetch.mockImplementation(async () => Response.json({ error: { message: "Offline wire fixture" } }, { status: 400 }));
});

async function send(provider, model, source, fields, { apiType, providerThinking, error, agent } = {}) {
  const body = { model, stream: false, ...fields };
  const original = structuredClone(body);
  const result = await handleChatCore({
    body, modelInfo: { provider, model }, sourceFormatOverride: source, providerThinking,
    credentials: { apiKey: "offline", accessToken: "offline", projectId: "offline-project",
      providerSpecificData: { baseUrl: "https://fixture.invalid/v1", apiType } },
    clientRawRequest: { headers: agent ? { "user-agent": agent } : {}, body, endpoint: "/fixture" },
    connectionId: "offline-reasoning", log: { debug() {}, info() {}, warn() {}, error() {} },
  });
  expect(body).toEqual(original);
  if (error) {
    expect(proxyAwareFetch).not.toHaveBeenCalled();
    expect(result.status).toBe(400);
    expect(await result.response.json()).toMatchObject({ error });
    return;
  }
  expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
  const [url, options] = proxyAwareFetch.mock.calls[0];
  if (apiType) expect(new URL(url).pathname).toBe(apiType === "responses" ? "/v1/responses" : "/v1/chat/completions");
  return JSON.parse(options.body);
}

describe("compatible nodes distinguish missing metadata from a denial", () => {
  it.each([false, true])("keeps unknown-model Responses tools and reasoning together with stream=%s", async stream => {
    const request = { input: "Call lookup.", stream, reasoning: { effort: "high", summary: "detailed", context: "all_turns" },
      tools: [tool], max_output_tokens: 137, service_tier: "default", include: ["reasoning.encrypted_content"] };
    const wire = await send(compatible, "example-model", "openai-responses", request,
      { apiType: "responses", providerThinking: { mode: "low" } });
    expect(wire).toMatchObject(request);
    expect(wire).not.toHaveProperty("messages");
    expect(wire).not.toHaveProperty("reasoning_effort");
  });

  it("keeps an explicit native summary even when an unlisted model cannot inherit an injected effort", async () => {
    const wire = await send(compatible, "example-model", "openai-responses", {
      input: "Continue", reasoning: { summary: "detailed" },
    }, { apiType: "responses", providerThinking: { mode: "high" } });
    expect(wire.reasoning).toEqual({ summary: "detailed" });
    expect(wire).not.toHaveProperty("reasoning_effort");
  });

  it.each([undefined, { vision: true }, { reasoning: true }])("preserves Chat effort with unrelated or absent declarations %j", async caps => {
    getDeclaredModelCaps.mockResolvedValue(caps);
    const wire = await send(compatible, "custom/deployment", "claude", { messages, max_tokens: 32, output_config: { effort: "max" } }, { apiType: "chat" });
    expect(wire).toMatchObject({ max_tokens: 32, reasoning_effort: "max" });
    expect(wire).not.toHaveProperty("thinking");
  });

  it.each(["chat", "responses"])('respects an explicit negative on the %s endpoint', async apiType => {
    getDeclaredModelCaps.mockResolvedValue({ reasoning: false });
    const wire = await send(compatible, "example-model", "openai-responses", {
      input: "Call lookup.", reasoning: { effort: "high" }, tools: [tool], service_tier: "auto",
    }, { apiType });
    expect(wire.service_tier).toBe("auto");
    expect(wire).not.toHaveProperty("reasoning");
    expect(wire).not.toHaveProperty("reasoning_effort");
    expect(wire.tools[0].function?.name ?? wire.tools[0].name).toBe("lookup");
  });

  it("respects a route-scoped negative from the synced catalog", () => {
    const original = globalThis.__kitsuneRouterCatalogSource;
    setCatalogSource({ getModalities: (provider, model) => provider === compatible && model === "example-model" ? { reasoning: false } : null,
      getLimits: () => null });
    try {
      const wire = translate("openai-responses", "openai-responses", "example-model", { input: "Hello", reasoning: { effort: "high" } });
      expect(wire).not.toHaveProperty("reasoning");
    } finally { setCatalogSource(original); }
  });

  it.each([undefined, "claude-cli/fixture"])('retains vendor Messages effort without manufacturing a manual budget (%s)', async agent => {
    const fields = { messages, max_tokens: 50, thinking: { type: "adaptive", display: "omitted", vendor_field: "native" }, output_config: { effort: "xhigh" } };
    const wire = await send(vendor, "unlisted", "claude", fields, { agent });
    expect(wire.thinking).toEqual(fields.thinking);
    expect(wire.output_config).toEqual(fields.output_config);
    expect(wire).not.toHaveProperty("reasoning_effort");
  });

  it("does not overwrite a vendor's manual budget from a coincidentally adaptive Claude model name", () => {
    const fields = { messages, max_tokens: 4096, thinking: { type: "enabled", budget_tokens: 2048 }, output_config: { effort: "low" } };
    const wire = translate("claude", "claude", "claude-sonnet-4-6", fields, vendor);
    expect(wire.thinking).toEqual(fields.thinking);
    expect(wire.output_config).toEqual(fields.output_config);
  });

  it("does not let the native CLI path bypass a vendor's declared negative", async () => {
    getDeclaredModelCaps.mockResolvedValue({ reasoning: false });
    const wire = await send(vendor, "unlisted", "claude", { messages, max_tokens: 80, thinking: { type: "adaptive" }, output_config: { effort: "high" } },
      { agent: "claude-cli/fixture" });
    expect(wire).not.toHaveProperty("thinking");
    expect(wire.output_config?.effort).toBeUndefined();
  });
});

describe("the actual destination protocol owns effort and cap fields", () => {
  it.each(["gpt-5.6-luna", "gpt-6.1-sol", "step-5-preview-free", "custom-new"])('preserves explicit max on compatible %s instead of a family downgrade', model => {
    const chat = translate("claude", "openai", model, { messages, max_tokens: 33, thinking: { type: "enabled" }, output_config: { effort: "max" } });
    expect(chat.reasoning_effort).toBe("max");
    const reply = translate("openai", "openai-responses", `${model}(max)`, { messages, max_tokens: 33, reasoning_effort: "low", service_tier: "auto" });
    expect(reply).toMatchObject({ reasoning: { effort: "max" }, service_tier: "auto", max_output_tokens: 33 });
    expect(reply).not.toHaveProperty("reasoning_effort");
  });

  it.each(["muse-spark-1.3", "qwen3.7-plus", "DeepSeek-V4.1-Flash-1017"])('uses only nested reasoning on compatible Responses to %s', model => {
    const wire = translate("openai", "openai-responses", model, { messages, reasoning_effort: "xhigh", max_completion_tokens: 65 });
    expect(wire.reasoning.effort).toBe("xhigh");
    expect(wire.max_output_tokens).toBe(65);
    for (const key of ["enable_thinking", "thinking_budget", "thinking", "reasoning_effort"]) expect(wire).not.toHaveProperty(key);
  });

  it.each(["qwen3.7-plus", "deepseek-ai/DeepSeek-V4.1-Flash-1017"])('does not inject vendor enable markers into effort-only Chat on %s', model => {
    const wire = translate("openai", "openai", model, { messages, reasoning_effort: "xhigh" });
    expect(wire.reasoning_effort).toBe("xhigh");
    for (const field of ["thinking", "thinking_budget", "enable_thinking"]) expect(wire).not.toHaveProperty(field);
  });

  it("keeps an explicit compatible DeepSeek manual budget rather than a bare switch", () => {
    const wire = translate("openai", "openai", "deepseek-ai/DeepSeek-V4.1-Flash-1017", {
      messages, max_tokens: 4096, thinking: { type: "enabled", budget_tokens: 2048 },
    });
    expect(wire.thinking).toEqual({ type: "enabled", budget_tokens: 2048 });
    expect(wire.max_tokens).toBe(4096);
  });

  it.each(["openai", "openai-responses"])('keeps the DeepSeek disable signal from %s on either compatible wire', source => {
    const input = source === "openai" ? { messages, thinking: { type: "disabled" } } : { input: "Hello", reasoning: { effort: "none" } };
    const chat = translate(source, "openai", "deepseek-v4-pro", input);
    expect(chat.thinking).toEqual({ type: "disabled" });
    expect(chat).not.toHaveProperty("reasoning_effort");
    const reply = translate(source, "openai-responses", "deepseek-v4-pro", input);
    expect(reply.reasoning.effort).toBe("none");
    expect(reply).not.toHaveProperty("thinking");
  });

  it.each(["gpt-5", "gpt-5.4-mini", "gpt-5.4-nano", "gpt-5.6-luna", "o1", "o3-mini", "o4-mini"])(
    "normalizes a same-format compatible %s legacy output cap for modern Chat", model => {
      const wire = translate("openai", "openai", model, { messages, max_tokens: 46 });
      expect(wire.max_completion_tokens).toBe(46);
      expect(wire).not.toHaveProperty("max_tokens");
    });

  it("keeps native Responses effort above a stale Chat alias and a standalone compatibility field", () => {
    const wire = translate("openai-responses", "openai-responses", "example-model", {
      input: "Reply", reasoning: { effort: "low" }, reasoning_effort: "high", output_config: { effort: "medium" },
    });
    expect(wire.reasoning).toEqual({ effort: "low" });
    expect(wire).not.toHaveProperty("reasoning_effort");
    expect(wire).not.toHaveProperty("output_config");
  });

  it("keeps none with a function tool and the modern GPT-6 Chat allowance", async () => {
    const wire = await send(compatible, "gpt-6-luna", "openai", { messages, reasoning_effort: "none", max_tokens: 53,
      tools: [{ type: "function", function: { name: "lookup", parameters: tool.parameters } }] }, { apiType: "chat" });
    expect(wire).toMatchObject({ max_completion_tokens: 53, reasoning_effort: "none", tools: [{ function: { name: "lookup" } }] });
    expect(wire).not.toHaveProperty("max_tokens");
  });

  it.each([[{ max_tokens: 33 }, 33], [{ max_completion_tokens: 37, max_tokens: 99 }, 37],
    [{ max_output_tokens: 41, max_completion_tokens: 36, max_tokens: 45 }, 41], [{ max_output_tokens: null, max_tokens: 22 }, 22]])(
    "emits one native Responses cap for %j", (caps, expected) => {
      const wire = translate("openai-responses", "openai-responses", "unlisted", { input: "Reply", ...caps });
      expect(wire.max_output_tokens).toBe(expected);
      expect(wire).not.toHaveProperty("max_tokens");
      expect(wire).not.toHaveProperty("max_completion_tokens");
    });

  it.each(["openai", "claude"])("does not use the omitted-cap fallback as an unknown model's ceiling from %s", source => {
    const wire = translate(source, "claude", "unknown-model", { messages, max_tokens: 100000 }, vendor);
    expect(wire.max_tokens).toBe(100000);
  });

  it("retains the omitted allowance and real Claude output ceilings", () => {
    expect(translate("openai", "claude", "unknown-model", { messages }, vendor).max_tokens).toBe(64000);
    expect(translate("openai", "claude", "claude-sonnet-4-5", { messages, max_tokens: 100000 }, "claude").max_tokens).toBe(64000);
    expect(translate("openai", "claude", "claude-opus-4-8", { messages, max_tokens: 150000 }, "claude").max_tokens).toBe(128000);
  });

  it.each([null, "", "  "])("does not request an automatic summary for empty Chat effort %j", reasoning_effort => {
    const wire = translate("openai", "openai-responses", "example-model", { messages, reasoning_effort });
    expect(wire).not.toHaveProperty("reasoning");
    expect(wire).not.toHaveProperty("reasoning_effort");
    const explicit = translate("openai-responses", "openai-responses", "example-model", { input: "Reply", reasoning: { effort: reasoning_effort, summary: "auto" } });
    expect(explicit.reasoning).toEqual({ summary: "auto" });
  });

  it("does not infer a completion-only dialect from an unrelated model name ending in o1", () => {
    const wire = translate("claude", "openai", "studio1-local", { messages, max_tokens: 57 });
    expect(wire.max_tokens).toBe(57);
    expect(wire).not.toHaveProperty("max_completion_tokens");
  });

  it("normalizes active Messages controls without injecting Chat fields on the Go Messages endpoint", async () => {
    const wire = await send("opencode-go", "deepseek-v4-pro", "claude", { messages, max_tokens: 32, diagnostics: { previous_message_id: null },
      thinking: { type: "adaptive" }, output_config: { effort: "high" } }, { agent: "claude-cli/fixture" });
    expect(wire).toMatchObject({ thinking: { type: "adaptive" }, output_config: { effort: "high" }, max_tokens: 32 });
    expect(wire).not.toHaveProperty("diagnostics");
    expect(wire).not.toHaveProperty("reasoning_effort");
  });

  it("does not emit a naked enabled block or Chat effort on an Anthropic-style GLM target", () => {
    const wire = translate("openai", "claude", "glm-5.3", { messages, max_tokens: 40, reasoning_effort: "high" }, vendor);
    expect(wire).not.toHaveProperty("thinking");
    expect(wire).not.toHaveProperty("reasoning_effort");
    expect(wire.max_tokens).toBe(40);
  });
});

describe("independent switches, budgets and per-turn effort", () => {
  it.each([undefined, "claude-cli/fixture"])('keeps manual zero disabled beside independent effort on Messages (%s)', async agent => {
    const wire = await send("claude", "claude-sonnet-4-6", "claude", { messages, max_tokens: 16,
      thinking: { type: "enabled", budget_tokens: 0 }, output_config: { effort: "high" } }, { agent, providerThinking: { mode: "on" } });
    expect(wire.thinking).toEqual({ type: "disabled" });
    expect(wire.output_config.effort).toBe("high");
    expect(wire.max_tokens).toBe(16);
    expect(wire).not.toHaveProperty("reasoning_effort");
  });

  it.each([{ enable_thinking: false }, { thinking: false }, { budget_tokens: 0 }, { thinking_budget: 0 }])(
    "consumes a native CLI compatibility switch without leaking it or enabling thinking: %j", async controls => {
      const wire = await send("claude", "claude-sonnet-4-6", "claude", { messages, max_tokens: 16, ...controls },
        { agent: "claude-cli/fixture", providerThinking: { mode: "high" } });
      expect(wire.thinking).toEqual({ type: "disabled" });
      for (const key of ["reasoning_effort", "enable_thinking", "budget_tokens", "thinking_budget"]) expect(wire).not.toHaveProperty(key);
      expect(wire.max_tokens).toBe(16);
    });

  it.each(["claude-opus-5-5", "claude-fable-5-1"])("uses minimum supported effort instead of a rejected disabled arm for native %s", async model => {
    const wire = await send("claude", model, "claude", { messages, max_tokens: 16, thinking: { type: "disabled" } }, { agent: "claude-cli/fixture" });
    expect(wire).not.toHaveProperty("thinking");
    expect(wire.output_config.effort).toBe("low");
    expect(wire.max_tokens).toBe(16);
  });

  it("keeps a native manual budget alias exact on a model that supports both modes", async () => {
    const wire = await send("claude", "claude-sonnet-4-6", "claude", { messages, max_tokens: 4096, thinking_budget: 2048,
      output_config: { effort: "low" } }, { agent: "claude-cli/fixture" });
    expect(wire.thinking).toEqual({ type: "enabled", budget_tokens: 2048 });
    expect(wire.output_config.effort).toBe("low");
    expect(wire).not.toHaveProperty("thinking_budget");
  });

  it("rejects an impossible translated manual budget instead of quietly changing it to a level", () => {
    expect(() => translate("openai", "claude", "claude-sonnet-4-6", {
      messages, reasoning: { max_tokens: 4096 }, max_completion_tokens: 2000,
    }, "anthropic")).toThrow(expect.objectContaining({ code: "invalid_thinking_budget", param: "max_completion_tokens" }));
  });

  it("does not send an invalid automatic effort enum from native Claude Code", async () => {
    const wire = await send("claude", "claude-sonnet-4-6", "claude", { messages, max_tokens: 16, thinking: { type: "adaptive" },
      output_config: { effort: "auto" } }, { agent: "claude-cli/fixture" });
    expect(wire.output_config.effort).toBe("high");
    expect(wire.thinking).toEqual({ type: "adaptive" });
  });

  it("converts a configured Claude Code default to native fields without increasing the output cap", async () => {
    const wire = await send("claude", "claude-sonnet-5-5", "claude", { messages, max_tokens: 64 },
      { providerThinking: { mode: "high" }, agent: "claude-cli/fixture" });
    expect(wire.output_config.effort).toBe("high");
    expect(wire.max_tokens).toBe(64);
    expect(wire).not.toHaveProperty("reasoning_effort");
  });

  it.each([{ thinking: { type: "enabled", budget_tokens: 2048 }, output_config: { effort: "high" } },
    { reasoning_effort: "auto", thinking_budget: 2048 }, { reasoning: { effort: "low", max_tokens: 2048 } },
    { thinking: { budget_tokens: 2048 } }, { reasoning_effort: "high", generationConfig: { thinkingConfig: { thinkingBudget: 2048 } } }])(
    "keeps the explicit manual allowance on a budgeted destination: %j", controls => {
      const wire = translate("openai", "gemini", "gemini-2.5-flash", { messages, max_output_tokens: 4096, ...controls }, "gemini");
      expect(wire.generationConfig).toMatchObject({ maxOutputTokens: 4096, thinkingConfig: { thinkingBudget: 2048 } });
    });

  it.each([{ budget_tokens: 0 }, { thinking: { type: "enabled", budget_tokens: 0 } }, { enable_thinking: false }])(
    "does not re-enable a zero or disabled switch through a competing level %j", controls => {
      const wire = translate("openai", "gemini", "gemini-2.5-flash", { messages, max_tokens: 16, reasoning_effort: "high", ...controls }, "gemini");
      expect(wire.generationConfig).toMatchObject({ maxOutputTokens: 16, thinkingConfig: { thinkingBudget: 0, includeThoughts: false } });
    });

  it.each([
    [{ thinking: { type: "enabled", budget_tokens: 3.5 } }, "thinking.budget_tokens", "invalid_thinking_budget"],
    [{ reasoning: { max_tokens: -2 } }, "reasoning.max_tokens", "invalid_thinking_budget"],
    [{ reasoning: { max_tokens: 4096 }, thinking_budget: 2048 }, "reasoning.max_tokens", "unsupported_parameter"],
    [{ reasoning_effort: {} }, "reasoning_effort", "unsupported_parameter"],
    [{ max_completion_tokens: 0, max_tokens: 4000 }, "max_completion_tokens", "invalid_output_budget"],
  ])('rejects %j before dispatch', async (controls, param, code) => {
    await send(compatible, "unlisted", "openai", { messages, ...controls }, { apiType: "chat", error: { code, param } });
  });

  it("does not let a stale alias re-enable an overridden relay request", () => {
    const wire = translate("openai", "openai", "fixture(0)", { messages, generation_config: { thinking_config: { thinking_level: "HIGH" } },
      extra_body: { google: { thinking_config: { thinking_budget: 4096 } }, other: "untouched" } }, "bykitsune");
    expect(wire.reasoning).toEqual({ enabled: false });
    expect(wire.extra_body).toEqual({ other: "untouched" });
    expect(wire).not.toHaveProperty("generation_config");
    expect(wire).not.toHaveProperty("generationConfig");
  });

  const activeTurn = { messages: [messages[0], { role: "system", output_config: { effort: "medium" }, content: [] },
    { role: "system", output_config: { effort: " HIGH " } }, { role: "user", content: "Continue", output_config: { effort: "low" } }],
    output_config: { effort: "low" }, thinking: { type: "adaptive" }, max_tokens: 128 };

  it.each([
    [{ thinking: null, output_config: { effort: "high" } }, "high"],
    [{ thinking: { type: "enabled", budget_tokens: null }, output_config: { effort: "high" } }, "high"],
    [{ reasoning: { effort: "xhigh" } }, "xhigh"],
    [{ reasoning_effort: "xhigh" }, "xhigh"],
  ])("keeps a Messages caller's %j on the final Codex Responses wire", async (fields, effort) => {
    const wire = await send("codex", "gpt-6.1-sol", "claude", { messages, max_tokens: 4096, ...fields });
    expect(wire.reasoning.effort).toBe(effort);
    expect(wire).not.toHaveProperty("reasoning_effort");
    expect(wire).not.toHaveProperty("output_config");
  });

  it("does not let a mixed Google disable alias bypass a mandatory-thinking Claude model", async () => {
    await send("claude", "claude-sonnet-5-6", "claude", { messages, max_tokens: 32,
      extra_body: { google: { thinking_config: { enable_thinking: false } } } },
      { agent: "claude-cli/fixture", error: { code: "unsupported_parameter", param: "extra_body.google.thinking_config.enable_thinking" } });
  });

  it("treats a superseded per-turn baseline differently from an independent disabled switch", () => {
    const fields = { ...activeTurn, output_config: { effort: "none" } };
    expect(extractThinking(fields, "claude")).toEqual({ mode: "level", level: "high" });
    expect(extractThinking({ ...fields, thinking: { type: "disabled" } }, "claude")).toEqual({ mode: "none" });
  });

  it("uses the last system directive for preliminary selection and actual Antigravity dispatch", async () => {
    const before = structuredClone(activeTurn);
    expect(extractThinking(activeTurn, "claude")).toEqual({ mode: "level", level: "high" });
    expect(activeTurn).toEqual(before);
    const wire = await send("antigravity", "gemini-3.8-flash", "claude", activeTurn, { providerThinking: { mode: "low" } });
    expect(wire.model).toBe("gemini-3.8-flash-high");
    expect(wire.request.generationConfig).toMatchObject({ maxOutputTokens: 128, thinkingConfig: { thinkingLevel: "high" } });
  });

  it("does not interpret Chat system metadata as a Claude update, and lets a suffix win on a compatible pivot", () => {
    expect(translate("claude", "openai", "custom", activeTurn).reasoning_effort).toBe("high");
    expect(translate("openai", "openai", "custom", activeTurn).reasoning_effort).toBe("low");
    expect(translate("claude", "openai", "custom(medium)", activeTurn).reasoning_effort).toBe("medium");
  });

  it("defers an invalid active directive to source-parameter admission instead of throwing from account lookup", async () => {
    const input = { messages: [...messages, { role: "system", output_config: { effort: "unpublished" } }] };
    expect(extractThinking(input, "claude")).toBeNull();
    await send("antigravity", "gemini-3.8-flash", "claude", input,
      { error: { code: "unsupported_parameter", param: "messages.1.output_config.effort" } });
  });
});

describe("Google ProtoJSON controls and aliases", () => {
  it.each([[1, "low"], [2, "medium"], ["3", "high"], [4, "minimal"], [5, "xhigh"], [6, "max"], [7, "xhigh"], [100, "xhigh"]])(
    "maps wire code %s to %s across the Chat pivot", (level, expected) => {
      const wire = translate("gemini", "openai", "custom", { contents, generation_config: { max_output_tokens: 51,
        thinking_config: { thinking_level: level, include_thoughts: false } } });
      expect(wire).toMatchObject({ max_tokens: 51, reasoning_effort: expected });
      expect(wire).not.toHaveProperty("generation_config");
    });

  it("keeps native Cloud Code flags through tier selection while removing a wrapped compatibility alias", async () => {
    const wire = await send("antigravity", "gemini-3.8-flash", "antigravity", { userAgent: "antigravity", request: { contents,
      reasoning_effort: "low", generation_config: { max_output_tokens: 37, thinking_config: { thinking_level: 1,
        include_raw_thoughts: false, enable_thinking: true, include_thoughts: false } } } });
    expect(wire.model).toBe("gemini-3.8-flash-low");
    expect(wire.request.generationConfig).toEqual({ maxOutputTokens: 37, thinkingConfig: {
      thinkingLevel: "low", enableThinking: true, includeThoughts: false, includeRawThoughts: false,
    } });
    expect(wire.request).not.toHaveProperty("reasoning_effort");
    expect(wire.request).not.toHaveProperty("generation_config");
  });

  it("retains explicit disable in a snake-case thinking configuration ahead of provider defaults", async () => {
    const wire = await send("antigravity", "claude-sonnet-4-6", "antigravity", { userAgent: "antigravity", request: { contents,
      generation_config: { max_output_tokens: 16, thinking_config: { enable_thinking: false, include_thoughts: false } } } },
      { providerThinking: { mode: "on" } });
    expect(wire.request.generationConfig).toEqual({ maxOutputTokens: 16,
      thinkingConfig: { thinkingBudget: 0, includeThoughts: false, enableThinking: false } });
  });

  it("uses a canonical native override, but a lower-priority extra_body override only as fallback", () => {
    const send = extra => translate("openai", "gemini", "gemini-3.8-flash", { messages, reasoning_effort: "low", ...extra }, "gemini");
    expect(send({ generationConfig: { thinkingConfig: { thinkingLevel: "HIGH" } } }).generationConfig.thinkingConfig.thinkingLevel).toBe("high");
    expect(send({ extra_body: { google: { thinking_config: { thinking_level: "HIGH" } } } }).generationConfig.thinkingConfig.thinkingLevel).toBe("low");
  });

  it("rejects conflicting generation cap containers rather than authorizing the larger one", () => {
    expect(() => translate("gemini", "gemini", "gemini-2.5-flash", { contents, generationConfig: { maxOutputTokens: 4096 },
      generation_config: { max_output_tokens: 12 } }, "gemini")).toThrow(expect.objectContaining({ code: "invalid_output_budget", param: "generation_config.max_output_tokens" }));
  });

  it("selects the lower equally close level on a sparse menu, never the off sentinel", () => {
    const levels = { reasoning: true, thinkingFormat: "gemini-level", thinkingEfforts: ["none", "high", "low"] };
    for (const budget of [512, 8192]) {
      const wire = applyThinking("gemini", "custom", { thinking_budget: budget }, "gemini", undefined, levels);
      expect(wire.generationConfig.thinkingConfig.thinkingLevel).toBe("low");
    }
  });
});

describe("current Responses reasoning updates", () => {
  const update = effort => ({ type: "configuration_update", reasoning: { effort } });
  const input = [update("medium"), { type: "message", role: "user", content: [{ type: "input_text", text: "Reply" }] }, update("low"),
    { type: "function_call", name: "lookup", call_id: "call_1", arguments: "{}" },
    { type: "function_call_output", call_id: "call_1", output: JSON.stringify(update("high")) }];
  const request = { input, reasoning: { effort: "high", summary: null }, max_output_tokens: 5000 };

  it("applies only the last typed update on a pivot without touching a tool result or stable prefix", () => {
    const original = structuredClone(request);
    const wire = translate("openai-responses", "openai", "example-model", request);
    expect(wire.reasoning_effort).toBe("low");
    expect(wire.messages.at(-1)).toMatchObject({ role: "tool", content: input.at(-1).output });
    expect(wire.messages.some(item => item.type === "configuration_update")).toBe(false);
    expect(wire.max_tokens).toBe(5000);
    expect(request).toEqual(original);
  });

  it("uses the active choice, not an old disabled baseline, for preliminary and final tiering", async () => {
    const fields = { input: [update("medium"), update("low"), { role: "user", content: "Continue" }],
      reasoning: { effort: "none", summary: null }, max_output_tokens: 61 };
    expect(extractThinking(fields, "openai-responses")).toEqual({ mode: "level", level: "low" });
    const wire = await send("antigravity", "gemini-3.8-flash", "openai-responses", fields, { providerThinking: { mode: "high" } });
    expect(wire.model).toBe("gemini-3.8-flash-low");
    expect(wire.request.generationConfig).toMatchObject({ maxOutputTokens: 61, thinkingConfig: { thinkingLevel: "low", includeThoughts: false } });
  });

  it("keeps the caller's native baseline and ordered updates while reporting the active request choice", async () => {
    const wire = await send("codex", "gpt-6.2-sol", "openai-responses", request, { agent: "codex-cli/fixture" });
    expect(wire.reasoning).toEqual(request.reasoning);
    expect(wire.input).toEqual(input);
    expect(extractThinking(wire)).toEqual({ mode: "level", level: "low" });
  });

  it("validates all native wire updates, even one superseded by a later valid choice", async () => {
    await send("codex", "gpt-6.1-sol", "openai-responses", { input: [update("none"), update("high"), { role: "user", content: "Reply" }] },
      { error: { code: "unsupported_parameter", param: "input.0.reasoning.effort" } });
  });

  it("reports the original update field for a level unsupported by the translated destination", async () => {
    await send("antigravity", "gemini-4-argon", "openai-responses", { input: [update("low"), update("max"), { role: "user", content: "Reply" }] },
      { error: { code: "unsupported_parameter", param: "input.1.reasoning.effort" } });
  });

  it("rejects an unrepresentable native update instead of bypassing a model's declared negative", async () => {
    getDeclaredModelCaps.mockResolvedValue({ reasoning: false });
    await send(compatible, "unlisted", "openai-responses", { input: [update("low"), { role: "user", content: "Continue" }] },
      { apiType: "responses", error: { code: "unsupported_parameter", param: "input.0.reasoning.effort" } });
  });
});

describe("native Astra CLI orchestration is not an effort alias", () => {
  const model = "gpt-6.3-astra";
  const reasoning = { effort: "disabled", context: "all_turns", summary: "detailed" };
  it.each([undefined, "codex-cli/fixture"])('keeps the exact native Codex pair on the serialized wire (%s)', async agent => {
    const wire = await send("codex", model, "openai-responses", { input: "Reply", reasoning, service_tier: "default" }, { agent });
    expect(wire.reasoning).toEqual(reasoning);
    expect(wire).not.toHaveProperty("reasoning_effort");
    expect(wire).not.toHaveProperty("service_tier");
  });
  it.each([
    ["openai", model, { reasoning }], ["codex", "gpt-6.2-astra", { reasoning }], ["codex", `${model}(high)`, { reasoning }],
    ["codex", model, { reasoning: { effort: "disabled" } }], ["codex", model, { reasoning: { ...reasoning, context: "last_turn" } }],
    ["codex", model, { reasoning: { ...reasoning, effort: "persistent" } }], ["codex", model, { reasoning: { ...reasoning, effort: "ultra" } }],
    ["codex", model, { reasoning, reasoning_effort: "high" }],
    ["codex", model, { reasoning: { ...reasoning, mode: "pro" } }],
  ])('rejects a near miss on %s/%s: %j', async (provider, id, controls) => {
    await send(provider, id, "openai-responses", { input: "Reply", ...controls }, { error: { code: "unsupported_parameter" } });
  });
});
