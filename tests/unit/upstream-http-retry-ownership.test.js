import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BaseExecutor } from "open-sse/executors/base.js";
import { AntigravityExecutor } from "open-sse/executors/antigravity.js";
import { DefaultExecutor } from "open-sse/executors/default.js";
import { CodexExecutor } from "open-sse/executors/codex.js";
import { retryVetoed } from "open-sse/config/accountTransport.js";
import { extractResetsAtMs, retryAfterDateMs } from "open-sse/services/accountFallback.js";
import { ACCESS_DECISION } from "open-sse/services/providerAccess.js";
import { createErrorResult, formatProviderError, parseUpstreamError } from "open-sse/utils/error.js";
import { extractUsage } from "open-sse/utils/usageTracking.js";

const network = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: network }));
const now = Date.parse("2026-12-01T00:00:00Z");
const request = { model: "fixture", credentials: { apiKey: "synthetic" }, body: { messages: [] } };
const origins = ["https://first.invalid/v1", "https://second.invalid/v1"];
function executor(provider = "fixture") {
  const retry = { attempts: 2, delayMs: 0 };
  return new BaseExecutor(provider, { baseUrls: origins, retry: { 429: retry, 502: retry, 503: retry, 504: retry } });
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  network.mockReset().mockImplementation(async () => Response.json({ choices: [] }));
});
afterEach(() => vi.useRealTimers());

const rpc = (status, delay) => ({ error: { code: status, status: status === 429 ? "RESOURCE_EXHAUSTED" : "UNAVAILABLE",
  details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "MODEL_CAPACITY_EXHAUSTED", domain: "cloudcode-pa.googleapis.com" },
    { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: delay }] } });

