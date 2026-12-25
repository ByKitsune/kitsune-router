import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Public Go guidance: identify the client; use session IDs only with a trusted
// scope. No live inference or free-tier entitlement is asserted here.
// https://opencode.ai/v2/docs/console/go/#where-can-i-use-it
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: vi.fn(async () => undefined) }));
vi.mock("../../open-sse/utils/requestLogger.js", () => ({ createRequestLogger: async () => ({
  logClientRawRequest: vi.fn(), logRawRequest: vi.fn(), logTargetRequest: vi.fn(), logOpenAIRequest: vi.fn(),
  logProviderResponse: vi.fn(), logConvertedResponse: vi.fn(), logError: vi.fn(),
}) }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(), appendRequestLog: vi.fn(async () => {}), saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}), enqueueRequestUsage: vi.fn(async entry => ({ accepted: true, eventId: entry.eventId })),
}));

import { BRAND } from "../../branding/identity.mjs";
import appPackage from "../../package.json" with { type: "json" };
import goRegistry from "../../open-sse/providers/registry/opencode-go.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { handleChatCore } from "../../open-sse/handlers/chatCore.js";
import { resolveTransport } from "../../open-sse/services/provider.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";

const responseFor = url => {
  if (url.endsWith("/messages")) return Response.json({
    id: "msg_fixture", type: "message", role: "assistant", model: "minimax-m3",
    content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
  });
  if (url.endsWith("/responses")) return Response.json({
    id: "resp_fixture", object: "response", status: "completed", model: "gpt-6-luna",
    output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] }],
    usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 },
  });
  return Response.json({
    id: "chatcmpl-fixture", object: "chat.completion", model: "glm-5.3",
    choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("Unexpected non-fixture network"); }));
  proxyAwareFetch.mockImplementation(async url => responseFor(String(url)));
});
afterEach(() => vi.unstubAllGlobals());

async function dispatch({ source = "openai", model = "glm-5.3", ua, rawHeaders, provider = "opencode-go",
  connectionId = "synthetic-account", apiKey, extraBody, credentials = { apiKey: "synthetic-provider-key", providerSpecificData: {} } } = {}) {
  const body = source === "openai-responses"
    ? { input: "fixture", max_output_tokens: 32 }
    : source === "gemini"
      ? { contents: [{ role: "user", parts: [{ text: "fixture" }] }], generationConfig: { maxOutputTokens: 32 } }
      : { messages: [{ role: "user", content: "fixture" }], max_tokens: 32 };
  const headers = rawHeaders || { ...(ua ? { "user-agent": ua } : {}), authorization: "Bearer incoming-secret", "x-opencode-session": "caller-session" };
  Object.assign(body, extraBody);
  const result = await handleChatCore({
    body: { model, stream: false, ...body }, modelInfo: { provider, model },
    credentials, connectionId, apiKey,
    sourceFormatOverride: source, userAgent: ua,
    clientRawRequest: { endpoint: source === "claude" ? "/v1/messages" : source === "openai-responses" ? "/v1/responses" : "/v1/chat/completions", headers, body },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
  });
  expect(result.success).toBe(true);
  const [url, init] = proxyAwareFetch.mock.calls.at(-1);
  return { url, headers: new Headers(init.headers), body: JSON.parse(init.body) };
}

