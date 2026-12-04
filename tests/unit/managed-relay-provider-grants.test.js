import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MANAGED_RELAY, ManagedRelayConfigurationError, unwrapManagedRelay, withManagedRelayToken } from "../../open-sse/config/managedRelay.js";
import * as providerCatalog from "../../open-sse/config/providerRelayOrigins.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { createProviderRelayGrant } from "../../open-sse/utils/providerRelayGrant.js";
import { managedRelaySource, prepareManagedRelay } from "../../src/lib/network/managedRelayDeployment.js";

const relayUrl = "https://relay.example";
const builtin = "https://api.openai.com";
const extra = "https://operator.example";
const { authHeader, healthHeader, targetHeader, pathHeader, grantHeader, failureHeader } = MANAGED_RELAY;

function deployment(platform = "cloudflare", extras = [extra]) {
  const config = prepareManagedRelay(extras, "providers");
  const descriptor = withManagedRelayToken(relayUrl, config.token, { originMode: "providers", allowedOrigins: extras });
  const relay = unwrapManagedRelay(descriptor);
  const source = managedRelaySource(platform, config);
  const fetch = vi.fn(() => new Response("upstream refused", { status: 403, headers: { [grantHeader]: "upstream-value" } }));
  let handler;
  const bindings = {
    exports: {}, URL, Headers, Response, crypto, Date, AbortSignal, AbortController, TextEncoder, TransformStream,
    fetch, setTimeout, clearTimeout, Deno: { serve(fn) { handler = fn; } },
  };
  runInNewContext(source.replace(/export const config = \{[^}]+\};/, "").replace("export default", "exports.default ="), bindings);
  handler ??= bindings.exports.default?.fetch ?? bindings.exports.default;
  return { config, descriptor, relay, source, fetch, handler };
}

