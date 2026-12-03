import { runInNewContext } from "node:vm";
import { describe, expect, it, vi } from "vitest";
import { Response as MultipartResponse } from "undici/index.js";
import { MANAGED_RELAY, withManagedRelayToken } from "../../open-sse/config/managedRelay.js";
import { getRefreshProxyKey } from "../../open-sse/services/tokenRefresh/dedup.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { managedRelaySource, prepareManagedRelay, publicProxyPool } from "../../src/lib/network/managedRelayDeployment.js";
import { POST as deployCloudflare } from "../../src/app/api/proxy-pools/cloudflare-deploy/route.js";

const createPool = vi.hoisted(() => vi.fn(async pool => pool));
vi.mock("@/models", () => ({ createProxyPool: createPool }));

const provider = "https://provider.example";
const { authHeader, healthHeader, targetHeader, pathHeader, failureHeader } = MANAGED_RELAY;

function makeRelay(platform, fetch, globals = {}) {
  const config = prepareManagedRelay(provider);
  const source = managedRelaySource(platform, config);
  let handler;
  const exports = {};
  const bindings = {
    Response, URL, Headers, AbortController, AbortSignal, TransformStream, TextEncoder, crypto, fetch, exports,
    setTimeout, clearTimeout, ...globals,
    Deno: { serve: (relay) => { handler = relay; } },
  };
  const script = source.replace(/export const config = \{[^}]+\};/, "").replace("export default", "exports.default =");
  runInNewContext(script, bindings);
  return { source, token: config.token, handler: handler ?? exports.default?.fetch ?? exports.default };
}

function relayRequest(headers, init = {}) {
  return new Request("https://relay.example", {
    ...init,
    headers: { [targetHeader]: provider, [pathHeader]: "/v1/models", ...headers },
  });
}

