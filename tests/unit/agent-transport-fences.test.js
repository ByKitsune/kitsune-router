import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AzureExecutor } from "../../open-sse/executors/azure.js";
import { GeminiCLIExecutor } from "../../open-sse/executors/gemini-cli.js";
import { IFlowExecutor } from "../../open-sse/executors/iflow.js";
import { KimchiExecutor } from "../../open-sse/executors/kimchi.js";
import { XiaomiTokenplanExecutor } from "../../open-sse/executors/xiaomi-tokenplan.js";
import TraeExecutor from "../../open-sse/executors/trae.js";
import WindsurfExecutor, { grpcWebFrame } from "../../open-sse/executors/windsurf.js";
import { parseUpstreamError, MAX_UPSTREAM_ACCOUNTING_BYTES } from "../../open-sse/utils/error.js";
import { extractResponseError } from "../../open-sse/translator/concerns/responseError.js";
import { retryVetoed } from "../../open-sse/config/accountTransport.js";
import { ACCESS_DECISION } from "../../open-sse/services/providerAccess.js";
import { STREAM_FIRST_CHUNK_TIMEOUT_MS, STREAM_STALL_TIMEOUT_MS } from "../../open-sse/config/runtimeConfig.js";

const fetch = vi.hoisted(() => vi.fn());
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: fetch }));
const utf8 = new TextEncoder();
const routed = { strictProxy: true, connectionProxyEnabled: true, connectionProxyUrl: "https://selected.invalid" };
const session = () => Response.json({ code: 0, data: { chat_session_id: "s/1?x", message_id: "m+1&x" } });
const chat = () => ({ messages: [{ role: "user", content: "hello" }] });
function request(overrides = {}) {
  return { model: "fixture", body: chat(), stream: true, credentials: { apiKey: "fixture-key", accessToken: "fixture-grant",
    projectId: "fixture-project", providerSpecificData: { azureEndpoint: "https://azure.invalid", ...routed } }, ...overrides };
}
function openBody(chunk) {
  const cancel = vi.fn(() => new Promise(() => {}));
  const body = new ReadableStream({ start(controller) { if (chunk) controller.enqueue(chunk); }, cancel });
  return { body, cancel };
}
function events(text) {
  return text.split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
}
beforeEach(() => { fetch.mockReset(); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); });