function request(relay, target, path, grant, method = "GET") {
  const headers = { [authHeader]: relay.token, [targetHeader]: target, [pathHeader]: path };
  if (grant) headers[grantHeader] = grant;
  return new Request(relayUrl, { method, headers });
}

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("managed provider origin authorization", () => {
  it.each(["cloudflare", "deno", "vercel"])("routes a catalog destination on %s without embedding a catalog snapshot", async platform => {
    const { config, descriptor, relay, source, fetch, handler } = deployment(platform);
    const proxy = { vercelRelayUrl: descriptor };
    const health = await handler(new Request(relayUrl, { headers: { [authHeader]: relay.token, [healthHeader]: "1" } }));
    expect(health.status).toBe(204);
    expect(config.token).toMatch(/^p256:[0-9a-f]{64}$/);
    expect(config.token).not.toMatch(/^[0-9a-f]{64}$/);
    expect(source).not.toContain(relay.providerSeed);
    expect(source).not.toContain(builtin);
    expect(relay.token).not.toBe(config.token);
    expect(source).not.toContain(relay.token);
    const hop = vi.fn((url, init) => {
      expect(url).toBe(relayUrl + "/");
      expect(init.headers.get(authHeader)).toBe(relay.token);
      expect(init.headers.get(grantHeader)).toMatch(/^\d+\.[0-9a-f]{128}$/);
      expect(init.headers.get(healthHeader)).toBeNull();
      return handler(new Request(url, init));
    });
    vi.stubGlobal("fetch", hop);
    const response = await proxyAwareFetch(builtin + "/v1/models?page=2", {
      headers: { authorization: "Bearer fixture", [grantHeader]: "untrusted", [healthHeader]: "1" },
    }, proxy);
    expect(hop).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledOnce();
    const [service, init] = fetch.mock.calls[0];
    expect(service.href).toBe(builtin + "/v1/models?page=2");
    expect(init.headers.has(grantHeader)).toBe(false);
    expect(init.headers.has(authHeader)).toBe(false);
    expect(init.headers.get("authorization")).toBe("Bearer fixture");
    expect(response.status).toBe(403);
    expect(response.headers.has(failureHeader)).toBe(false);
    expect(response.headers.has(grantHeader)).toBe(false);
    expect(await response.text()).toBe("upstream refused");
  });

  it("uses a changed gateway catalog without changing the deployed worker", async () => {
    const { descriptor, handler, fetch } = deployment();
    const origin = "https://new-provider.example";
    const proxy = { vercelRelayUrl: descriptor };
    const hop = vi.fn((url, init) => handler(new Request(url, init)));
    vi.stubGlobal("fetch", hop);
    const registry = vi.spyOn(providerCatalog, "getProviderRelayOrigins").mockReturnValue([]);
    try {
      await expect(proxyAwareFetch(origin, {}, proxy)).rejects.toBeInstanceOf(ManagedRelayConfigurationError);
      registry.mockReturnValue([origin]);
      const upstream = await proxyAwareFetch(origin, {}, proxy);
      expect(await upstream.text()).toBe("upstream refused");
      registry.mockReturnValue([]);
      await expect(proxyAwareFetch(origin, {}, proxy)).rejects.toBeInstanceOf(ManagedRelayConfigurationError);
      expect(fetch).toHaveBeenCalledOnce();
      expect(hop).toHaveBeenCalledOnce();
    } finally { registry.mockRestore(); }
  });

  it("rejects an absent, malformed, expired or wrong-scope grant before contacting a provider", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { relay, handler, fetch } = deployment();
    const other = deployment();
    const path = "/v1/models?key=1";
    const valid = createProviderRelayGrant(relay, builtin, path, "GET");
    const otherPool = createProviderRelayGrant(other.relay, builtin, path, "GET");
    const invalid = [
      request(relay, builtin, path), request(relay, builtin, path, "not-a-grant"),
      request(relay, builtin, path, otherPool), request(relay, builtin, path, valid, "POST"),
      request(relay, builtin, "/v1/models?key=2", valid), request(relay, "https://api.anthropic.com", path, valid),
      request(relay, "https://not-in-registry.example", path, valid),
      request({ token: relay.providerSeed }, builtin, path, valid),
    ];
    for (const attempt of invalid) {
      const response = await handler(attempt);
      expect([401, 403]).toContain(response.status);
    }
    vi.setSystemTime(Date.now() + 70_000);
    const expired = await handler(request(relay, builtin, path, valid));
    expect(expired.status).toBe(403);
    expect(expired.headers.get(failureHeader)).toBe("destination-not-allowed");
    expect(fetch).not.toHaveBeenCalled();
  });

  it("permits exact custom origins without signing them and refuses unknown hosts at the gateway", async () => {
    const { descriptor, handler, relay, fetch } = deployment();
    expect(createProviderRelayGrant(relay, extra, "/", "GET")).toBeNull();
    expect((await handler(request(relay, extra, "/"))).status).toBe(403);
    expect(fetch).toHaveBeenCalledOnce();
    const hop = vi.fn();
    vi.stubGlobal("fetch", hop);
    for (const target of ["https://unconfigured.example", "https://127.0.0.1", "http://api.openai.com", "https://x@api.openai.com", "https://api.openai.com:9443"]) {
      await expect(proxyAwareFetch(target, {}, { vercelRelayUrl: descriptor })).rejects.toBeInstanceOf(ManagedRelayConfigurationError);
    }
    expect(hop).not.toHaveBeenCalled();
  });

  it("preflights old stored allowlists, supports legacy descriptors and rejects malformed reserved fragments", async () => {
    const secret = "ab".repeat(32);
    const legacy = withManagedRelayToken(relayUrl, secret);
    expect(unwrapManagedRelay(legacy)).toEqual({ url: relayUrl + "/", token: secret });
    const manual = withManagedRelayToken(relayUrl, secret, { allowedOrigins: [extra] });
    expect(unwrapManagedRelay(manual).allowedOrigins).toEqual([extra]);
    expect(unwrapManagedRelay(withManagedRelayToken(relayUrl, secret, {
      allowedOrigins: [extra, "https://*.old.example", "https://private.local"],
    })).allowedOrigins).toEqual([extra]);
    expect(unwrapManagedRelay(withManagedRelayToken(relayUrl, secret, {
      allowedOrigins: ["https://*.old.example"],
    })).allowedOrigins).toEqual([]);
    const tamperedList = Buffer.from(JSON.stringify(["https://*.old.example"])).toString("base64url");
    expect(() => unwrapManagedRelay(legacy + "." + tamperedList)).toThrow("Invalid managed relay configuration");
    const hop = vi.fn();
    vi.stubGlobal("fetch", hop);
    await expect(proxyAwareFetch(builtin, {}, { vercelRelayUrl: manual })).rejects.toBeInstanceOf(ManagedRelayConfigurationError);
    expect(hop).not.toHaveBeenCalled();
    for (const descriptor of [relayUrl + "#kitsune-relay-v9=example", legacy + ".broken", legacy + ".".repeat(20000)]) {
      expect(() => unwrapManagedRelay(descriptor)).toThrow("Invalid managed relay configuration");
    }
  });
});
