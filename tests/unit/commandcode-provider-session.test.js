import { createServer } from "node:http";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { CommandCodeExecutor } from "../../open-sse/executors/commandcode.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { closeUpstreamPools } from "../../open-sse/utils/proxyFetch.js";

const nativeFetch = vi.hoisted(() => globalThis.fetch);
const origin = "https://api.commandcode.ai";
const baseUrl = `${origin}/provider/v1`;
const chat = "openai-compatible-chat-fixture";
const messages = "anthropic-compatible-fixture";
const model = "fixture-model";
const apiKey = "synthetic-upstream-key";
const primary = "commandcode-session-id";
const uuid = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/;
const body = { model, messages: [{ role: "user", content: "Reply briefly." }] };
const wire = [];
let server, proxyOptions, nextStatus;

// The real account relay serializes the exact target and path into headers.
// All HTTP terminates on loopback, including tests of near-miss destinations.
beforeAll(async () => {
  server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    wire.push({ headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString()) });
    res.statusCode = nextStatus;
    nextStatus = 200;
    res.end(req.headers["x-relay-path"]?.startsWith("/alpha/") ? '{"type":"finish","finishReason":"stop"}\n' : "{}");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  proxyOptions = { strictProxy: true, vercelRelayUrl: `http://127.0.0.1:${server.address().port}/relay` };
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await closeUpstreamPools({ timeoutMs: 100 });
});
beforeEach(() => {
  wire.length = 0;
  nextStatus = 200;
  vi.stubGlobal("fetch", (url, init) => {
    if (url !== proxyOptions.vercelRelayUrl) throw new Error("Unexpected non-loopback request");
    return nativeFetch(url, init);
  });
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const credentials = rawHeaders => ({ apiKey, providerSpecificData: { baseUrl }, rawHeaders });
async function send(executor, account, payload = body) {
  const { response } = await executor.execute({ model, credentials: account, body: payload, stream: false, proxyOptions });
  await response.text();
  expect(response.status).toBe(200);
}

describe("Command Code Provider API session wire contract", () => {
  it.each([
    [chat, "chat", FORMATS.OPENAI, "chat/completions"],
    [chat, "responses", FORMATS.OPENAI_RESPONSES, "responses"],
    [messages, undefined, FORMATS.CLAUDE, "messages"],
  ])("honors the explicit conversation on %s (%s), not caller credentials or stale config", async (provider, apiType, format, path) => {
    const executor = new DefaultExecutor(provider);
    const configured = Object.freeze({ "COMMANDCODE-SESSION-ID": "old", "CommandCode-Session-Id": "wrong", "X-Session-ID": "old" });
    executor.config = { ...executor.config, headers: configured };
    const id = "task 42!~";
    const account = credentials({
      "x-session-id": "lower-priority", "cOmMaNdCoDe-SeSsIoN-iD": id,
      authorization: "Bearer caller-private", "x-api-key": "caller-private", cookie: "caller-private", "x-internal": "caller-private",
    });
    account.providerSpecificData.apiType = apiType;
    for (const content of ["Start", "Continue"]) {
      const translated = translateRequest(FORMATS.OPENAI, format, model, { messages: [{ role: "user", content }] }, false, account, provider);
      await send(executor, account, translated);
    }
    expect(wire).toHaveLength(2);
    for (const { headers, body: payload } of wire) {
      expect(headers["x-relay-target"]).toBe(origin);
      expect(headers["x-relay-path"]).toBe(`/provider/v1/${path}`);
      expect(headers[primary]).toBe(id);
      expect(headers["x-session-id"]).toBeUndefined();
      expect(headers.authorization).toBe(`Bearer ${apiKey}`);
      expect(headers["x-api-key"]).toBe(provider === messages ? apiKey : undefined);
      expect(JSON.stringify([headers, payload])).not.toContain("caller-private");
      expect(JSON.stringify(payload)).not.toContain(id);
    }
  });

  it.each(["X-Claude-Code-Session-Id", "session-id", "session_id", "x-session-affinity", "x-deepseek-harness-session-id", "agent-session-id", "x-session-id"])(
    "uses a documented %s fallback after an invalid primary without forwarding the alias", async name => {
      const headers = new Headers({ [primary]: "x".repeat(257), [name]: "agent-session" });
      await send(new DefaultExecutor(chat), credentials(headers));
      expect(wire[0].headers[primary]).toBe("agent-session");
      expect(wire[0].headers[name.toLowerCase()]).toBeUndefined();
    });

  it.each(["!", "~".repeat(256)])("preserves a valid boundary-length session %s", async value => {
    await send(new DefaultExecutor(chat), credentials({ [primary]: value }));
    expect(wire[0].headers[primary]).toBe(value);
  });

  it.each(["", "  ", "line\r\nX-Private: secret", "bad\tvalue", "bad\u007f", "café", "x".repeat(257), 123, ["array"]].map(value => [value]))(
    "does not emit an invalid conversation value %j", async value => {
      const account = credentials({ [primary]: value, "session-id": "bad\u0000value", "x-client-request-id": "private-request" });
      account._clientSessionId = "private-captured-session";
      await send(new DefaultExecutor(chat), account);
      expect(wire[0].headers[primary]).toMatch(uuid);
      expect(wire[0].headers["x-private"]).toBeUndefined();
    });

  it("keeps generated IDs local to one execution and stable across its HTTP retry", async () => {
    const executor = new DefaultExecutor(chat);
    executor.config = { ...executor.config, retry: { 503: { attempts: 1, delayMs: 0 } } };
    const account = Object.freeze({ ...credentials({ "x-client-request-id": "internal" }),
      connectionId: "shared-account", _clientSessionId: "shared-capture" });
    const shared = { messages: [{ role: "assistant", content: "identical response ".repeat(8) }, ...body.messages],
      metadata: { user_id: "private-user" }, prompt_cache_key: "shared-cache" };
    nextStatus = 503;
    await send(executor, account, shared);
    await Promise.all([send(executor, account, shared), send(executor, account, shared)]);
    const ids = wire.map(request => request.headers[primary]);
    expect(ids).toHaveLength(4);
    for (const id of ids) expect(id).toMatch(uuid);
    expect(ids[1]).toBe(ids[0]);
    expect(new Set(ids).size).toBe(3);
  });

  it.each([
    `http://api.commandcode.ai/provider/v1/responses`,
    `https://api.commandcode.ai:8443/provider/v1/responses`,
    `https://api.commandcode.ai.example/provider/v1/responses`,
    `https://other.example@api.commandcode.ai/provider/v1/responses`,
    `https://example.test/?next=${baseUrl}/responses`,
    `${origin}/alpha/generate`, `${origin}/v1/chat/completions`, `${origin}/provider/v10/messages`,
    `${baseUrl}/messages/count_tokens`, `${baseUrl}/responses/compact`, `${baseUrl}/chat/completions/extra`,
    `${baseUrl}/responses?other=route`, `${baseUrl}/models`, `${baseUrl}/systemone`,
  ])("checks the actual transport, not the configured base, for %s", async url => {
    const account = credentials({ [primary]: "client-private", "X-Session-Id": "client-private" });
    account.runtimeTransport = { baseUrl: url, headers: { "CoMmandCode-Session-ID": "configured-private" } };
    await send(new DefaultExecutor(chat), account);
    expect(wire[0].headers[primary]).toBeUndefined();
    expect(wire[0].headers["x-session-id"]).toBeUndefined();
  });

  it("does not opt another built-in provider or an alternate CLI route into Command Code sessions", async () => {
    const account = credentials({ [primary]: "private" });
    account.runtimeTransport = { baseUrl: `${baseUrl}/responses`, headers: { [primary]: "stale" } };
    await send(new DefaultExecutor("openai"), account);
    const executor = new CommandCodeExecutor();
    executor.config = { ...executor.config, baseUrl: `${origin}/alpha/other` };
    await send(executor, account, { params: { messages: [] } });
    expect(wire.map(entry => entry.headers["x-relay-path"])).toEqual(["/provider/v1/responses", "/alpha/other"]);
    for (const { headers } of wire) {
      expect(headers[primary]).toBeUndefined();
      expect(headers["x-session-id"]).toBeUndefined();
    }
  });

  it("refuses redirects without forwarding the conversation or retrying", async () => {
    for (const name of ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"]) vi.stubEnv(name, "");
    const transport = vi.fn(async () => new Response(null, { status: 307, headers: { location: "https://unrelated.example/" } }));
    vi.stubGlobal("fetch", transport);
    await expect(new DefaultExecutor(chat).execute({ model, credentials: credentials({ [primary]: "private" }), body, stream: false }))
      .rejects.toMatchObject({ code: "ACCOUNT_REDIRECT_REFUSED" });
    expect(transport).toHaveBeenCalledOnce();
    expect(transport.mock.calls[0][1].redirect).toBe("manual");
  });
});