describe("receipt-aware HTTP retry ownership", () => {
  it("preserves the caller abort reason even if pending admission returns stale", async () => {
    const caller = new AbortController();
    const reason = new Error("client left");
    const checkAdmission = async () => { caller.abort(reason); return false; };
    await expect(executor().execute({ ...request, checkAdmission, signal: caller.signal })).rejects.toBe(reason);
    expect(network).not.toHaveBeenCalled();
  });

  it.each(["UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UPSTREAM_DELIVERY_UNCONFIRMED"])("does not retry an ambiguous %s on any origin", async code => {
    network.mockRejectedValueOnce(Object.assign(new TypeError("fetch failed"), { cause: { code } }));
    const failed = executor().execute(request);
    await expect(failed).rejects.toMatchObject(code === "UND_ERR_HEADERS_TIMEOUT" ? { cause: { code } } : { code: "UPSTREAM_DELIVERY_UNCONFIRMED" });
    expect(network).toHaveBeenCalledOnce();
  });

  it.each(["minimax", "nvidia"])("does not repeat the configured header window on %s", async provider => {
    vi.useFakeTimers();
    const target = executor(provider);
    target.config.timeoutMs = 47;
    network.mockImplementationOnce((_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));
    const result = target.execute(request).catch(error => error);
    await vi.advanceTimersByTimeAsync(50);
    expect(await result).toMatchObject({ code: "UND_ERR_HEADERS_TIMEOUT", message: expect.stringContaining("47 ms") });
    expect(network).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("can use a pre-dispatch alternate without repeating a timed out TCP dial", async () => {
    network.mockRejectedValueOnce(Object.assign(new TypeError("dial"), { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } }));
    expect((await executor().execute(request)).response.ok).toBe(true);
    expect(network.mock.calls.map(([url]) => url)).toEqual(origins);
  });

  it.each([
    [429, { "retry-after": "5" }], [502, { "retry-after-ms": "350" }],
    [503, { "retry-after": "Tue, 01 Dec 2026 00:00:50 GMT" }], [504, { "retry-after": "0.1" }],
  ])("returns the original HTTP %i and its deadline rather than resending early", async (status, headers) => {
    const original = Response.json({ error: { message: "temporarily unavailable" } }, { status, headers });
    network.mockResolvedValueOnce(original);
    const result = await executor().execute(request);
    expect(result.response).toBe(original);
    expect(result.skipAccountRetry).toBe(true);
    expect(retryVetoed(original)).toBe(false);
    expect((await parseUpstreamError(original)).resetsAtMs).toBeGreaterThan(now);
    expect(network).toHaveBeenCalledOnce();
  });

  it.each([
    ["gemini", 503, "17s", 17000], ["antigravity", 503, "17s", 17000], ["antigravity", 429, "0.002s", 2],
  ])("defers a typed %s HTTP %i capacity window to routing", async (provider, status, delay, millis) => {
    const instance = provider === "antigravity" ? new AntigravityExecutor() : new DefaultExecutor(provider);
    instance.config = { ...instance.config, retry: { [status]: { attempts: 1, delayMs: 0 } } };
    const original = Response.json(rpc(status, delay), { status });
    network.mockResolvedValueOnce(original);
    const result = await instance.execute({ model: "gemini-3.8-flash", body: { contents: [{ role: "user", parts: [{ text: "fixture" }] }] },
      credentials: { apiKey: "fixture", accessToken: "fixture", projectId: "fixture-project" }, stream: true });
    expect(result.response).toBe(original);
    expect((await parseUpstreamError(result.response, instance)).resetsAtMs).toBe(now + millis);
    expect(network).toHaveBeenCalledOnce();
  });

  it.each([true, false])("keeps the Codex HTTP 503 deadline and correlation without leaking other headers (stream=%s)", async stream => {
    const instance = new CodexExecutor();
    instance.config = { ...instance.config, retry: { 503: { attempts: 1, delayMs: 0 } } };
    network.mockResolvedValueOnce(Response.json({ error: { message: "Service unavailable" } }, {
      status: 503, headers: { "retry-after": "7", "x-request-id": "req_codex", "set-cookie": "private", "x-private": "private" },
    }));
    const { response } = await instance.execute({ model: "gpt-5.5", stream, body: { input: "fixture" }, credentials: { accessToken: "fixture" } });
    const failure = await parseUpstreamError(response, instance);
    const result = createErrorResult(failure.statusCode, failure.message, failure.resetsAtMs, failure);
    expect(result.status).toBe(503);
    expect(result.response.headers.get("retry-after")).toBe("7");
    expect(result.response.headers.get("x-request-id")).toBe("req_codex");
    expect(JSON.stringify(Object.fromEntries(result.response.headers))).not.toContain("private");
    expect(network).toHaveBeenCalledOnce();
  });

  it.each([true, false])("fails a 200 HTML page before an Antigravity answer is committed (stream=%s)", async stream => {
    network.mockResolvedValueOnce(new Response("<html>private proxy diagnostic</html>", { headers: { "content-type": "text/html" } }));
    const instance = new AntigravityExecutor();
    const { response } = await instance.execute({ model: "gemini-3.8-flash", stream,
      body: { contents: [{ role: "user", parts: [{ text: "fixture" }] }] },
      credentials: { accessToken: "fixture", projectId: "fixture-project" } });
    const failure = await parseUpstreamError(response, instance);
    expect(failure).toMatchObject({ statusCode: 502, requestScoped: true, noReplay: true });
    expect(failure.message).not.toContain("private");
    expect(network).toHaveBeenCalledOnce();
  });

  it.each([
    ["HTTP success page", 200, "<html><body>private</body></html>", { "content-type": "text/html" }, 502],
    ["empty stream", 200, "", { "content-type": "text/event-stream", "content-length": "0" }, 502],
    ["no content", 204, null, {}, 502],
    ["partial content", 206, "data: [DONE]\n\n", { "content-type": "text/event-stream", "content-range": "bytes 0-13/500" }, 502],
    ["wrapped challenge", 503, JSON.stringify({ error: { message: "upstream error: <html><h1>Just a moment...</h1></html>" } }), {}, 503],
    ["proxy HTML", 503, "<!doctype html><html><title>Just a moment...</title><p>private</p></html>", {}, 503],
    ["challenge marker", 503, "retry", { "cf-mitigated": "challenge" }, 503],
    ["plain code", 503, "Error 1010", {}, 503],
    ["ordinary origin error", 520, "<html>Cloudflare connection error private</html>", { server: "cloudflare" }, 520],
  ])("rejects %s without committing or repeating inference", async (_kind, status, body, headers, expectedStatus) => {
    network.mockResolvedValueOnce(new Response(body, { status, headers }));
    const { response } = await executor().execute({ ...request, stream: true });
    expect(response.status).toBe(expectedStatus);
    const parsed = await parseUpstreamError(response);
    if (status === 503) expect(parsed).toMatchObject({ code: "upstream_request_blocked", requestScoped: true });
    else expect(parsed.code).not.toBe("upstream_request_blocked");
    expect(parsed[ACCESS_DECISION]).toBeUndefined();
    expect(JSON.stringify(parsed)).not.toContain("private");
    expect(retryVetoed(response)).toBe(true);
    expect(network).toHaveBeenCalledOnce();
  });

  it.each([
    { type: "message_start", message: { role: "assistant", usage: { input_tokens: 13, output_tokens: 0 } } },
    { type: "message", role: "assistant", content: [{ type: "text", text: "answer" }] },
    { type: "content_block_delta", delta: { text: "answer" } },
    { type: "response.output_text.delta", delta: "answer" },
    { type: "response.function_call_arguments.delta", delta: "{}" },
    { type: "response.reasoning_summary_text.delta", delta: "answer" },
    { type: "response.output_text.delta", delta: "", usage: { total_tokens: 7 } },
    { response: { object: "response", output_text: "answer" } },
  ])("retains actual generated work before status retries: %#", async work => {
    const original = Response.json({ ...work, error: { code: "server_error" } }, { status: 503 });
    network.mockResolvedValueOnce(original);
    expect((await executor().execute(request)).response).toBe(original);
    expect(network).toHaveBeenCalledOnce();
    expect(retryVetoed(original)).toBe(true);
    expect(await original.json()).toMatchObject(work);
  });

  it.each(["usage_acceptance_failed", "usage_accounting_uncertain", "upstream_delivery_unconfirmed", "upstream_outcome_unknown"])(
    "does not resend an explicit %s decision when an intermediary drops the veto header", async code => {
      const response = Response.json({ error: { code, message: "Service unavailable" } }, { status: 503 });
      network.mockResolvedValueOnce(response);
      expect((await executor().execute(request)).response).toBe(response);
      const diagnostic = await parseUpstreamError(response);
      expect(diagnostic.noReplay).toBe(true);
      expect(network).toHaveBeenCalledOnce();
    });

  it("does not treat a binary gateway failure as an ordinary transient rejection", async () => {
    const response = new Response(Uint8Array.of(0, 35, 13), { status: 503, headers: { "content-type": "application/octet-stream" } });
    network.mockResolvedValueOnce(response);
    expect((await executor().execute(request)).response).toBe(response);
    expect(await parseUpstreamError(response)).toMatchObject({ statusCode: 503, requestScoped: true, noReplay: true });
    expect(network).toHaveBeenCalledOnce();
  });

  it("still retries a genuine zero receipt without mining echoed user data or nested examples", async () => {
    const echo = { type: "message_start", message: { role: "assistant", usage: { input_tokens: 13, output_tokens: 0 } } };
    network.mockResolvedValueOnce(Response.json({ error: { code: "server_error", message: JSON.stringify(echo), input: echo, metadata: echo },
      usage: { input_tokens: 0, output_tokens: 0, cost: 0 } }, { status: 503 }));
    expect((await executor().execute(request)).response.status).toBe(200);
    expect(network).toHaveBeenCalledTimes(2);
  });

  it("bounds synchronous empty reads, relinquishes both branches and never resends", async () => {
    const cancel = vi.fn(() => new Promise(() => {}));
    let reads = 0;
    const stream = new ReadableStream({ pull(controller) { reads++; controller.enqueue(new Uint8Array()); }, cancel }, { highWaterMark: 0 });
    network.mockResolvedValueOnce(new Response(stream, { status: 503 }));
    const result = await executor().execute(request);
    const observed = vi.fn();
    await parseUpstreamError(result.response, null, observed);
    expect(observed).toHaveBeenCalledExactlyOnceWith(null, { complete: false, uncertain: true });
    expect(reads).toBeLessThan(3000);
    expect(cancel).toHaveBeenCalledOnce();
    expect(result.response.body.locked).toBe(false);
    expect(network).toHaveBeenCalledOnce();
  });
});

describe("retry deadline grammar and provenance", () => {
  it.each(["Tue, 01 Dec 2026 00:00:05 GMT", "Tuesday, 01-Dec-26 00:00:05 GMT", "Tue Dec  1 00:00:05 2026"])("reads %s as HTTP UTC", text => {
    expect(retryAfterDateMs(text)).toBe(now + 5000);
  });
  it.each(["Wed, 31 Feb 2027 00:00:30 GMT", "Thu, 01 Dec 2026 00:00:30 GMT", "2027-02-30T00:00:00Z", "2026-12-01T24:00:00Z", "5, 20", "1.5 seconds"])("does not roll an invalid date or delay forward: %s", value => {
    expect(retryAfterDateMs(value)).toBeNull();
  });
  it("does not turn a fractional timestamp followed by junk into a shorter UTC deadline", () => {
    expect(extractResetsAtMs(null, "Resets at 2026-12-01T00:00:10.123Zuntrusted")).toBeNull();
    expect(extractResetsAtMs(null, "Resets at 2026-12-01T00:00:10.123000001Z")).toBe(now + 10124);
  });
  it.each([
    [{ retryAfter: "2026-12-01T01:00:15.0015+01:00" }, 15002], [{ retryAfterMs: 1002 }, 1002], [{ retry_after_ms: 2250 }, 2250],
  ])("honors a complete MiniMax 429 reset %j before another POST", async (hint, millis) => {
    const error = { message: "Rate limit exceeded", ...hint };
    const original = Response.json({ error }, { status: 429 });
    network.mockResolvedValueOnce(original);
    const instance = executor("minimax");
    const result = await instance.execute(request);
    expect(result.response).toBe(original);
    expect(instance.parseError(original, JSON.stringify({ error })).resetsAtMs).toBe(now + millis);
    const parsed = await parseUpstreamError(original, instance);
    expect(parsed.resetsAtMs).toBe(now + millis);
    const failure = createErrorResult(parsed.statusCode, parsed.message, parsed.resetsAtMs, parsed);
    expect(failure.response.headers.get("retry-after")).toBe(String(Math.ceil(millis / 1000)));
    expect(network).toHaveBeenCalledOnce();
  });
  it("accepts the top-level compatible reset but never overwrites a typed Google decision", async () => {
    const body = { ...rpc(429, "6s"), retryAfterMs: 2000 };
    const parse = provider => parseUpstreamError(Response.json(body, { status: 429 }), { provider });
    expect((await parse("minimax")).resetsAtMs).toBe(now + 2000);
    expect((await parse("gemini")).resetsAtMs).toBe(now + 6000);
  });

  it.each([{ retryAfter: "2027-02-31T00:00:00Z" }, { retryAfterMs: now + 15000 }, { retryAfterMs: "100" },
    { input: { retryAfterMs: 12000 } }, { param: "input", retryAfterMs: 12000 }])("ignores unsupported or echoed deadlines: %j", async hint => {
    expect((await parseUpstreamError(Response.json({ error: { message: "invalid", ...hint } }, { status: 429 }))).resetsAtMs).toBeFalsy();
  });
});

describe("safe transport diagnostics", () => {
  it("retains the transport code, not the raw cause or proxy credentials", () => {
    const error = Object.assign(new Error("fetch failed; cookie: session=private-cookie"), {
      cause: { code: "ECONNRESET", message: "private-route 127.0.0.1:1234" },
    });
    const text = formatProviderError(error, "fixture", "model", 502);
    expect(text).toContain("ECONNRESET");
    expect(text).not.toMatch(/private|127\.0\.0\.1/);
  });
  it("keeps usage separate from an invalid large diagnostic instead of parsing a valid-looking prefix", async () => {
    const observed = vi.fn();
    const error = { message: "private-prefix", code: "account_suspended" };
    const upstream = new Response(JSON.stringify({ error, usage: { total_tokens: 12 } }).padEnd(8192) + "extra", { status: 403 });
    const failure = await parseUpstreamError(upstream, { provider: "fixture", parseError: (_r, text) => JSON.parse(text).error }, observed);
    expect(failure[ACCESS_DECISION]).toBeUndefined();
    expect(JSON.stringify(failure)).not.toContain("private-prefix");
    expect(extractUsage(observed.mock.calls[0][0])).toBeNull();
    expect(observed.mock.calls[0][1].uncertain).toBe(true);
  });
});