const transports = [AzureExecutor, GeminiCLIExecutor, IFlowExecutor, KimchiExecutor, XiaomiTokenplanExecutor, TraeExecutor, WindsurfExecutor];
describe.each(transports)("%s authenticated request", Executor => {
  it("stops an already-cancelled caller before serialization or a new send", async () => {
    const reason = new Error("caller left");
    await expect(new Executor().execute(request({ signal: AbortSignal.abort(reason) }))).rejects.toBe(reason);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("closes a redirect once without consuming it, switching URL or dropping the credential's route", async () => {
    const { body, cancel } = openBody();
    fetch.mockResolvedValueOnce(new Response(body, { status: 307, headers: { Location: "https://unapproved.invalid" } }));
    await expect(new Executor().execute(request())).rejects.toMatchObject({ code: "ACCOUNT_REDIRECT_REFUSED" });
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
    const [, init, policy] = fetch.mock.calls[0];
    expect(init.redirect).toBe("manual");
    expect(policy).toMatchObject(routed);
    expect(Object.isFrozen(policy)).toBe(true);
  });
  it("fences a stale selection before authenticated dispatch", async () => {
    await expect(new Executor().execute(request({ checkAdmission: async () => false }))).rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
    expect(fetch).not.toHaveBeenCalled();
  });
  it("preserves non-OK status, metering and retry veto for Core's bounded parser", async () => {
    const upstream = Response.json({ error: { code: "server_error" }, usage: { prompt_tokens: 4, completion_tokens: 3 } },
      { status: 503, headers: { "x-should-retry": "true, FALSE", "retry-after": "11" } });
    fetch.mockResolvedValueOnce(upstream);
    const executor = new Executor();
    const { response } = await executor.execute(request());
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("11");
    expect(retryVetoed(response)).toBe(true);
    const capture = vi.fn();
    expect(await parseUpstreamError(response, executor, capture)).toMatchObject({ statusCode: 503 });
    expect(capture.mock.calls[0][0].usage).toEqual({ prompt_tokens: 4, completion_tokens: 3 });
    expect(fetch).toHaveBeenCalledOnce();
  });
});

describe("inherited Chat request ownership", () => {
  it.each([undefined, false])("adds usage only when unspecified and leaves iFlow input unchanged: %s", async include_usage => {
    const body = { ...chat(), stream_options: { include_usage, other: 1 } };
    const before = structuredClone(body);
    fetch.mockResolvedValueOnce(Response.json({ choices: [] }));
    await new IFlowExecutor().execute(request({ body }));
    expect(JSON.parse(fetch.mock.calls[0][1].body).stream_options).toEqual({ include_usage: include_usage ?? true, other: 1 });
    expect(body).toEqual(before);
  });
  it("does not accumulate Kimchi system text or erase signed reasoning on another attempt", async () => {
    const body = { system: "prefix", messages: [
      { role: "system", content: [{ type: "text", text: "prior", cache_control: {} }] },
      { role: "assistant", reasoning_content: "large scratch block", content: [{ type: "text", text: "answer", signature: "signed" }] },
    ], tools: [{ type: "function", function: { name: "fixture" }, cache_control: {} }] };
    const before = structuredClone(body);
    fetch.mockImplementation(async () => Response.json({ choices: [] }));
    const executor = new KimchiExecutor();
    await executor.execute(request({ body }));
    await executor.execute(request({ body }));
    for (const [, init] of fetch.mock.calls) {
      const wire = JSON.parse(init.body);
      expect(wire.messages[0].content).toEqual([{ type: "text", text: "prefix" }, { type: "text", text: "prior" }]);
      expect(wire.messages[1]).toEqual({ role: "assistant", content: [{ type: "text", text: "answer" }] });
      expect(wire.tools[0]).not.toHaveProperty("cache_control");
    }
    expect(body).toEqual(before);
  });
  it("does not redeem a restricted Google grant or downgrade its proxy during a direct refresh", async () => {
    const executor = new GeminiCLIExecutor();
    const credentials = { refreshToken: "synthetic-refresh", providerSpecificData: routed };
    expect(await executor.refreshCredentials({ ...credentials, testStatus: "restricted" })).toBeNull();
    await expect(executor.refreshCredentials(credentials, null, {})).rejects.toThrow(/ProxyFetch/);
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe("Azure operator fallback authority", () => {
  beforeEach(() => {
    vi.stubEnv("AZURE_ENDPOINT", "https://azure.invalid/prefix/");
    vi.stubEnv("OPENAI_API_KEY", "fixture-operator-key");
  });
  it.each(["https://other.invalid/prefix", "https://azure.invalid/other", "https://azure.invalid/prefix?query", "https://u@azure.invalid/prefix", "https://azure.invalid/../prefix", "", null])(
    "refuses a foreign, malformed or explicitly missing connection endpoint %s", async azureEndpoint => {
      await expect(new AzureExecutor().execute(request({ credentials: { providerSpecificData: { azureEndpoint } } }))).rejects.toThrow(/ProxyFetch/);
      expect(fetch).not.toHaveBeenCalled();
    });
  it("never borrows a public origin even with a connection key", async () => {
    vi.stubEnv("AZURE_ENDPOINT", "");
    await expect(new AzureExecutor().execute(request({ credentials: { apiKey: "fixture" } }))).rejects.toThrow(/ProxyFetch/);
    expect(fetch).not.toHaveBeenCalled();
  });
  it("rejects URL-rewriting relays for the operator key but preserves precedence for an explicit resource key", async () => {
    const proxyOptions = { vercelRelayUrl: "https://relay.invalid" };
    const executor = new AzureExecutor();
    await expect(executor.execute(request({ credentials: {}, proxyOptions }))).rejects.toThrow(/ProxyFetch/);
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValueOnce(Response.json({ choices: [] }));
    await executor.execute(request({ credentials: { apiKey: "fixture-resource-key", providerSpecificData: { azureEndpoint: "https://other.invalid" } }, proxyOptions }));
    expect(fetch.mock.calls[0][1].headers["api-key"]).toBe("fixture-resource-key");
    expect(fetch.mock.calls[0][2]).toBe(proxyOptions);
  });
  it("refuses the operator fallback over a caller-selected transport or plaintext resource", async () => {
    const transport = { fetch: vi.fn() };
    const executor = new AzureExecutor();
    await expect(executor.execute(request({ credentials: {}, transport }))).rejects.toThrow(/ProxyFetch/);
    vi.stubEnv("AZURE_ENDPOINT", "http://azure.invalid/prefix");
    await expect(executor.execute(request({ credentials: {} }))).rejects.toThrow(/ProxyFetch/);
    expect(transport.fetch).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
  it("binds the operator fallback to the exact normalized resource across admission", async () => {
    const credentials = { providerSpecificData: { azureEndpoint: "https://AZURE.invalid:443/prefix" } };
    fetch.mockResolvedValueOnce(Response.json({ choices: [] }));
    await new AzureExecutor().execute(request({ credentials, checkAdmission: async () => {
      credentials.providerSpecificData.azureEndpoint = "https://other.invalid/";
      return true;
    } }));
    expect(fetch.mock.calls[0][0]).toMatch(/^https:\/\/azure\.invalid\/prefix\/openai\//);
    expect(fetch.mock.calls[0][1].headers["api-key"]).toBe("fixture-operator-key");
    expect(credentials).not.toHaveProperty("apiKey");
  });
});

describe("SOLO session and event binding", () => {
  it.each([true, false])("keeps a single selected route and bounded lossless SSE for stream=%s", async stream => {
    const options = request({ stream });
    const data = 'event: plan_item\r\ndata: {"id":"__proto__",\r\ndata: "thought":"café"}\r\n\r\nevent: plan_item\ndata: {"id":"__proto__","thought":"café!"}\n\nevent: token_usage\ndata: {"prompt_tokens":3}\n\nevent: token_usage\ndata: {"completion_tokens":2}\n\nevent: done\ndata: {}\n\n';
    const cancel = vi.fn(() => new Promise(() => {}));
    fetch.mockImplementationOnce(async () => {
      options.credentials.providerSpecificData.connectionProxyUrl = "https://changed.invalid";
      return session();
    }).mockResolvedValueOnce(new Response(new ReadableStream({ start(ctrl) {
      for (const byte of utf8.encode(data)) ctrl.enqueue(Uint8Array.of(byte));
    }, cancel })));
    const { response } = await new TraeExecutor().execute(options);
    expect(response.status).toBe(200);
    const result = stream ? events(await response.text()) : [await response.json()];
    expect(result.flatMap(frame => frame.choices).map(choice => (choice.delta ?? choice.message).content).join("")).toBe("café!");
    expect(result.filter(frame => frame.usage).at(-1).usage).toEqual({ prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 });
    expect(result.filter(frame => frame.usage?.total_tokens === 5)).toHaveLength(1);
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetch.mock.calls[1][0]).toMatch(/chat_sessions\/s%2F1%3Fx\/events\?reply_to_message_id=m%2B1%26x$/);
    expect(fetch.mock.calls[1][2]).toBe(fetch.mock.calls[0][2]);
    expect(fetch.mock.calls[1][2]).toMatchObject(routed);
  });
  it.each([true, false])("keeps the original refusal after the submitted turn for stream=%s", async stream => {
    const upstream = Response.json({ error: { code: "account_suspended", message: "private session details" } }, { status: 403 });
    fetch.mockResolvedValueOnce(session()).mockResolvedValueOnce(upstream);
    const executor = new TraeExecutor();
    const { response } = await executor.execute(request({ stream }));
    expect(retryVetoed(response)).toBe(true);
    const diagnostics = await parseUpstreamError(response, executor);
    expect(diagnostics).toMatchObject({ statusCode: 403, providerAccessFailure: "account_suspended" });
    expect(diagnostics[ACCESS_DECISION]).toBe("account_suspended");
    expect(diagnostics.message).not.toContain("private");
    expect(fetch).toHaveBeenCalledTimes(2);
  });
  it.each(["post", "prelude", "late", "buffered"])('recognizes only the typed native denial, with usage, at %s', async stage => {
    const denial = { code: "account_disabled", message: "private upstream details", usage: { prompt_tokens: 5, completion_tokens: 0 } };
    if (stage === "post") fetch.mockResolvedValueOnce(Response.json(denial));
    else fetch.mockResolvedValueOnce(session()).mockResolvedValueOnce(new Response(
      (stage === "late" ? 'event: plan_item\ndata: {"id":"one","thought":"partial"}\n\n' : "") +
      `event: error\ndata: ${JSON.stringify(denial)}\n\nevent: done\ndata: {}\n\n`));
    const executor = new TraeExecutor();
    const { response } = await executor.execute(request({ stream: stage !== "buffered" }));
    expect(retryVetoed(response)).toBe(true);
    if (stage === "late") {
      const text = await response.text();
      expect(text).not.toMatch(/private|"finish_reason":"stop"/);
      const failure = extractResponseError(events(text).at(-1), "trae");
      expect(failure.error[ACCESS_DECISION]).toBe("account_deactivated");
      expect(failure.usage).toMatchObject({ prompt_tokens: 5, completion_tokens: 0 });
    } else {
      expect(response.status).toBe(403);
      const capture = vi.fn();
      const diagnostics = await parseUpstreamError(response, executor, capture);
      expect(diagnostics[ACCESS_DECISION]).toBe("account_deactivated");
      expect(capture.mock.calls[0][0].usage).toMatchObject({ prompt_tokens: 5, completion_tokens: 0 });
    }
  });
  it.each(["oversize", "partial", "missing-id", "dot-id", "invalid-utf8"])("does not treat a %s session reply as a fresh opportunity to POST", async kind => {
    const bytes = utf8.encode(JSON.stringify({ code: 0, data: { chat_session_id: kind === "dot-id" ? ".." : "ok", message_id: kind === "missing-id" ? null : "m" } }));
    const headers = kind === "partial" ? { "content-length": String(bytes.length + 2) } : {};
    if (kind === "invalid-utf8") bytes[bytes.indexOf(111, bytes.length - 30)] = 255;
    const oversized = openBody(new Uint8Array(MAX_UPSTREAM_ACCOUNTING_BYTES + 1));
    fetch.mockResolvedValueOnce(new Response(kind === "oversize" ? oversized.body : bytes, { headers }));
    const { response } = await new TraeExecutor().execute(request());
    expect(response.status).toBe(502);
    expect(retryVetoed(response)).toBe(true);
    expect(fetch).toHaveBeenCalledOnce();
    if (kind === "oversize") expect(oversized.cancel).toHaveBeenCalledOnce();
  });
  it("stops before a follow-up GET on a lost grant; rejects a redirected GET after the POST", async () => {
    const checkAdmission = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    fetch.mockResolvedValueOnce(session());
    await expect(new TraeExecutor().execute(request({ checkAdmission }))).rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
    expect(fetch).toHaveBeenCalledOnce();
    const { body, cancel } = openBody();
    fetch.mockResolvedValueOnce(session()).mockResolvedValueOnce(new Response(body, { status: 308 }));
    await expect(new TraeExecutor().execute(request())).rejects.toMatchObject({ code: "ACCOUNT_REDIRECT_REFUSED" });
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(["POST", "POST", "GET"]);
  });
  it("does not authorize another submission on a dropped event request or partial event stream", async () => {
    fetch.mockResolvedValueOnce(session()).mockRejectedValueOnce(new Error("private transport error"));
    await expect(new TraeExecutor().execute(request())).rejects.toMatchObject({ code: "UPSTREAM_DELIVERY_UNCONFIRMED" });
    fetch.mockResolvedValueOnce(session()).mockResolvedValueOnce(new Response('event: token_usage\ndata: {"total_tokens":9}\n\nevent: plan_item\ndata: {"id":1,"thought":"partial"}\n\n'));
    const { response } = await new TraeExecutor().execute(request({ stream: false }));
    expect(response.status).toBe(502);
    expect(retryVetoed(response)).toBe(true);
    expect((await response.json()).usage).toEqual({ total_tokens: 9, token_counts_partial: true });
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(["POST", "GET", "POST", "GET"]);
  });
});

function trailer(code) {
  const bytes = grpcWebFrame(utf8.encode(`grpc-message: private%20upstream%20details\r\ngrpc-status: ${code}\r\n`));
  bytes[0] = 128;
  return bytes;
}
const textFrame = () => grpcWebFrame(Uint8Array.of(10, 4, 10, 2, 111, 107));
const usageFrame = () => grpcWebFrame(Uint8Array.of(26, 6, 10, 4, 8, 5, 16, 0));
describe("gRPC-web status and framing", () => {
  it("times out one outstanding silent read across the preflight handoff", async () => {
    vi.useFakeTimers();
    const { body, cancel } = openBody();
    fetch.mockResolvedValueOnce(new Response(body));
    const pending = new WindsurfExecutor().execute(request());
    await vi.advanceTimersByTimeAsync(STREAM_FIRST_CHUNK_TIMEOUT_MS + 1);
    const { response } = await pending;
    expect(events(await response.text()).at(-1)).toMatchObject({ error: { status: 504, code: "stream_stall_timeout" } });
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
  });
  it("does not time out downstream backpressure, but bounds a subsequent missing trailer", async () => {
    vi.useFakeTimers();
    const { body, cancel } = openBody(new Uint8Array([...textFrame(), ...usageFrame()]));
    fetch.mockResolvedValueOnce(new Response(body));
    const { response } = await new WindsurfExecutor().execute(request());
    await vi.advanceTimersByTimeAsync(STREAM_STALL_TIMEOUT_MS + 1);
    expect(cancel).not.toHaveBeenCalled();
    const pending = response.text();
    await vi.advanceTimersByTimeAsync(STREAM_STALL_TIMEOUT_MS + 1);
    const frames = events(await pending);
    expect(frames[0].choices[0].delta.content).toBe("ok");
    expect(frames.at(-1)).toMatchObject({ error: { status: 504, code: "stream_stall_timeout" }, usage: { prompt_tokens: 5 } });
    expect(cancel).toHaveBeenCalledOnce();
  });
  it.each([[7, 403], [8, 429], [16, 401], [14, 503]])("preserves trailers-only grpc-status %i without leaking diagnostics", async (code, status) => {
    const { body, cancel } = openBody();
    fetch.mockResolvedValueOnce(new Response(body, { headers: { "grpc-status": String(code), "grpc-message": "private details", "retry-after": "61" } }));
    const { response, transformedBody } = await new WindsurfExecutor().execute(request());
    expect(response.status).toBe(status);
    if (status === 429 || status === 503) expect(response.headers.get("retry-after")).toBe("61");
    expect(retryVetoed(response)).toBe(true);
    expect(await response.text()).not.toContain("private");
    expect(transformedBody).not.toBeInstanceOf(Uint8Array);
    expect(cancel).toHaveBeenCalledOnce();
  });
  it("retains measured zero on a rejected turn and does not synthesize a finish or replay", async () => {
    const { body, cancel } = openBody(new Uint8Array([...textFrame(), ...usageFrame(), ...trailer(7)]));
    fetch.mockResolvedValueOnce(new Response(body));
    const { response } = await new WindsurfExecutor().execute(request());
    expect(retryVetoed(response)).toBe(true);
    const text = await response.text();
    expect(text).not.toMatch(/private|"finish_reason":"stop"/);
    expect(events(text).at(-1)).toMatchObject({ error: { status: 403 }, usage: { prompt_tokens: 5, completion_tokens: 0, total_tokens: 5 } });
    expect(cancel).toHaveBeenCalledOnce();
  });
  it("does not turn an empty zero-token turn into a completion", async () => {
    const zero = grpcWebFrame(Uint8Array.of(26, 6, 10, 4, 8, 0, 16, 0));
    fetch.mockResolvedValueOnce(new Response(new Uint8Array([...zero, ...trailer(0)])));
    const { response } = await new WindsurfExecutor().execute(request());
    expect(response.status).toBe(502);
    expect(retryVetoed(response)).toBe(true);
    expect((await response.json()).usage).toEqual({ prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 });
  });
  it("does not obscure a typed quota trailer behind an ErrorChunk's private message", async () => {
    const error = grpcWebFrame(Uint8Array.of(34, 4, 10, 2, 65, 66));
    fetch.mockResolvedValueOnce(new Response(new Uint8Array([...error, ...trailer(8)]), { headers: { "retry-after": "7" } }));
    const { response } = await new WindsurfExecutor().execute(request());
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("7");
    expect(await response.text()).not.toMatch(/AB|private/);
  });
  it("does not convert a bare code on an unrelated 200 document to an account restriction", async () => {
    fetch.mockResolvedValueOnce(Response.json({ code: "account_suspended", text: "example" }));
    const executor = new WindsurfExecutor();
    const { response } = await executor.execute(request());
    expect(response.status).toBe(502);
    expect((await parseUpstreamError(response, executor))[ACCESS_DECISION]).toBeUndefined();
  });
  it("recognizes a 200 JSON policy error instead of interpreting it as framing bytes", async () => {
    fetch.mockResolvedValueOnce(Response.json({ error: { code: "api_key_revoked", message: "private details" } }));
    const executor = new WindsurfExecutor();
    const { response } = await executor.execute(request());
    expect(response.status).toBe(401);
    expect((await parseUpstreamError(response, executor))[ACCESS_DECISION]).toBe("credential_revoked");
  });
  it.each([
    ["truncated varint", [10, 1, 128]], ["nested length overflow", [10, 3, 10, 11, 65]],
    ["invalid UTF-8", [10, 3, 10, 1, 255]], ["unsupported tool", [18, 0]], ["conflicting oneof", [10, 0, 34, 0]],
  ])("rejects %s inside an otherwise complete envelope before client output", async (_, data) => {
    const { body, cancel } = openBody(grpcWebFrame(Uint8Array.from(data)));
    fetch.mockResolvedValueOnce(new Response(body));
    const { response } = await new WindsurfExecutor().execute(request());
    expect(response.status).toBe(502);
    expect(retryVetoed(response)).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
  });
  it("rejects content without an authenticated terminal status and keeps partial usage", async () => {
    fetch.mockResolvedValueOnce(new Response(new Uint8Array([...textFrame(), ...usageFrame()])));
    const { response } = await new WindsurfExecutor().execute(request());
    const text = await response.text();
    expect(text).not.toContain('"finish_reason":"stop"');
    expect(events(text).at(-1)).toMatchObject({ error: { status: 502 }, usage: { prompt_tokens: 5 } });
  });
});

describe.each(["trae", "windsurf"])("%s ownership during reads", kind => {
  it("retains measured preflight work on abort without manufacturing a response or retaining the provider body", async () => {
    const caller = new AbortController();
    const reason = new Error("caller disconnected after metering");
    const executor = kind === "trae" ? new TraeExecutor() : new WindsurfExecutor();
    const record = utf8.encode('event: token_usage\ndata: {"input_tokens":3,"cache_read_input_tokens":2,"output_tokens":0,"private":"do not retain"}\n\n');
    const { body, cancel } = openBody(kind === "trae" ? record : usageFrame());
    if (kind === "trae") fetch.mockResolvedValueOnce(session());
    fetch.mockResolvedValueOnce(new Response(body));
    let observed;
    const measured = new Promise(resolve => { observed = resolve; });
    const pending = executor.execute(request({ stream: false, signal: caller.signal, onUsageObserved: observed }));
    const usage = await measured;
    caller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(usage).toMatchObject({ prompt_tokens: 5, completion_tokens: 0, total_tokens: 5 });
    expect(JSON.stringify(usage)).not.toContain("private");
    expect(cancel).toHaveBeenCalledOnce();
  });
  it("keeps the original HTTP status and closes oversized non-OK diagnostics without trusting a prefix", async () => {
    const payload = '{"error":{"code":"account_suspended"}}'.padEnd(MAX_UPSTREAM_ACCOUNTING_BYTES + 1, " ");
    const { body, cancel } = openBody(utf8.encode(payload));
    fetch.mockResolvedValueOnce(new Response(body, { status: 403, headers: { "content-type": "application/json" } }));
    const executor = kind === "trae" ? new TraeExecutor() : new WindsurfExecutor();
    const { response } = await executor.execute(request());
    const diagnostics = await parseUpstreamError(response, executor, () => {});
    expect(diagnostics.statusCode).toBe(403);
    expect(diagnostics[ACCESS_DECISION]).toBeUndefined();
    expect(retryVetoed(response)).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
  });
  it("rejects a partial representation rather than trusting a parseable restriction", async () => {
    fetch.mockResolvedValueOnce(Response.json({ error: { code: "account_suspended" } }, { status: 206 }));
    const executor = kind === "trae" ? new TraeExecutor() : new WindsurfExecutor();
    await expect(executor.execute(request())).rejects.toMatchObject({ code: "UPSTREAM_DELIVERY_UNCONFIRMED" });
    expect(fetch).toHaveBeenCalledOnce();
  });
  it("aborts an unresponsive upload and discards any late headers without starting another request", async () => {
    const executor = kind === "trae" ? new TraeExecutor() : new WindsurfExecutor();
    const caller = new AbortController();
    const reason = new Error("disconnected");
    let sent, reply;
    const started = new Promise(resolve => { sent = resolve; });
    fetch.mockImplementationOnce(() => new Promise(resolve => { reply = resolve; sent(); }));
    const pending = executor.execute(request({ signal: caller.signal }));
    await started;
    caller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    const { body, cancel } = openBody();
    reply(new Response(body));
    await Promise.resolve();
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
  });
  it.each(["preflight", "abort", "cancel"])("propagates %s and does not await transport cleanup", async mode => {
    const caller = new AbortController();
    const reason = new Error("caller departed");
    const executor = kind === "trae" ? new TraeExecutor() : new WindsurfExecutor();
    const first = kind === "trae" ? utf8.encode('event: plan_item\ndata: {"id":"1","thought":"first"}\n\n') : textFrame();
    const cancel = vi.fn(() => new Promise(() => {}));
    let reading;
    const entered = new Promise(resolve => { reading = resolve; });
    const body = new ReadableStream({ start(controller) { if (mode !== "preflight") controller.enqueue(first); }, pull() { reading(); }, cancel }, { highWaterMark: 0 });
    if (kind === "trae") fetch.mockResolvedValueOnce(session());
    fetch.mockResolvedValueOnce(new Response(body));
    const pending = executor.execute(request({ signal: caller.signal }));
    if (mode === "preflight") {
      await entered;
      caller.abort(reason);
      await expect(pending).rejects.toBe(reason);
    } else {
      const reader = (await pending).response.body.getReader();
      expect((await reader.read()).done).toBe(false);
      const next = reader.read();
      await entered;
      if (mode === "cancel") { await reader.cancel(reason); expect(await next).toMatchObject({ done: true }); }
      else { caller.abort(reason); await expect(next).rejects.toBe(reason); }
    }
    expect(cancel).toHaveBeenCalledExactlyOnceWith(reason);
  });
});
