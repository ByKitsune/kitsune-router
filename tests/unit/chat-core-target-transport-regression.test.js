import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
vi.mock("../../open-sse/executors/index.js", async () => {
  const { DefaultExecutor } = await import("../../open-sse/executors/default.js");
  return { getExecutor: (provider) => new DefaultExecutor(provider) };
});
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(), appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}), saveRequestUsage: vi.fn(async () => {}),
  enqueueRequestUsage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
}));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({
  getDeclaredModelCaps: vi.fn(async () => undefined),
}));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({
  createRequestLogger: async () => ({
    logClientRawRequest: vi.fn(), logRawRequest: vi.fn(), logTargetRequest: vi.fn(),
    logProviderResponse: vi.fn(), logConvertedResponse: vi.fn(), logError: vi.fn(),
  }),
}));

import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import * as modelConfig from "../../open-sse/config/providerModels.js";

const responsesReply = {
  id: "resp_fixture", object: "response", status: "completed", model: "fixture",
  output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] }],
  usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
};
const chatReply = {
  id: "chatcmpl-fixture", object: "chat.completion", model: "fixture",
  choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
};

async function dispatch(sourceFormat, { provider = "openai", model = "gpt-6.1-sol", credentials = { apiKey: "offline-fixture" }, extra = {} } = {}) {
  const body = sourceFormat === "openai-responses"
    ? { input: [{ role: "user", content: [{ type: "input_text", text: "hello transport" }] }], store: false }
    : sourceFormat === "claude"
      ? { max_tokens: 32, system: "Be brief.", messages: [{ role: "user", content: [{ type: "text", text: "hello transport" }] }] }
      : { messages: [{ role: "user", content: "hello transport" }] };
  const log = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() };
  const result = await handleChatCore({
    body: { ...body, model, stream: false, ...extra }, modelInfo: { provider, model },
    credentials, sourceFormatOverride: sourceFormat, connectionId: "target-transport-fixture",
    log,
  });
  const [url, init] = proxyAwareFetch.mock.calls.at(-1);
  return { result, url, init, sent: JSON.parse(init.body), credentials, log };
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  proxyAwareFetch.mockImplementation(async () => Response.json(responsesReply));
});