describe("Go transport identity and subscription notice", () => {
  it("declares the router's truthful identity on both default and all runtime transports", () => {
    const executor = new DefaultExecutor("opencode-go");
    const credentials = { apiKey: "synthetic-provider-key" };
    expect(new Headers(executor.buildHeaders(credentials, false)).get("user-agent")).toBe(BRAND.binary);
    for (const format of ["openai", "claude", "openai-responses"]) {
      const runtimeTransport = resolveTransport("opencode-go", format);
      expect(new Headers(executor.buildHeaders({ ...credentials, runtimeTransport }, false)).get("user-agent")).toBe(BRAND.binary);
    }
  });

  it("describes quota references and the opt-in Extra Usage balance fallback", () => {
    expect(goRegistry.display.notice.text).toContain("https://opencode.ai/docs/console/go/");
    expect(goRegistry.display.notice.text).toMatch(/quota|allowance/i);
    expect(goRegistry.display.notice.text).toMatch(/Extra Usage/);
    expect(goRegistry.display.notice.text).toMatch(/enabled/i);
    expect(goRegistry.display.notice.text).toMatch(/balance/i);
    expect(goRegistry.display.notice.apiKeyUrl).toBe("https://opencode.ai/auth");
  });

  it.each([
    ["openai", "glm-5.3", "chat/completions"],
    ["claude", "minimax-m3", "messages"],
    ["openai-responses", "gpt-6-luna", "responses"],
    ["gemini", "glm-5.3-flash", "chat/completions"],
  ])("keeps caller identity and auth on %s → %s", async (source, model, path) => {
    const caller = "real-coding-client/2.4";
    const wire = await dispatch({ source, model, ua: caller });
    expect(wire.url).toBe(`https://opencode.ai/inference/go/${path === "messages" ? "anthropic" : "openai"}/v1/${path}`);
    expect(wire.headers.get("user-agent")).toBe(caller);
    if (path === "messages") expect(wire.headers.get("x-api-key")).toBe("synthetic-provider-key");
    else expect(wire.headers.get("authorization")).toBe("Bearer synthetic-provider-key");
    expect(JSON.stringify([...wire.headers])).not.toContain("incoming-secret");
    expect(wire.headers.has("x-opencode-session")).toBe(false);
  });

  it.each([undefined, "node", "undici", "python-httpx/0.28.0", "OpenAI/JS 6.0", "bad\r\nheader"])("uses the router identity for absent, generic, or unsafe client UA %j", async ua => {
    const wire = await dispatch({ ua });
    expect(wire.headers.get("user-agent")).toBe(BRAND.binary);
    expect(wire.headers.has("x-opencode-session")).toBe(false);
  });

  it("reads a specific caller from case-insensitive Headers without mutating the shared transport", async () => {
    const rawHeaders = new Headers({ "User-Agent": "editor/1.7", "x-opencode-session": "untrusted-session" });
    const wire = await dispatch({ rawHeaders });
    expect(wire.headers.get("user-agent")).toBe("editor/1.7");
    expect(wire.headers.has("x-opencode-session")).toBe(false);
    expect(resolveTransport("opencode-go", "openai").headers["User-Agent"]).toBe(BRAND.binary);
  });

  it.each(["claude-cli/2.1.306", "codex_cli_rs/0.163.0", "opencode/1.19.3"])("preserves the real caller identity %s", async ua => {
    const wire = await dispatch({ ua });
    expect(wire.headers.get("user-agent")).toBe(ua);
  });

  it("sends the native caller's actual Go session without leaking other client headers", async () => {
    const rawHeaders = new Headers({
      "User-Agent": "opencode/2.1.3", "X-OpenCode-Session-Id": "child-session",
      "x-opencode-session": "legacy-session", "x-opencode-project": "private-project",
      Authorization: "Bearer incoming-secret", Cookie: "private=true",
    });
    const wire = await dispatch({ rawHeaders });
    expect(wire.headers.get("x-opencode-session")).toBe("child-session");
    expect(wire.headers.get("authorization")).toBe("Bearer synthetic-provider-key");
    for (const name of ["x-opencode-session-id", "x-opencode-project", "cookie"]) expect(wire.headers.has(name)).toBe(false);
    expect(resolveTransport("opencode-go", "openai").headers).not.toHaveProperty("x-opencode-session");
  });

  it.each(["opencode-go", "opencode-zen"])("keeps native fork affinity and the selected key separate on %s", async provider => {
    const rawHeaders = new Headers({
      "User-Agent": "opencode/latest/2.6.7/cli", "x-opencode-session-id": "child",
      "x-opencode-session": "parent", "x-session-affinity": "parent", "x-opencode-project": "private-project",
      authorization: "Bearer router-secret", cookie: "private",
    });
    const wire = await dispatch({ provider, rawHeaders });
    expect(wire.headers.get("user-agent")).toBe("opencode/latest/2.6.7/cli");
    expect(wire.headers.get("x-opencode-session")).toBe("parent");
    expect(wire.headers.get("authorization")).toBe("Bearer synthetic-provider-key");
    expect(JSON.stringify([...wire.headers])).not.toMatch(/private|router-secret|child|Bearer public/);
  });

  it.each([
    [{ "X-Claude-Code-Session-Id": "caller-conversation" }, {}],
    [{ session_id: "caller-conversation" }, {}],
    [{ "x-opencode-session": "caller-conversation" }, {}],
    [{}, { prompt_cache_key: "caller-conversation" }],
    [{}, { metadata: { session_id: "caller-conversation" } }],
  ])("keeps stable opaque Go IDs scoped to the caller and connection: %j %j", async (rawHeaders, extraBody) => {
    const options = { rawHeaders, extraBody, ua: "coding-agent/1", apiKey: "router-key" };
    const id = async extra => (await dispatch({ ...options, ...extra })).headers.get("x-opencode-session");
    const session = await id();
    expect(session).toMatch(/^ses_[0-9a-f]{32}$/);
    expect(await id({ model: "gpt-6-luna", source: "openai-responses" })).toBe(session);
    expect(await id({ connectionId: "other-account" })).not.toBe(session);
    expect(await id({ apiKey: "other-key" })).not.toBe(session);
    expect(await id({ provider: "opencode-zen" })).toBeNull();
    expect(JSON.stringify(proxyAwareFetch.mock.calls.map(([, init]) => init.headers))).not.toMatch(/caller-conversation|router-key/);
  });

  it("never derives a conversation from transient IDs, a user, or invalid headers", async () => {
    const wire = await dispatch({
      rawHeaders: { "x-client-request-id": "one-request", "x-session-id": "one, two", "x-claude-code-session-id": "x".repeat(257) },
      extraBody: { metadata: { user_id: "fixture-user" } }, ua: "editor/1.7", apiKey: "fixture",
    });
    expect(wire.headers.has("x-opencode-session")).toBe(false);
  });

  it("keeps conversations distinct when two prompts share a cache key", async () => {
    const identify = async (conversation_id, prompt_cache_key) => (await dispatch({
      rawHeaders: {}, extraBody: { conversation_id, prompt_cache_key }, apiKey: "fixture",
    })).headers.get("x-opencode-session");
    const id = await identify("conversation-a", "shared");
    expect(id).toBe(await identify("conversation-a", "changed"));
    expect(id).not.toBe(await identify("conversation-b", "shared"));
  });

  it("does not replace a more specific transport identity", async () => {
    const transport = resolveTransport("opencode-go", "openai");
    const previous = transport.headers;
    try {
      transport.headers = { "User-Agent": "specific-transport/1" };
      const wire = await dispatch({ ua: "editor/1.7" });
      expect(wire.headers.get("user-agent")).toBe("specific-transport/1");
    } finally {
      transport.headers = previous;
    }
  });

  it("keeps concurrent caller identities request-local", async () => {
    const credentials = Object.freeze({ apiKey: "synthetic-provider-key" });
    await Promise.all([dispatch({ ua: "editor-a/1", credentials }), dispatch({ ua: "editor-b/1", credentials })]);
    const agents = proxyAwareFetch.mock.calls.map(([, init]) => new Headers(init.headers).get("user-agent"));
    expect(agents.sort()).toEqual(["editor-a/1", "editor-b/1"]);
    expect(resolveTransport("opencode-go", "openai").headers["User-Agent"]).toBe(BRAND.binary);
    expect(credentials).toEqual({ apiKey: "synthetic-provider-key" });
  });

  it("keeps Go caller forwarding separate from OpenAI's gateway identity", async () => {
    const wire = await dispatch({ provider: "openai", model: "gpt-4o", ua: "real-coding-client/2.4" });
    expect(wire.url).toBe("https://api.openai.com/v1/chat/completions");
    expect(wire.headers.get("user-agent")).toBe(`${BRAND.binary}/${appPackage.version}`);
    expect(wire.headers.get("authorization")).toBe("Bearer synthetic-provider-key");
    expect(wire.headers.has("x-opencode-session")).toBe(false);
  });
});
