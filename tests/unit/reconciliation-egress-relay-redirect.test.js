import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import { MANAGED_RELAY, withManagedRelayToken } from "../../open-sse/config/managedRelay.js";

const nativeFetch = globalThis.fetch;
const target = "https://gemini-upstream.invalid/v1beta/models/fixture:generateContent";
const apiKey = "offline-relay-google-key";
const body = JSON.stringify({ contents: [{ parts: [{ text: "offline relay credential body" }] }] });
const proxyEnvKeys = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy", "NO_PROXY", "no_proxy"];
let proxyAwareFetch, patchedFetch;
let servers = [], sockets = new Set();

beforeAll(async () => {
  // Keep native HTTP sockets real, but forbid accidental live-provider access.
  globalThis.fetch = (url, options) => {
    if (new URL(url).hostname !== "127.0.0.1") throw new Error("Offline relay fixture forbids external transport");
    return nativeFetch(url, options);
  };
  ({ proxyAwareFetch, default: patchedFetch } = await import("../../open-sse/utils/proxyFetch.js"));
});

beforeEach(() => {
  for (const key of proxyEnvKeys) vi.stubEnv(key, "");
  globalThis.fetch = patchedFetch;
});

afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
  servers = [];
  sockets = new Set();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

afterAll(() => { globalThis.fetch = nativeFetch; });

