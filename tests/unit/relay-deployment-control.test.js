import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getManagedRelayBearer } from "../../open-sse/config/managedRelay.js";
import { POST as deno } from "../../src/app/api/proxy-pools/deno-deploy/route.js";
import { POST as vercel } from "../../src/app/api/proxy-pools/vercel-deploy/route.js";

const probe = vi.hoisted(() => vi.fn());
vi.mock("undici/index.js", async (original) => ({ ...await original(), fetch: probe }));
const createPool = vi.hoisted(() => vi.fn(async (pool) => pool));
const delay = vi.hoisted(() => vi.fn(async (_ms, _value, { signal }) => signal.throwIfAborted()));
vi.mock("@/models", () => ({ createProxyPool: createPool }));
vi.mock("node:timers/promises", async (original) => ({ ...await original(), setTimeout: delay }));

const token = "synthetic-deployment-token";
const body = {
  vercelToken: token, denoToken: token, orgDomain: "org.deno.net",
  projectName: "relay-fixture", allowedOrigins: ["https://provider.example"],
};
const hostname = "relay-fixture.org.deno.net";
const uniqueUrl = "relay-fixture-012345.vercel.app";
const productionAlias = "relay-fixture.vercel.app";

function request(overrides = {}, signal) {
  return new Request("http://localhost/", { method: "POST", body: JSON.stringify({ ...body, ...overrides }), signal });
}

