import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { applyThinking } from "../../open-sse/translator/concerns/thinkingUnified.js";
import { effortToBudget } from "../../open-sse/translator/concerns/thinking.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";

// Keep Core, admission, translation and final executor JSON serialization real.
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {},
  enqueueRequestUsage: async entry => ({ accepted: true, eventId: entry.eventId }),
}));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest() {}, logRawRequest() {}, logTargetRequest() {},
  logProviderResponse() {}, logConvertedResponse() {}, logError() {},
}) }));

const messages = [{ role: "user", content: "Reply briefly." }];
const contents = [{ role: "user", parts: [{ text: "Reply briefly." }] }];
const reply = { candidates: [{ content: { role: "model", parts: [{ text: "OK" }] }, finishReason: "STOP" }],
  usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } };

beforeEach(() => {
  vi.clearAllMocks();
  proxyAwareFetch.mockImplementation(async url => {
    if (String(url).includes("anthropic.com")) return Response.json({
      id: "msg_test", type: "message", role: "assistant", model: "claude-opus-5-5", content: [{ type: "text", text: "OK" }],
      stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
    });
    if (String(url).includes("groq.com")) return Response.json({
      id: "chatcmpl_test", object: "chat.completion", model: "openai/gpt-oss-20b",
      choices: [{ index: 0, message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });
    return Response.json({ response: reply });
  });
});

async function dispatch(model, fields, { provider = "antigravity", source = provider, providerThinking, error } = {}) {
  const input = { model, stream: false, ...fields };
  const before = structuredClone(input);
  const log = { debug: vi.fn(), info() {}, warn() {}, error() {} };
  const userAgent = source === "claude" ? "claude-cli" : source;
  const result = await handleChatCore({
    body: input, modelInfo: { provider, model }, sourceFormatOverride: source, providerThinking,
    credentials: { accessToken: "offline", projectId: "offline-project", apiKey: "offline" }, log,
    connectionId: "offline-google-alias", clientRawRequest: { headers: { "user-agent": `${userAgent}/fixture` }, body: input, endpoint: "/fixture" },
  });
  expect(input).toEqual(before);
  if (error) {
    expect(proxyAwareFetch).not.toHaveBeenCalled();
    expect(result.status).toBe(400);
    expect(await result.response.json()).toMatchObject({ error: { type: "invalid_request_error", ...error } });
    return;
  }
  expect(result.success).toBe(true);
  if (source === provider) expect(log.debug.mock.calls.some(([kind]) => kind === "PASSTHROUGH")).toBe(true);
  await result.response.text();
  expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
  return JSON.parse(proxyAwareFetch.mock.calls[0][1].body);
}

const native = fields => ({ userAgent: "antigravity", request: { contents, ...fields } });

describe("Google thinking aliases at native dispatch", () => {
  it("selects the caller's tier before the dashboard default and merges a null outer spelling without dropping siblings", async () => {
    const wire = await dispatch("gemini-3.8-flash", native({
      generationConfig: null, generation_config: { seed: 0, max_output_tokens: 2500,
        thinking_config: { thinking_level: " THINKING_LEVEL_LOW ", include_thoughts: false } },
    }), { providerThinking: { mode: "high" } });
    expect(wire.model).toBe("gemini-3.8-flash-low");
    expect(wire.request.generationConfig).toEqual({ seed: 0, maxOutputTokens: 2500,
      thinkingConfig: { thinkingLevel: "low", includeThoughts: false } });
    expect(wire.request).not.toHaveProperty("generation_config");
  });

  it("does not import a stale level from a lower priority container into a canonical numeric budget", async () => {
    const wire = await dispatch("claude-sonnet-4-6", native({
      generationConfig: { seed: 3, thinkingConfig: { thinkingBudget: 2048, includeThoughts: false } },
      generation_config: { max_output_tokens: 4096, thinking_config: { thinkingLevel: "high", include_thoughts: true } },
    }));
    expect(wire.request.generationConfig).toEqual({ seed: 3, maxOutputTokens: 4096,
      thinkingConfig: { thinkingBudget: 2048, includeThoughts: false } });
    expect(wire.request).not.toHaveProperty("generation_config");
  });

  it.each([null, " ", {}, "THINKING_LEVEL_UNSPECIFIED", 0])("does not let an unset native enum %j hide compatibility effort or visibility", async level => {
    const wire = await dispatch("gemini-4-argon", { reasoning_effort: "low", ...native({
      generationConfig: { max_output_tokens: 3072, thinking_config: { thinking_level: level, include_thoughts: false } },
    }) });
    expect(wire.request.generationConfig).toEqual({ maxOutputTokens: 3072, thinkingConfig: { thinkingLevel: "low", includeThoughts: false } });
    expect(wire).not.toHaveProperty("reasoning_effort");
  });

  it("retains a numeric budget under an unspecified enum on the CLI wire", async () => {
    const wire = await dispatch("gemini-2.5-flash", { request: { contents, generation_config: {
      maxOutputTokens: null, max_output_tokens: 4096, thinkingConfig: { thinkingLevel: "unspecified", thinking_budget: 1024, include_thoughts: false },
    } } }, { provider: "gemini-cli" });
    expect(wire.request.generationConfig).toEqual({ maxOutputTokens: 4096, thinkingConfig: { thinkingBudget: 1024, includeThoughts: false } });
    expect(wire.request).not.toHaveProperty("generation_config");
  });

  it("removes an empty native alias without opting the client into thinking", async () => {
    const wire = await dispatch("gemini-4-argon", native({ generation_config: { max_output_tokens: 64, thinking_config: { thinking_level: null } } }));
    expect(wire.request.generationConfig).toEqual({ maxOutputTokens: 64 });
  });

  it("preserves a Google-specific level for an unlisted Gemini model on the OpenAI bridge", async () => {
    const wire = await dispatch("gemini-3-custom", { messages, max_tokens: 2030,
      extra_body: { google: { thinking_config: { thinking_level: " HIGH ", include_thoughts: false } } },
    }, { source: "openai" });
    expect(wire.request.generationConfig).toMatchObject({ maxOutputTokens: 2030, thinkingConfig: { thinkingLevel: "high", includeThoughts: false } });
    expect(wire.request.generationConfig.thinkingConfig).not.toHaveProperty("thinkingBudget");
    expect(wire).not.toHaveProperty("extra_body");
  });
});

describe("Manual Cloud Code budget and off/auto controls", () => {
  it.each(["( auto )", ""])('fits a generated Claude auto budget into the sole token available for output: "%s"', async suffix => {
    const wire = await dispatch(`claude-sonnet-4-6${suffix}`, native({ generation_config: {
      max_output_tokens: 1025, thinking_config: { ...(suffix ? {} : { thinking_budget: -1 }), include_thoughts: false },
    } }));
    expect(wire.model).toBe("claude-sonnet-4-6");
    expect(wire.request.generationConfig).toEqual({ maxOutputTokens: 1025, thinkingConfig: { thinkingBudget: 1024, includeThoughts: false } });
  });

  it.each([["( 8192 )", 8192], ["( 0 )", 0], ["( disabled )", 0]])("keeps the explicit numeric choice %s separate from visibility", async (suffix, budget) => {
    const wire = await dispatch(`claude-sonnet-4-6${suffix}`, native({ generation_config: {
      max_output_tokens: 9000, thinking_config: { include_thoughts: false },
    } }));
    expect(wire.model).toBe("claude-sonnet-4-6");
    expect(wire.request.generationConfig).toEqual({ maxOutputTokens: 9000, thinkingConfig: { thinkingBudget: budget, includeThoughts: false } });
  });

  it("maps native none to a real zero, not a minimum, negative budget or orphan visibility flag", async () => {
    const wire = await dispatch("claude-sonnet-4-6", native({ generation_config: {
      max_output_tokens: 16, thinking_config: { thinking_level: "none", include_thoughts: false },
    } }));
    expect(wire.request.generationConfig).toEqual({ maxOutputTokens: 16, thinkingConfig: { thinkingBudget: 0, includeThoughts: false } });
  });

  it("fits a Google override cap through the Chat pivot even when only the model suffix chooses thinking", async () => {
    const wire = await dispatch("claude-sonnet-4-6( 2048 )", { messages, generation_config: { max_output_tokens: 2050 } }, { source: "openai" });
    expect(wire.request.generationConfig).toMatchObject({ maxOutputTokens: 2050, thinkingConfig: { thinkingBudget: 2048 } });
  });

  it("fits an injected provider budget without discarding a hybrid Chat client's Google output cap", async () => {
    const wire = await dispatch("claude-sonnet-4-6", { messages, generation_config: { max_output_tokens: 1500 } },
      { source: "openai", providerThinking: { mode: "on" } });
    expect(wire.request.generationConfig).toMatchObject({ maxOutputTokens: 1500, thinkingConfig: { thinkingBudget: 1499 } });
  });

  it("does not silently shrink a numeric budget to the model range", async () => {
    await dispatch("gemini-2.5-flash", native({ generation_config: { max_output_tokens: 32768, thinking_config: { thinking_budget: 30000 } } }), {
      error: { code: "invalid_thinking_budget", param: "request.generation_config.thinking_config.thinking_budget" },
    });
  });

  it("rejects a malformed alias cap before a default can take its place", async () => {
    await dispatch("claude-sonnet-4-6", native({ generation_config: { max_output_tokens: 0, thinking_config: { thinking_budget: 0 } } }), {
      error: { code: "invalid_output_budget", param: "request.generation_config.max_output_tokens" },
    });
  });

  it("does not silently fit a caller's explicit budget to the cap; reports the original alias path", async () => {
    await dispatch("claude-sonnet-4-6", native({ generation_config: { max_output_tokens: 1024, thinking_config: { thinking_budget: 1024 } } }), {
      error: { code: "invalid_thinking_budget", param: "request.generation_config.max_output_tokens" },
    });
  });
});

describe("Reject ambiguous or unsupported controls before HTTP", () => {
  it.each([
    [{ thinkingLevel: "low", thinking_budget: 2048 }, "thinking_budget", "unsupported_parameter"],
    [{ thinkingLevel: "low", thinking_level: "high" }, "thinking_level", "unsupported_parameter"],
    [{ thinking_budget: "2048" }, "thinking_budget", "invalid_thinking_budget"],
    [{ thinking_budget: -2 }, "thinking_budget", "invalid_thinking_budget"],
    [{ thinking_level: "unpublished" }, "thinking_level", "unsupported_parameter"],
    [{ include_thoughts: "false" }, "include_thoughts", "unsupported_parameter"],
  ])("rejects %j with its original source parameter", async (thinking_config, field, code) => {
    await dispatch("gemini-4-argon", native({ generation_config: { thinking_config } }), {
      error: { code, param: `request.generation_config.thinking_config.${field}` },
    });
  });

  it.each([
    ["gemini-3.8-flash-high", { reasoning: { enabled: false } }, "reasoning.enabled"],
    ["gemini-3.8-flash", { thinking: false }, "thinking"],
    ["gemini-4-argon(auto)", {}, "model"],
    ["gemini-4-argon( 8192 )", {}, "model"],
    ["gemini-4-argon", { reasoning_effort: "low", generationConfig: { thinkingConfig: { thinkingLevel: "HIGH" } } }, "reasoning_effort"],
    ["gemini-4-argon", { generation_config: { thinking_config: { thinking_budget: 0 } } }, "generation_config.thinking_config.thinking_budget"],
    ["claude-sonnet-4-6", { reasoning_effort: "auto", generationConfig: { thinkingConfig: { thinkingBudget: 2048 } } }, "generationConfig.thinkingConfig.thinkingBudget"],
    ["claude-sonnet-5-5-low", { reasoning: { max_tokens: 1024 } }, "reasoning.max_tokens"],
  ])("does not let a fixed or level-only tier override %s %j", async (model, controls, param) => {
    await dispatch(model, { messages, ...controls }, { source: "openai", error: { code: "unsupported_parameter", param } });
  });
});

describe("Provider-native visibility, effort and disable policy", () => {
  it("retains explicit auto display on a mandatory Claude thinking route", async () => {
    const wire = await dispatch("claude-opus-5-5", { messages, max_tokens: 4096,
      thinking: { type: "auto", display: "summarized" }, output_config: { effort: "low" },
    }, { provider: "claude" });
    expect(wire.thinking).toEqual({ type: "adaptive", display: "summarized" });
    expect(wire.output_config.effort).toBe("low");
  });

  it.each([["minimal", "low"], ["xhigh", "high"]])("maps %s to a supported Claude effort even with a separate off switch", (effort, expected) => {
    const out = translateRequest("claude", "claude", "claude-sonnet-4-6", {
      messages, max_tokens: 16, thinking: { type: "disabled" }, output_config: { effort },
    }, false, null, "anthropic");
    expect(out.thinking).toEqual({ type: "disabled" });
    expect(out.output_config.effort).toBe(expected);
    expect(out.max_tokens).toBe(16);
  });

  it("keeps the Groq off effort even beside a separate compatibility effort", async () => {
    const wire = await dispatch("openai/gpt-oss-20b", { messages, max_tokens: 4096, reasoning_effort: "high", thinking: "off" }, { provider: "groq", source: "openai" });
    expect(wire.reasoning_effort).toBe("low");
    expect(wire).not.toHaveProperty("thinking");
  });

  it("rejects an unknown Groq effort instead of forwarding an invalid enum", async () => {
    await dispatch("openai/gpt-oss-20b", { messages, reasoning_effort: "unpublished" }, { provider: "groq", source: "openai",
      error: { code: "unsupported_parameter", param: "reasoning_effort" } });
  });

  it("does not turn a mandatory Gemini minimum into an implicit request for thought text", () => {
    const out = translateRequest("openai", "gemini", "gemini-4-hydrogen", { messages, reasoning_effort: "none", max_tokens: 16 }, false, null, "gemini");
    expect(out.generationConfig).toMatchObject({ maxOutputTokens: 16, thinkingConfig: { thinkingLevel: "low", includeThoughts: false } });
  });

  it("keeps zero for a level-based wire only if the effective capabilities allow disabling", () => {
    const out = applyThinking("gemini", "custom", { generationConfig: { maxOutputTokens: 32, thinkingConfig: { thinkingLevel: "none", includeThoughts: true } } },
      "gemini", undefined, { reasoning: true, thinkingFormat: "gemini-level", thinkingEfforts: ["low", "high"], thinkingCanDisable: true });
    expect(out.generationConfig).toEqual({ maxOutputTokens: 32, thinkingConfig: { thinkingBudget: 0, includeThoughts: true } });
  });

  it("does not combine a stale snake-case level and a dynamic budget after a suffix override", () => {
    const out = translateRequest("gemini", "gemini", "gemini-2.5-flash( auto )", {
      contents, generation_config: { max_output_tokens: 2000, thinking_config: { thinking_level: "high", include_thoughts: false } },
    }, false, null, "gemini");
    expect(out.generationConfig).toEqual({ maxOutputTokens: 2000, thinkingConfig: { thinkingBudget: -1, includeThoughts: false } });
    expect(out).not.toHaveProperty("generation_config");
  });

  it("honors a standalone Claude effort and disabled switch on the budgeted Gemini wire", () => {
    const send = controls => translateRequest("claude", "gemini", "gemini-2.5-flash", { messages, max_tokens: 2048, ...controls }, false, null, "gemini");
    expect(send({ output_config: { effort: "low" } }).generationConfig.thinkingConfig.thinkingBudget).toBe(1024);
    expect(send({ thinking: { type: "disabled" }, output_config: { effort: "high" } }).generationConfig.thinkingConfig)
      .toEqual({ thinkingBudget: 0, includeThoughts: false });
  });

  it("does not turn an unbounded maximum into a zero budget or accept inherited effort names", () => {
    expect(effortToBudget(" HIGH ")).toBe(24576);
    expect(effortToBudget("constructor")).toBeUndefined();
    const wire = applyThinking("gemini", "custom", { reasoning_effort: "high" }, "gemini", undefined,
      { reasoning: true, thinkingFormat: "gemini-budget", thinkingRange: { min: 1024, max: 0 } });
    expect(wire.generationConfig.thinkingConfig.thinkingBudget).toBe(24576);
  });

  it.each(["openai", "openai-responses"])("uses the effective reseller's declared minimum for a generic Gemini effort on %s", target => {
    const send = controls => applyThinking(target, "gemini-4-hydrogen", controls, "fixture", undefined,
      { reasoning: true, thinkingFormat: "gemini-level", thinkingCanDisable: false, thinkingEfforts: ["low", "medium", "high", "xhigh"] });
    const mapped = send({ reasoning_effort: "minimal" });
    expect(target === "openai" ? mapped.reasoning_effort : mapped.reasoning.effort).toBe("low");
    for (const controls of [{}, { thinking: false }]) {
      const sent = send(controls);
      expect(sent.reasoning_effort).toBeUndefined();
      expect(sent.reasoning?.effort).toBeUndefined();
    }
  });

  it("preserves the explicit Chat request for summarized display on mandatory Claude thinking", () => {
    const wire = translateRequest("openai", "claude", "claude-opus-5-5", { messages, max_tokens: 4096, reasoning_effort: "high" }, false, null, "claude");
    expect(wire.thinking).toEqual({ type: "adaptive", display: "summarized" });
    expect(wire.output_config.effort).toBe("high");
  });

  it("consumes Google aliases before a strict OpenAI-shaped endpoint sees the request", () => {
    const wire = translateRequest("openai", "openai", "openai/gpt-oss-20b", {
      messages, max_tokens: 4096, generation_config: { thinking_config: { thinking_level: "minimal" } },
    }, false, null, "groq");
    expect(wire.reasoning_effort).toBe("low");
    expect(wire).not.toHaveProperty("generation_config");
    expect(wire).not.toHaveProperty("generationConfig");
  });

  it.each([
    ["kimi", "k3.1-pro", "openai"],
    ["codex", "gpt-6.1-sol", "openai-responses"],
  ])("does not let a zero-budget alias bypass the disabled-thinking restriction on %s", (provider, model, target) => {
    expect(() => translateRequest("openai", target, model, {
      messages, generation_config: { thinking_config: { thinking_budget: 0 } },
    }, false, null, provider)).toThrow(expect.objectContaining({
      code: "unsupported_parameter", param: "generation_config.thinking_config.thinking_budget",
    }));
  });

  it("carries a bare K3 upstream ID's supported effort and preserves the processing tier", () => {
    const out = translateRequest("openai", "openai", "k3( HIGH )", { messages, service_tier: "auto", max_tokens: 4096 }, false, null, "kimi");
    expect(out).toMatchObject({ reasoning_effort: "high", service_tier: "auto", max_tokens: 4096 });
  });
});
