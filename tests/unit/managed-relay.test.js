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
const { authHeader, healthHeader, targetHeader, pathHeader } = MANAGED_RELAY;

function makeRelay(platform, fetch) {
  const config = prepareManagedRelay(provider);
  const source = managedRelaySource(platform, config);
  let handler;
  const exports = {};
  const bindings = {
    Response, URL, Headers, AbortSignal, TransformStream, TextEncoder, crypto, fetch, exports,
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
      expect(init.redirect).toBe("error");
      expect(await new Response(init.body).text()).toBe("synthetic upload");
      return new Response("synthetic response", { status: 200 });
    });
    const { source, token, handler } = makeRelay(platform, fetch);
    expect(source).not.toContain(token);

    const health = await handler(relayRequest({ [authHeader]: token, [healthHeader]: "1" }));
    expect(health.status).toBe(204);
    expect((await handler(relayRequest({}))).status).toBe(401);
    expect((await handler(relayRequest({ [authHeader]: token, [targetHeader]: "https://second-provider.example" }))).status).toBe(403);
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

  function deploy(overrides = {}) {
    return deployCloudflare(new Request("http://localhost/api/proxy-pools/cloudflare-deploy", {
      method: "POST",
      body: JSON.stringify({ accountId, apiToken, projectName: "relay-fixture", allowedOrigins: provider, ...overrides }),
    }));
  }

  it("serializes matched multipart metadata and Worker code before dispatch", async () => {
    createPool.mockClear();
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(Response.json({ result: { subdomain: "account-example" } }));
    vi.stubGlobal("fetch", fetch);
    try {
      const result = await deploy();
      expect(result.status).toBe(201);
      expect(await result.json()).toMatchObject({
        proxyPool: { managedRelay: true, allowedOrigins: [provider] },
        deployUrl: "https://relay-fixture.account-example.workers.dev",
      });
      const [url, options] = fetch.mock.calls[0];
      expect(url).toBe(`https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/relay-fixture`);
      expect(options.method).toBe("PUT");
      expect(options.headers["Content-Type"]).toMatch(/^multipart\/form-data; boundary=/);
      expect(options.headers.Authorization).toBe(`Bearer ${apiToken}`);
      const form = await new MultipartResponse(options.body, { headers: options.headers }).formData();
      const metadata = form.get("metadata");
      expect(metadata.type.split(";")[0]).toBe("application/json");
      expect(JSON.parse(await metadata.text()).main_module).toBe("index.js");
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

  it("does not activate a stored pool if Cloudflare cannot enable the Worker", async () => {
    createPool.mockClear();
    const fetch = vi.fn()
      .mockResolvedValueOnce(Response.json({ success: true }))
      .mockResolvedValueOnce(Response.json({ errors: [{ message: apiToken }] }, { status: 403 }));
    vi.stubGlobal("fetch", fetch);
    try {
      const result = await deploy();
      expect(result.status).toBe(403);
      expect(await result.text()).not.toContain(apiToken);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(createPool).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });
});