describe("chatCore target-format transport dispatch", () => {
  it("preserves native image and H.264 video content on NVIDIA Super VL Chat requests", async () => {
    proxyAwareFetch.mockImplementation(async () => Response.json(chatReply));
    const content = [
      { type: "text", text: "Compare the still image with the clip." },
      { type: "image_url", image_url: { url: "https://example.org/frame.png" } },
      { type: "video_url", video_url: { url: "https://example.org/clip.mp4" } },
    ];
    const { url, sent, result } = await dispatch("openai", {
      provider: "nvidia", model: "nvidia/nemotron-3.5-super-vl-120b-a12b",
      extra: { messages: [{ role: "user", content }] },
    });
    expect(result.success).toBe(true);
    expect(url).toBe("https://integrate.api.nvidia.com/v1/chat/completions");
    expect(sent.messages[0].content).toEqual(content);
  });

  it.each(["openai", "claude"])("translates %s input for a Responses-only model and dispatches to /responses", async (sourceFormat) => {
    const { url, sent, result } = await dispatch(sourceFormat);
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(sent.model).toBe("gpt-6.1-sol");
    expect(Array.isArray(sent.input)).toBe(true);
    expect(JSON.stringify(sent.input)).toContain("hello transport");
    expect(sent).not.toHaveProperty("messages");
    expect(result.success).toBe(true);
  });

  it("keeps concurrent transport overrides local to each attempt even when the selected credential is frozen", async () => {
    const credentials = Object.freeze({ apiKey: "offline-fixture" });
    const ready = Promise.withResolvers();
    const release = Promise.withResolvers();
    proxyAwareFetch.mockImplementation(async url => Response.json(url.endsWith("/responses") ? responsesReply : chatReply));
    const call = (model, client, checkAdmission) => handleChatCore({
      modelInfo: { provider: "openai", model }, credentials, sourceFormatOverride: "openai",
      body: { model, stream: false, messages: [{ role: "user", content: client }] },
      clientRawRequest: { headers: { "x-session-id": client } }, checkAdmission,
    });
    const a = call("gpt-6.1-sol", "first", async () => { ready.resolve(); await release.promise; return true; });
    await Promise.race([ready.promise, a]);
    const b = await call("gpt-5.5", "second");
    release.resolve();
    expect((await a).success).toBe(true);
    expect(b.success).toBe(true);
    expect(proxyAwareFetch.mock.calls.map(([url]) => url)).toEqual([
      "https://api.openai.com/v1/chat/completions", "https://api.openai.com/v1/responses",
    ]);
    const payloads = proxyAwareFetch.mock.calls.map(([, init]) => JSON.parse(init.body));
    expect(payloads[0].messages).toEqual([{ role: "user", content: "second" }]);
    expect(JSON.stringify(payloads[1].input)).toContain("first");
  });

  it("clears a prior Responses transport when reused credentials switch to a default Chat model", async () => {
    const credentials = { apiKey: "offline-fixture" };
    const first = await dispatch("openai-responses", { credentials });
    expect(first.url).toBe("https://api.openai.com/v1/responses");
    proxyAwareFetch.mockImplementation(async () => Response.json(chatReply));
    const second = await dispatch("claude", { model: "gpt-5.5", credentials });
    expect(second.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(second.credentials).not.toHaveProperty("runtimeTransport");
    expect(second.sent.messages).toEqual(expect.arrayContaining([{ role: "user", content: "hello transport" }]));
    expect(second.sent).not.toHaveProperty("input");
    expect(second.result.success).toBe(true);
  });

  it("prefers a supported native Chat endpoint over a declared Responses fallback", async () => {
    // Exercise conflicting metadata without changing the shared registry.
    vi.spyOn(modelConfig, "getModelTargetFormat").mockReturnValue("openai-responses");
    vi.spyOn(modelConfig, "getModelSupportedFormats").mockReturnValue(["openai", "openai-responses"]);
    proxyAwareFetch.mockImplementation(async () => Response.json(chatReply));
    const messages = [
      { role: "assistant", content: null, tool_calls: [{ id: "call_native", type: "function", function: { name: "lookup", arguments: '{"q":"exact"}' } }] },
      { role: "tool", tool_call_id: "call_native", content: "native tool result" },
      { role: "user", content: "hello transport" },
    ];
    const { url, sent, result } = await dispatch("openai", { extra: { messages } });
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(sent.messages).toEqual(messages);
    expect(sent).not.toHaveProperty("input");
    expect(result.success).toBe(true);
  });

  it("leaves default URL resolution intact when the target has no matching provider transport", async () => {
    const credentials = { apiKey: "offline-fixture" };
    await dispatch("openai-responses", { credentials });
    vi.spyOn(modelConfig, "getModelTargetFormat").mockReturnValue("claude");
    vi.spyOn(modelConfig, "getModelSupportedFormats").mockReturnValue(["claude"]);
    proxyAwareFetch.mockImplementation(async () => Response.json({
      id: "msg_fixture", type: "message", role: "assistant", model: "fixture",
      content: [{ type: "text", text: "ok" }], stop_reason: "end_turn",
      usage: { input_tokens: 1, output_tokens: 1 },
    }));
    const { url, sent } = await dispatch("openai", { model: "gpt-5.5", credentials });
    expect(url).toBe("https://api.openai.com/v1/chat/completions");
    expect(credentials).not.toHaveProperty("runtimeTransport");
    expect(JSON.stringify(sent.messages)).toContain("hello transport");
    expect(sent).not.toHaveProperty("input");
  });

  it("replaces a reused native Chat transport when the next model requires Responses", async () => {
    const credentials = { apiKey: "offline-fixture" };
    proxyAwareFetch.mockImplementationOnce(async () => Response.json(chatReply));
    const first = await dispatch("openai", { model: "gpt-5.5", credentials });
    expect(first.url).toBe("https://api.openai.com/v1/chat/completions");
    const second = await dispatch("openai", { credentials });
    expect(second.url).toBe("https://api.openai.com/v1/responses");
    expect(second.sent).not.toHaveProperty("messages");
    expect(JSON.stringify(second.sent.input)).toContain("hello transport");
    expect(second.result.success).toBe(true);
  });

  it("keeps native Responses input and continuity fields on /responses", async () => {
    const { url, sent, result } = await dispatch("openai-responses", {
      extra: { previous_response_id: "resp_previous", include: ["reasoning.encrypted_content"] },
    });
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(sent).toMatchObject({ store: false, previous_response_id: "resp_previous", include: ["reasoning.encrypted_content"] });
    expect(sent.input).toEqual([{ role: "user", content: [{ type: "input_text", text: "hello transport" }] }]);
    expect(result.success).toBe(true);
  });
});

describe("chatCore proxy diagnostics", () => {
  it.each([
    ["relay", { vercelRelayUrl: "https://relay.example/#private-fixture" }, "relay configured"],
    ["forward", { connectionProxyEnabled: true, connectionProxyUrl: "http://user:secret@proxy.example:8123" }, "forward proxy configured"],
    ["malformed", { connectionProxyEnabled: true, connectionProxyUrl: "operator supplied secret" }, "forward proxy configured"],
  ])("reports the %s route without logging account or proxy configuration", async (_kind, policy, summary) => {
    const { log } = await dispatch("openai", { credentials: {
      apiKey: "offline-fixture", connectionName: "operator@example.test", connectionId: "private-account",
      providerSpecificData: { ...policy, connectionProxyPoolId: "private-pool", connectionNoProxy: "internal.example" },
    } });
    const prefix = "OPENAI | gpt-6.1-sol | ";
    expect(log.info.mock.calls.filter(([tag]) => tag === "PROXY")).toEqual([["PROXY", prefix + summary]]);
    const exclusions = policy.connectionProxyEnabled ? [["PROXY", prefix + "proxy exclusions configured"]] : [];
    expect(log.debug.mock.calls.filter(([tag]) => tag === "PROXY")).toEqual(exclusions);
  });
});