function responses(...items) {
  const fetch = vi.fn();
  for (const item of items) {
    fetch.mockResolvedValueOnce(item instanceof Response ? item : Response.json(item));
  }
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

beforeEach(() => { vi.clearAllMocks(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("Deno Deploy control plane", () => {
  const app = { id: "00000000-0000-0000-0000-000000000000" };
  const revision = { id: "r2ysnrrhr352", status: "queued" };
  const succeeded = {
    ...revision, status: "succeeded", timelines: [{ name: "Production", context: "Production", hostnames: [hostname] }],
  };

  it("retries a throttled status GET and registers the confirmed production hostname", async () => {
    const fetch = responses(app, revision, Response.json({}, { status: 429, headers: { "retry-after": "2" } }), succeeded);
    const result = await deno(request());
    expect(result.status).toBe(201);
    expect(await result.json()).toMatchObject({ deployUrl: `https://${hostname}`, proxyPool: { managedRelay: true } });
    expect(fetch.mock.calls.map(([,init]) => init.method)).toEqual(["POST", "POST", "GET", "GET"]);
    const assets = JSON.parse(fetch.mock.calls[1][1].body).assets;
    expect(JSON.parse(assets["deno.json"].content)).toEqual({ unstable: ["no-legacy-abort"] });
    expect(assets["main.ts"].content).toContain("Deno.serve");
    expect(fetch.mock.calls.every(([, init]) => init.redirect === "error" && init.signal === fetch.mock.calls[0][1].signal)).toBe(true);
    expect(delay.mock.calls[1][0]).toBeGreaterThan(1900);
  });

  it("keeps the app when Deno cannot confirm the revision status", async () => {
    const fetch = responses(app, revision, Response.json({ error: token }, { status: 403 }));
    const result = await deno(request());
    expect(result.status).toBe(403);
    expect(await result.text()).not.toContain(token);
    expect(fetch.mock.calls.map(([,init]) => init.method)).toEqual(["POST", "POST", "GET"]);
    expect(createPool).not.toHaveBeenCalled();
  });

  it("rejects an organization mismatch or a preview-only hostname", async () => {
    responses(app, { ...succeeded, timelines: [
      { name: "Production", hostnames: ["relay-fixture.other.deno.net"] },
      { name: "Preview", hostnames: [hostname] },
    ] });
    const result = await deno(request());
    expect(result.status).toBe(502);
    expect(await result.text()).toMatch(/organization domain/);
    expect(createPool).not.toHaveBeenCalled();
  });

  it("removes the new app after a confirmed failed revision", async () => {
    const fetch = responses(app, { ...revision, status: "failed" }, new Response(null, { status: 204 }));
    const result = await deno(request());
    expect(result.status).toBe(502);
    expect(await result.text()).toMatch(/was removed/);
    expect(fetch.mock.calls.at(-1)[1].method).toBe("DELETE");
    expect(createPool).not.toHaveBeenCalled();
  });
});

describe("Vercel deployment control plane", () => {
  const deployment = { id: "dpl_12345" };
  const ready = { ...deployment, readyState: "READY", alias: [productionAlias], aliasAssigned: true, url: uniqueUrl };

  const binding = { alias: productionAlias, deploymentId: deployment.id };

  it.each([["STAGED", uniqueUrl], ["ROLLING", uniqueUrl], ["PROMOTED", productionAlias], [undefined, productionAlias]])(
    "only registers a confirmed healthy URL for the %s production state", async (readySubstate, expectedHost) => {
      const fetch = responses(deployment, { ...ready, readySubstate }, binding);
      probe.mockResolvedValueOnce(new Response(null, { status: 204 }));
      const result = await vercel(request());
      expect(result.status).toBe(201);
      expect(await result.json()).toMatchObject({ deployUrl: `https://${expectedHost}` });
      if (expectedHost === productionAlias) {
        expect(fetch.mock.calls.at(-1)[0]).toBe(`https://api.vercel.com/v4/aliases/${productionAlias}`);
      }
      expect(probe).toHaveBeenCalledTimes(1);
      const [url, init] = probe.mock.calls[0];
      expect(url).toBe(`https://${expectedHost}`);
      expect(init.redirect).toBe("manual");
      expect(init.signal).toBeInstanceOf(AbortSignal);
      expect(init.headers).toEqual({
        "x-kitsune-router-relay-health": "1",
        "x-kitsune-router-relay-token": createPool.mock.calls[0][0].relayToken,
      });
    });

  it("probes a new automatic relay with its wire credential and keeps the signing key private", async () => {
    const fetch = responses(deployment, { ...ready, readySubstate: "PROMOTED" }, binding);
    probe.mockResolvedValueOnce(new Response(null, { status: 204 }));
    const result = await vercel(request({ originMode: "providers", allowedOrigins: "" }));
    expect(result.status).toBe(201);
    const pool = createPool.mock.calls[0][0];
    expect(pool).toMatchObject({ originMode: "providers", allowedOrigins: [] });
    const auth = probe.mock.calls[0][1].headers["x-kitsune-router-relay-token"];
    expect(auth).toBe(getManagedRelayBearer(pool.relayToken, "providers"));
    expect(auth).not.toBe(pool.relayToken);
    expect(fetch.mock.calls[0][1].body).not.toContain(pool.relayToken);
    const response = await result.json();
    expect(response.proxyPool).toMatchObject({ managedRelay: true, originMode: "providers" });
    expect(JSON.stringify(response)).not.toContain(pool.relayToken);
  });

  it("waits for promotion when Deployment Protection blocks the immutable URL", async () => {
    const fetch = responses(deployment, { ...ready, readySubstate: "STAGED" }, { ...ready, readySubstate: "PROMOTED" }, binding);
    probe.mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://auth.example/" } }))
      .mockResolvedValueOnce(new Response(null, { status: 204 }));
    const result = await vercel(request());
    expect(result.status).toBe(201);
    expect(probe.mock.calls.map(([url]) => url)).toEqual([`https://${uniqueUrl}`, `https://${productionAlias}`]);
    expect(fetch.mock.calls.filter(([, init]) => init.method === "POST")).toHaveLength(1);
  });

  it("rejects a protected immutable URL and never sends a token to an alias assigned elsewhere", async () => {
    responses(deployment, { ...ready, readySubstate: "PROMOTED" }, { ...binding, deploymentId: "another-deployment" });
    probe.mockResolvedValueOnce(new Response(null, { status: 401 }));
    const result = await vercel(request());
    expect(result.status).toBe(502);
    expect(await result.text()).toContain("Deployment Protection");
    expect(probe.mock.calls.map(([url]) => url)).toEqual([`https://${uniqueUrl}`]);
    expect(createPool).not.toHaveBeenCalled();
  });

  it("never probes a custom or malformed hostname reported by Vercel", async () => {
    responses(deployment, { ...ready, url: "relay.vercel.app.example.org", alias: ["relay.example.org"] });
    const result = await vercel(request());
    expect(result.status).toBe(502);
    expect(probe).not.toHaveBeenCalled();
    expect(createPool).not.toHaveBeenCalled();
  });

  it("stops polling immediately on BLOCKED or a rejected status lookup", async () => {
    for (const state of [{ readyState: "BLOCKED" }, Response.json({ error: token }, { status: 401 })]) {
      const fetch = responses(deployment, state);
      const result = await vercel(request());
      expect(result.status).toBe(state instanceof Response ? 401 : 502);
      expect(await result.text()).not.toContain(token);
      expect(fetch).toHaveBeenCalledTimes(2);
    }
    expect(delay).not.toHaveBeenCalled();
    expect(createPool).not.toHaveBeenCalled();
  });

  it("never retries a deployment POST after a service error", async () => {
    const fetch = responses(new Response(token, { status: 503 }));
    const result = await vercel(request());
    expect(result.status).toBe(503);
    expect(await result.text()).not.toContain(token);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(createPool).not.toHaveBeenCalled();
  });

  it("bounds a stalled API request with the deployment deadline", async () => {
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(deadline.signal);
    const fetch = responses(deployment).mockImplementationOnce((_url, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        deadline.abort(new DOMException("Expired", "TimeoutError"));
      }));
    try {
      const result = await vercel(request());
      expect(result.status).toBe(504);
      expect(await result.text()).toContain("Check the project in Vercel");
      expect(timeout).toHaveBeenCalledWith(120000);
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(createPool).not.toHaveBeenCalled();
    } finally {
      timeout.mockRestore();
    }
  });

  it("interrupts a pending deployment status request without submitting again", async () => {
    const controller = new AbortController();
    const fetch = responses(deployment).mockImplementationOnce((_url, { signal }) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        controller.abort();
      }));
    const result = await vercel(request({}, controller.signal));
    expect(result.status).toBe(499);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(createPool).not.toHaveBeenCalled();
  });
});