async function listen(handler) {
  const server = http.createServer(handler);
  servers.push(server);
  server.on("connection", socket => {
    sockets.add(socket);
    socket.on("error", () => {});
    socket.once("close", () => sockets.delete(socket));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

async function record(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return { method: request.method, key: request.headers["x-goog-api-key"], body: Buffer.concat(chunks).toString(),
    target: request.headers["x-relay-target"], path: request.headers["x-relay-path"] };
}

function options(extra = {}) {
  return { method: "POST", headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
    body, signal: AbortSignal.timeout(2000), ...extra };
}

async function outcome(promise) {
  return promise.then(async response => ({ text: await response.text() }), error => ({ error }));
}

async function promptly(promise) {
  let timer;
  try {
    return await Promise.race([promise, new Promise(resolve => { timer = setTimeout(() => resolve("still pending"), 500); })]);
  } finally {
    clearTimeout(timer);
  }
}

describe.each([303, 307])("selected relay HTTP %s redirects cannot escape egress", status => {
  it.each([
    [false, undefined], [true, undefined], [false, "follow"], [true, "follow"],
  ])("rejects before any destination request (strict=%s, caller redirect=%s)", async (strictProxy, redirect) => {
    const destinationRequests = [];
    const relayRequests = [];
    const privateBytes = "offline local resource must not reach the caller";
    const destination = await listen(async (request, response) => {
      destinationRequests.push(await record(request));
      response.end(privateBytes);
    });
    const relay = await listen(async (request, response) => {
      relayRequests.push(await record(request));
      response.writeHead(status, { location: `${destination}/private-resource?key=offline-location-secret` });
      response.end();
    });
    const logs = ["warn", "error", "debug"].map(level => vi.spyOn(console, level).mockImplementation(() => {}));
    const result = await outcome(proxyAwareFetch(target, options(redirect ? { redirect } : {}), {
      vercelRelayUrl: relay, strictProxy,
    }));
    expect(destinationRequests, "a relay Location must never receive a direct request or provider key").toEqual([]);
    expect(relayRequests).toEqual([{ method: "POST", key: apiKey, body, target: "https://gemini-upstream.invalid",
      path: "/v1beta/models/fixture:generateContent" }]);
    expect(result.error).toBeInstanceOf(Error);
    expect(result.text).toBeUndefined();
    expect(result.error.cause).toBeUndefined();
    const diagnostic = [String(result.error), ...logs.flatMap(log => log.mock.calls.flat().map(String))].join(" ");
    expect(diagnostic).not.toMatch(/offline-relay-google-key|offline-location-secret|offline relay credential body|private-resource/);
    if (strictProxy) expect(result.error.message).toContain("strictProxy=true");
  });
});

describe("relay redirect refusal preserves transport behavior", () => {
  it.each([
    ["POST", false, "delivery-unconfirmed"],
    ["GET", true, "delivery-unconfirmed"],
    ["POST", true, null],
  ])("preserves ordinary 502s (method=%s, managed=%s, marker=%s)", async (method, managed, marker) => {
    const relay = "https://relay.fixture.invalid/";
    globalThis.fetch = vi.fn(async (url, init) => {
      expect(url).toBe(relay);
      expect(init.headers.has(MANAGED_RELAY.failureHeader)).toBe(false);
      return new Response("upstream failure", { status: 502, headers: marker ? { [MANAGED_RELAY.failureHeader]: marker } : {} });
    });
    const response = await proxyAwareFetch(target, { method, headers: { [MANAGED_RELAY.failureHeader]: "caller-marker" } }, {
      vercelRelayUrl: managed ? withManagedRelayToken(relay, "ab".repeat(32)) : relay,
    });
    expect(response.status).toBe(502);
    expect(await response.text()).toBe("upstream failure");
  });

  it.each([
    [true, 403, undefined],
    [true, 403, "unrecognized-error"],
    [true, 403, "relay-authentication"],
    [true, 401, "destination-not-allowed"],
    [false, 403, "destination-not-allowed"],
    [false, 401, "relay-authentication"],
  ])("preserves unverified denials (managed=%s, status=%s, marker=%s)", async (managed, status, marker) => {
    const relay = "https://relay.fixture.invalid/";
    const body = JSON.stringify({ error: "Relay destination is not allowed" });
    globalThis.fetch = vi.fn(async () => new Response(body, {
      status, headers: marker ? { [MANAGED_RELAY.failureHeader]: marker } : {},
    }));
    const response = await proxyAwareFetch(target, { method: "POST" }, {
      vercelRelayUrl: managed ? withManagedRelayToken(relay, "ab".repeat(32)) : relay,
    });
    expect(response.status).toBe(status);
    expect(await response.text()).toBe(body);
    expect(globalThis.fetch).toHaveBeenCalledOnce();
  });

  it("inherits the original Request body when RequestInit.body is null", async () => {
    const calls = [];
    const relay = await listen(async (request, response) => {
      calls.push(await record(request));
      response.end("accepted");
    });
    const request = new Request(target, { method: "POST", headers: { "x-goog-api-key": apiKey }, body });
    const response = await proxyAwareFetch(request, { body: null }, { vercelRelayUrl: relay });
    expect(await response.text()).toBe("accepted");
    expect(calls).toEqual([{ method: "POST", key: apiKey, body, target: "https://gemini-upstream.invalid",
      path: "/v1beta/models/fixture:generateContent" }]);
  });

  it.each([false, true])("preserves a Request upload and applies RequestInit overrides (override=%s)", async override => {
    const calls = [];
    const relay = await listen(async (request, response) => {
      calls.push({ ...await record(request), host: request.headers.host, proxyAuth: request.headers["proxy-authorization"] });
      response.end("accepted");
    });
    const headers = key => ({
      "x-goog-api-key": key, "host": "other-tenant.invalid", "proxy-authorization": "Basic proxy-fixture",
    });
    const request = new Request(target, { method: "POST", headers: headers(apiKey), body });
    const init = override ? { method: "PUT", headers: headers("replacement-key"), body: "replacement-body" } : {};
    const result = await proxyAwareFetch(request, init, { vercelRelayUrl: relay, strictProxy: true });
    expect(await result.text()).toBe("accepted");
    expect(calls).toEqual([{
      method: override ? "PUT" : "POST", body: override ? "replacement-body" : body,
      key: override ? "replacement-key" : apiKey, host: new URL(relay).host, proxyAuth: undefined,
      target: "https://gemini-upstream.invalid", path: "/v1beta/models/fixture:generateContent",
    }]);
  });

  it("preserves a Request's cancellation through the account transport and closes its relay stream", async () => {
    const { createAccountTransport } = await import("../../open-sse/utils/accountTransport.js");
    let release;
    const closed = new Promise(resolve => { release = resolve; });
    const relay = await listen((_request, response) => {
      response.once("close", () => release(true));
      response.write("streaming bytes");
    });
    const caller = new AbortController();
    const transport = createAccountTransport(null, {
      signal: AbortSignal.timeout(2000), proxyOptions: { vercelRelayUrl: relay },
    });
    const request = new Request(target, { signal: caller.signal });
    const response = await transport.fetch(request);
    const reading = response.text().then(() => "ended", () => "cancelled");
    caller.abort(new Error("cancel synthetic Request"));
    expect(await promptly(reading)).toBe("cancelled");
    expect(await promptly(closed)).toBe(true);
  });

  it("does not dispatch an aborted Request unless the caller supplies a replacement signal", async () => {
    let requests = 0;
    const relay = await listen((_request, response) => { requests++; response.end("accepted"); });
    const reason = new Error("cancelled before relay dispatch");
    const request = new Request(target, { signal: AbortSignal.abort(reason) });
    const policy = { vercelRelayUrl: relay, strictProxy: true };
    await expect(proxyAwareFetch(request, {}, policy)).rejects.toBe(reason);
    expect(requests).toBe(0);
    const response = await proxyAwareFetch(request, { signal: AbortSignal.timeout(2000) }, policy);
    expect(await response.text()).toBe("accepted");
    expect(requests).toBe(1);
  });

  it("retains successful non-redirecting relay requests and native credential headers", async () => {
    const requests = [];
    const relay = await listen(async (request, response) => {
      requests.push(await record(request));
      response.end("healthy relay fixture");
    });
    const response = await proxyAwareFetch(target, options({ redirect: "follow" }), { vercelRelayUrl: relay, strictProxy: true });
    expect(await response.text()).toBe("healthy relay fixture");
    expect(requests).toEqual([{ method: "POST", key: apiKey, body, target: "https://gemini-upstream.invalid",
      path: "/v1beta/models/fixture:generateContent" }]);
  });

  it("keeps caller cancellation attached after relay response headers", async () => {
    let closed;
    const upstreamClosed = new Promise(resolve => { closed = resolve; });
    const relay = await listen(async (request, response) => {
      await record(request);
      response.once("close", () => closed(true));
      response.writeHead(200, { "content-type": "text/plain" });
      response.write("offline unfinished response");
    });
    const caller = new AbortController();
    const reason = new Error("ordinary relay caller cancellation");
    const response = await proxyAwareFetch(target, options({ signal: AbortSignal.any([caller.signal, AbortSignal.timeout(2000)]) }), {
      vercelRelayUrl: relay, strictProxy: true,
    });
    expect(response.status).toBe(200);
    const reading = response.text().then(text => ({ text }), error => ({ error }));
    caller.abort(reason);
    const result = await promptly(reading);
    expect(result.error).toBeInstanceOf(Error);
    expect(await promptly(upstreamClosed)).toBe(true);
  });

  it.each([false, true])("keeps explicit relay no_proxy semantics (strict=%s)", async strictProxy => {
    const destinationRequests = [];
    let relayRequests = 0;
    const destination = await listen(async (request, response) => {
      destinationRequests.push(await record(request));
      response.end("explicit exclusion fixture");
    });
    const relay = await listen((_request, response) => { relayRequests++; response.end("unexpected relay request"); });
    const result = await outcome(proxyAwareFetch(`${destination}/excluded`, options(), {
      vercelRelayUrl: relay, connectionNoProxy: "127.0.0.1", strictProxy,
    }));
    expect(relayRequests).toBe(0);
    if (strictProxy) {
      expect(result.error?.message).toContain("strictProxy=true");
      expect(destinationRequests).toEqual([]);
    } else {
      expect(result.text).toBe("explicit exclusion fixture");
      expect(destinationRequests).toEqual([{ method: "POST", key: apiKey, body, target: undefined, path: undefined }]);
    }
  });
});