describe("generated managed relay", () => {
  it.each(["vercel", "cloudflare", "deno"])("requires authentication and allows an authorized %s request", async (platform) => {
    const fetch = vi.fn(async (_url, init) => {
      expect(init.headers.get(authHeader)).toBeNull();
      expect(init.headers.get(targetHeader)).toBeNull();
      expect(init.headers.get("authorization")).toBe("Bearer upstream-fixture");
      expect(init.redirect).toBe("manual");
      expect(await new Response(init.body).text()).toBe("synthetic upload");
      return new Response("synthetic response", { status: 200 });
    });
    const { source, token, handler } = makeRelay(platform, fetch);
    expect(source).not.toContain(token);

    const health = await handler(relayRequest({ [authHeader]: token, [healthHeader]: "1" }));
    expect(health.status).toBe(204);
    const unauthorized = await handler(relayRequest({}));
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get(failureHeader)).toBe("relay-authentication");
    const disallowed = await handler(relayRequest({ [authHeader]: token, [targetHeader]: "https://second-provider.example" }));
    expect(disallowed.status).toBe(403);
    expect(disallowed.headers.get(failureHeader)).toBe("destination-not-allowed");
    expect((await handler(relayRequest({
      [authHeader]: token,
      "content-length": String(MANAGED_RELAY.requestMaxBytes + 1),
    }))).status).toBe(413);
    expect(fetch).not.toHaveBeenCalled();

    const upstream = await handler(relayRequest({
      [authHeader]: token, authorization: "Bearer upstream-fixture",
    }, { method: "POST", body: "synthetic upload" }));
    expect(fetch.mock.calls[0][0].href).toBe(`${provider}/v1/models`);
    expect(upstream.headers.get("cache-control")).toBe("no-store");
    expect(await upstream.text()).toBe("synthetic response");
  });

  it.each(["vercel", "cloudflare", "deno"])("passes a provider 429 through %s and strips hop-by-hop headers", async (platform) => {
    const fetch = vi.fn(async (_url, { headers }) => {
      for (const name of ["x-internal-hop", "proxy-authorization", "keep-alive", "te", "connection", failureHeader]) {
        expect(headers.has(name)).toBe(false);
      }
      expect(headers.get("authorization")).toBe("Bearer provider-fixture");
      return new Response("quota reached", {
        status: 429, statusText: "Too Many Requests",
        headers: {
          connection: "X-Backend-Hop, invalid name", "x-backend-hop": "private", "retry-after": "61",
          [authHeader]: "relay-only", [failureHeader]: "redirect-refused", "proxy-authenticate": "private", "x-request-id": "request-1",
        },
      });
    });
    const { handler, token } = makeRelay(platform, fetch);
    const result = await handler(relayRequest({
      [authHeader]: token, "x-internal-hop": "private", "keep-alive": "timeout=30", te: "trailers",
      connection: "X-Internal-Hop, invalid name", "proxy-authorization": "private",
      authorization: "Bearer provider-fixture", [failureHeader]: "delivery-unconfirmed",
    }));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result.status).toBe(429);
    expect(result.statusText).toBe("Too Many Requests");
    expect(result.headers.get("retry-after")).toBe("61");
    expect(result.headers.get("x-request-id")).toBe("request-1");
    for (const name of ["connection", "x-backend-hop", "proxy-authenticate", authHeader, failureHeader]) {
      expect(result.headers.has(name)).toBe(false);
    }
    expect(await result.text()).toBe("quota reached");
  });

  it.each([301, 302, 303, 307, 308])("discards a %i redirect and closes its stream", async (status) => {
    const cancel = vi.fn();
    const fetch = vi.fn(async (_url, init) => {
      expect(init.redirect).toBe("manual");
      return new Response(new ReadableStream({ cancel }), {
        status, headers: { location: "https://second-provider.example/" },
      });
    });
    const { handler, token } = makeRelay("cloudflare", fetch);
    const result = await handler(relayRequest({ [authHeader]: token }));
    expect(result.status).toBe(502);
    expect(result.headers.has("location")).toBe(false);
    expect(result.headers.get(failureHeader)).toBe("redirect-refused");
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each(["vercel", "cloudflare"])("keeps the %s deployment credentials at the relay", async (platform) => {
    const secretHeaders = platform === "vercel" ? ["x-vercel-oidc-token", "x-vercel-protection-bypass"] : ["cf-access-jwt-assertion"];
    const fetch = vi.fn(async (_url, { headers }) => {
      for (const name of secretHeaders) expect(headers.has(name)).toBe(false);
      expect(headers.get("cookie")).toBe("provider=session");
      expect(headers.get("x-api-key")).toBe("provider-key");
      expect(headers.get("signature")).toBe("provider-signature");
      return new Response(null);
    });
    const { handler, token } = makeRelay(platform, fetch);
    const response = await handler(relayRequest({
      ...Object.fromEntries(secretHeaders.map(name => [name, "hosting-token"])),
      [authHeader]: token, "x-api-key": "provider-key", signature: "provider-signature",
      cookie: platform === "cloudflare" ? "CF_Authorization=private; provider=session" : "provider=session",
    }));
    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each(["vercel", "deno"])("removes encoded representation metadata from a decoded %s body", async (platform) => {
    const fetch = vi.fn(async () => new Response("decoded provider payload", { headers: {
      "content-encoding": "gzip", "content-length": "41", etag: '"encoded"',
      "content-digest": "sha-256=:fixture:", "content-type": "application/octet-stream",
    } }));
    const { handler, token } = makeRelay(platform, fetch);
    const response = await handler(relayRequest({ [authHeader]: token, "accept-encoding": "gzip" }));
    for (const name of ["content-length", "content-encoding", "content-digest"]) expect(response.headers.has(name)).toBe(false);
    expect(response.headers.get("etag")).toBe('W/"encoded"');
    expect(response.headers.get("content-type")).toBe("application/octet-stream");
    expect(await response.text()).toBe("decoded provider payload");
  });

  it("retains the original wire body on Workers and raw Deno range requests", async () => {
    const bytes = new Uint8Array([0x1f, 0x8b]);
    for (const platform of ["cloudflare", "deno"]) {
      const fetch = vi.fn(async () => new Response(bytes, { status: 206, headers: {
        "content-range": "bytes 0-1/141", "content-encoding": "gzip", "content-length": "2",
      } }));
      const { handler, token } = makeRelay(platform, fetch);
      const response = await handler(relayRequest({ [authHeader]: token, range: "bytes=0-1" }));
      expect(response.status).toBe(206);
      expect(response.headers.get("content-range")).toBe("bytes 0-1/141");
      expect(response.headers.get("content-length")).toBe("2");
      expect(response.headers.get("content-encoding")).toBe("gzip");
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
    }
  });

  it("requests identity bytes for Vercel ranges and refuses a decoded partial representation", async () => {
    const cancel = vi.fn();
    const fetch = vi.fn(async (_url, { headers }) => {
      expect(headers.get("range")).toBe("bytes=0-9");
      expect(headers.get("accept-encoding")).toBe("identity");
      return new Response(new ReadableStream({ cancel }), { status: 206, headers: {
        "content-encoding": "br", "content-range": "bytes 0-9/141",
      } });
    });
    const { handler, token } = makeRelay("vercel", fetch);
    const response = await handler(relayRequest({ [authHeader]: token, range: "bytes=0-9", "accept-encoding": "br" }));
    expect(response.status).toBe(502);
    expect(cancel).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
  });

  it.each(["GET", "POST"])("identifies the uncertain delivery of a dispatched %s", async (method) => {
    const fetch = vi.fn(async () => { throw new Error("socket closed"); });
    const { handler, token } = makeRelay("deno", fetch);
    const result = await handler(relayRequest({ [authHeader]: token }, { method }));
    expect(result.status).toBe(502);
    expect(result.headers.get(failureHeader)).toBe(method === "POST" ? "delivery-unconfirmed" : null);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("keeps a real provider 502 distinct from an uncertain proxy delivery", async () => {
    const fetch = vi.fn(async () => new Response("provider error", {
      status: 502, headers: { [failureHeader]: "delivery-unconfirmed" },
    }));
    const { handler, token } = makeRelay("deno", fetch);
    const result = await handler(relayRequest({ [authHeader]: token }, { method: "POST" }));
    expect(result.status).toBe(502);
    expect(result.headers.has(failureHeader)).toBe(false);
    expect(await result.text()).toBe("provider error");
  });

  it("streams the first event before upstream finishes and cancels an abandoned response", async () => {
    const cancel = vi.fn();
    const clear = vi.fn();
    const chunk = new TextEncoder().encode("data: first\n\n");
    const fetch = vi.fn(async () => new Response(new ReadableStream({
      start(controller) { controller.enqueue(chunk); },
      cancel,
    }), { headers: { "content-type": "text/event-stream" } }));
    const { handler, token } = makeRelay("deno", fetch, { setTimeout: () => 1, clearTimeout: clear });
    const result = await handler(relayRequest({ [authHeader]: token }));
    const reader = result.body.getReader();
    expect((await reader.read()).value).toEqual(chunk);
    expect(clear).not.toHaveBeenCalled();
    await reader.cancel("client closed");
    await vi.waitFor(() => expect(clear).toHaveBeenCalledWith(1));
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each(["client", "deadline"])("cancels the in-flight fetch on %s abort", async (cause) => {
    const start = Promise.withResolvers();
    const fetch = vi.fn((_url, { signal }) => new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      start.resolve();
    }));
    const clear = vi.fn();
    const timer = vi.fn(() => 1);
    const { handler, token } = makeRelay("vercel", fetch, { setTimeout: timer, clearTimeout: clear });
    const client = new AbortController();
    const response = handler(relayRequest({ [authHeader]: token }, { signal: client.signal }));
    await start.promise;
    if (cause === "client") client.abort();
    else timer.mock.calls[0][0]();
    expect(timer.mock.calls[0][1]).toBe(MANAGED_RELAY.timeoutMs);
    expect((await response).status).toBe(cause === "client" ? 499 : 504);
    expect(clear).toHaveBeenCalledWith(1);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("enforces the deadline while the client is reading a stalled provider stream", async () => {
    const cancel = vi.fn();
    const timer = vi.fn(() => 1);
    const clear = vi.fn();
    const fetch = vi.fn(async () => new Response(new ReadableStream({ cancel })));
    const { handler, token } = makeRelay("vercel", fetch, { setTimeout: timer, clearTimeout: clear });
    const result = await handler(relayRequest({ [authHeader]: token }));
    const read = result.body.getReader().read();
    timer.mock.calls[0][0]();
    await expect(read).rejects.toThrow();
    await vi.waitFor(() => expect(clear).toHaveBeenCalledOnce());
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("caps chunked uploads whose size is unknown until the stream is read", async () => {
    const chunk = new Uint8Array(1024 * 1024);
    const cancel = vi.fn();
    const upload = new ReadableStream({ pull(controller) { controller.enqueue(chunk); }, cancel });
    let forwarded = 0;
    const fetch = vi.fn(async (_url, { body }) => {
      for await (const bytes of body) forwarded += bytes.byteLength;
      return new Response(null);
    });
    const { handler, token } = makeRelay("cloudflare", fetch);
    const response = await handler(relayRequest({ [authHeader]: token }, { body: upload, method: "POST", duplex: "half" }));
    expect(response.status).toBe(413);
    expect(forwarded).toBe(MANAGED_RELAY.requestMaxBytes);
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
  });

  it("restricts deployment to explicit normalized HTTPS origins", () => {
    expect(prepareManagedRelay(["https://PROVIDER.EXAMPLE/", provider]).allowedOrigins).toEqual([provider]);
    for (const input of ["", "http://provider.example", "https://127.0.0.1", "https://provider.example/v1", "https://provider.example:8443"]) {
      expect(prepareManagedRelay(input)).toHaveProperty("error");
    }
    expect(publicProxyPool({ proxyUrl: "https://relay.example", relayToken: "private fixture" })).toEqual({
      proxyUrl: "https://relay.example", managedRelay: true,
    });
  });

  it.each([201, 204, 205, 304])("retains upstream status %i with a null body", async (status) => {
    const fetch = vi.fn(async () => new Response(null, { status }));
    const { token, handler } = makeRelay("vercel", fetch);
    const result = await handler(relayRequest({ [authHeader]: token }));
    expect(result.status).toBe(status);
    expect(result.body).toBeNull();
  });

  it("sends the token only as a relay header and keeps the upstream auth header", async () => {
    const fetch = vi.fn(async () => new Response("relay response"));
    const { token } = prepareManagedRelay(provider);
    const targetProxy = { vercelRelayUrl: withManagedRelayToken("https://relay.example", token) };
    const otherToken = prepareManagedRelay(provider).token;
    expect(getRefreshProxyKey(targetProxy)).not.toContain(token);
    expect(getRefreshProxyKey(targetProxy)).not.toBe(getRefreshProxyKey({
      vercelRelayUrl: withManagedRelayToken("https://relay.example", otherToken),
    }));
    vi.stubGlobal("fetch", fetch);
    try {
      const result = await proxyAwareFetch(`${provider}/v1/models?mode=fixture`, {
        headers: { authorization: "Bearer upstream-fixture", [authHeader]: "caller value", [healthHeader]: "1" },
      }, targetProxy);
      expect(await result.text()).toBe("relay response");
      const [url, init] = fetch.mock.calls[0];
      expect(url).toBe("https://relay.example/");
      expect(init.headers.get(authHeader)).toBe(token);
      expect(init.headers.get(healthHeader)).toBeNull();
      expect(init.headers.get("authorization")).toBe("Bearer upstream-fixture");
      expect(init.headers.get(targetHeader)).toBe(provider);
      expect(init.headers.get(pathHeader)).toBe("/v1/models?mode=fixture");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("Cloudflare managed Worker deployment", () => {
  const accountId = "a".repeat(32);
  const apiToken = "synthetic-cloudflare-api-token";
  const accountDomain = { result: { subdomain: "account-example" } };

  function deploy(overrides = {}) {
    return deployCloudflare(new Request("http://localhost/api/proxy-pools/cloudflare-deploy", {
      method: "POST",
      body: JSON.stringify({ accountId, apiToken, projectName: "relay-fixture", allowedOrigins: provider, ...overrides }),
    }));
  }

  it("serializes matched multipart metadata and Worker code before dispatch", async () => {
    createPool.mockClear();
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json(accountDomain))
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(Response.json({ success: true }));
    vi.stubGlobal("fetch", fetch);
    try {
      const result = await deploy();
      expect(result.status).toBe(201);
      expect(await result.json()).toMatchObject({
        proxyPool: { managedRelay: true, allowedOrigins: [provider] },
        deployUrl: "https://relay-fixture.account-example.workers.dev",
      });
      expect(fetch.mock.calls[0][0]).toBe(`https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/subdomain`);
      const [url, options] = fetch.mock.calls[1];
      expect(url).toBe(`https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/relay-fixture`);
      expect(options.method).toBe("PUT");
      expect(options.headers["Content-Type"]).toMatch(/^multipart\/form-data; boundary=/);
      expect(options.headers.Authorization).toBe(`Bearer ${apiToken}`);
      const form = await new MultipartResponse(options.body, { headers: options.headers }).formData();
      const metadata = form.get("metadata");
      expect(metadata.type.split(";")[0]).toBe("application/json");
      expect(JSON.parse(await metadata.text())).toMatchObject({
        main_module: "index.js", compatibility_date: "2026-11-17",
      });
      const worker = form.get("index.js");
      expect(worker.name).toBe("index.js");
      expect(worker.type.split(";")[0]).toBe("application/javascript+module");
      const script = await worker.text();
      expect(script).toContain(provider);
      expect(script).not.toContain(createPool.mock.calls[0][0].relayToken);
      expect(script).not.toContain(apiToken);
      expect(fetch.mock.calls.every(([, init]) => init.redirect === "error" && init.signal instanceof AbortSignal)).toBe(true);
    } finally { vi.unstubAllGlobals(); }
  });

  it.each([403, 503])("returns HTTP %i from the subdomain preflight without uploading a Worker", async (status) => {
    createPool.mockClear();
    const fetch = vi.fn().mockResolvedValueOnce(Response.json({ errors: [{ message: apiToken }] }, { status }));
    vi.stubGlobal("fetch", fetch);
    try {
      const result = await deploy();
      expect(result.status).toBe(status);
      expect(await result.text()).not.toContain(apiToken);
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(createPool).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });

  it("does not activate a stored pool if Cloudflare cannot enable the Worker", async () => {
    createPool.mockClear();
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json(accountDomain))
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(Response.json({ errors: [{ message: apiToken }] }, { status: 403 }));
    vi.stubGlobal("fetch", fetch);
    try {
      const result = await deploy();
      expect(result.status).toBe(403);
      expect(await result.text()).not.toContain(apiToken);
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(createPool).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
});
