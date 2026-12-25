import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({
  saved: { id: "offline", provider: "assemblyai", authType: "apikey", apiKey: "synthetic-assembly-key", isActive: true },
  proxy: vi.fn(), direct: vi.fn(), resolve: vi.fn(), update: vi.fn(), envProxy: vi.fn(),
}));
vi.mock("@/lib/localDb", () => ({ getProviderConnectionById: async () => io.saved, updateProviderConnection: io.update }));
vi.mock("@/models", () => ({ getProviderConnectionById: async () => io.saved, getProviderNodeById: vi.fn() }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: io.resolve }));
vi.mock("@/dashboardGuard", () => ({ hasValidCliToken: async () => true, isAuthenticated: async () => false }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.proxy, getEnvProxyUrl: io.envProxy }));
vi.mock("@/shared/utils/ssrfGuard.js", () => ({ fetchPublic: io.direct }));
vi.mock("@/sse/services/tokenRefresh", () => ({ refreshGoogleToken: vi.fn(), refreshCodexToken: vi.fn(), updateProviderCredentials: vi.fn() }));

import { GET as models } from "@/app/api/providers/[id]/models/route.js";
import { testSingleConnection } from "@/app/api/providers/[id]/test/testUtils.js";
import { POST as validate } from "@/app/api/providers/validate/route.js";

const validation = async (signal, apiKey = io.saved.apiKey) => {
  const request = new Request("http://localhost/api/providers/validate", { method: "POST", signal,
    body: JSON.stringify({ provider: "assemblyai", apiKey, providerSpecificData: { baseUrl: "https://untrusted.invalid" } }),
  });
  return (await validate(request)).json();
};
const url = "https://api.assemblyai.com/v2/transcript?limit=1";
const relay = { proxyPoolId: "pool", strictProxy: true, vercelRelayUrl: "http://127.0.0.1:1/never" };

beforeEach(() => {
  vi.resetAllMocks();
  io.resolve.mockResolvedValue(relay);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Unexpected direct egress"); }));
});
afterEach(() => {
  try { expect(globalThis.fetch).not.toHaveBeenCalled(); }
  finally { vi.unstubAllGlobals(); }
});

describe("AssemblyAI account admission (#5795)", () => {
  it.each([[200, null], [401, "Invalid API key"], [403, "denied read access"], [429, "rate limited"], [503, "HTTP 503"], [302, "HTTP 302"]])(
    "runs a read-only authenticated probe when adding and testing an account (%i)", async (status, error) => {
      const cancel = vi.fn();
      io.proxy.mockImplementation(async () => new Response(new ReadableStream({
        start(controller) { controller.enqueue(new TextEncoder().encode("private transcript")); }, cancel,
      }), { status }));
      const results = await Promise.all([validation(), testSingleConnection(io.saved.id)]);
      for (const result of results) {
        expect(result.valid).toBe(status === 200);
        if (error) expect(result.error).toContain(error);
        else expect(result.error).toBeNull();
        expect(JSON.stringify(result)).not.toMatch(/private transcript|synthetic-assembly-key/);
      }
      expect(io.proxy).toHaveBeenCalledTimes(2);
      for (const [target, init, proxy] of io.proxy.mock.calls) {
        expect(target).toBe(url);
        expect(init).toMatchObject({ method: "GET", redirect: "error", cache: "no-store", headers: { Authorization: io.saved.apiKey } });
        expect(init.body).toBeUndefined();
        expect(init.signal).toBeInstanceOf(AbortSignal);
        expect(proxy).toBe(relay);
      }
      expect(cancel).toHaveBeenCalledTimes(2);
      expect(io.direct).not.toHaveBeenCalled();
      if ([200, 401].includes(status)) {
        expect(io.update).toHaveBeenCalledWith(io.saved.id, expect.objectContaining({ testStatus: status === 200 ? "active" : "error" }),
          expect.objectContaining({ expectedValues: expect.any(Object) }));
      } else expect(io.update).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["elevenlabs", "https://api.elevenlabs.io/v1/user", "xi-api-key", ""],
    ["deepgram", "https://api.deepgram.com/v1/projects", "Authorization", "Token "],
  ])("refuses to bill %s validation or infer bad inference credentials from denied read access", async (provider, target, header, prefix) => {
    const cancel = vi.fn();
    io.proxy.mockImplementation(async () => new Response(new ReadableStream({ cancel }), { status: 403 }));
    const saved = { ...io.saved, provider, apiKey: "fixture-read-key" };
    const request = new Request("http://localhost/api/providers/validate", { method: "POST",
      body: JSON.stringify({ ...saved, providerSpecificData: { baseUrl: "https://untrusted.invalid" } }),
    });
    const { testApiKeyConnection } = await import("@/app/api/providers/[id]/test/testUtils.js");
    for (const result of [await (await validate(request)).json(), await testApiKeyConnection(saved, relay)]) {
      expect(result).toMatchObject({ valid: false, inconclusive: true, error: expect.stringContaining("denied read access") });
    }
    expect(cancel).toHaveBeenCalledTimes(2);
    for (const [url, init, proxy] of io.proxy.mock.calls) {
      expect(url).toBe(target);
      expect(init).toMatchObject({ method: "GET", redirect: "error", headers: { [header]: `${prefix}fixture-read-key` } });
      expect(init.body).toBeUndefined();
      expect(proxy).toBe(relay);
    }
    expect(io.direct).not.toHaveBeenCalled();
  });

  it("pins direct probes and never rewrites an unavailable relay to the direct target", async () => {
    io.resolve.mockResolvedValueOnce({});
    io.direct.mockResolvedValueOnce(Response.json({ transcripts: [] }));
    expect(await validation()).toMatchObject({ valid: true, error: null });
    expect(io.direct).toHaveBeenCalledWith(url, expect.objectContaining({ method: "GET", headers: expect.objectContaining({ Authorization: io.saved.apiKey }) }), { maxRedirects: 0 });
    io.proxy.mockRejectedValue(new Error("private transcript, synthetic-assembly-key"));
    const failed = await testSingleConnection(io.saved.id);
    expect(failed.valid).toBe(false);
    expect(failed.error).toContain("Could not reach AssemblyAI");
    expect(JSON.stringify(failed)).not.toMatch(/private transcript|synthetic-assembly-key/);
    expect(io.direct).toHaveBeenCalledTimes(1);
    expect(io.update).not.toHaveBeenCalled();
  });

  it("never probes a malformed credential or pre-cancelled operation", async () => {
    expect((await validation(AbortSignal.abort())).valid).toBe(false);
    for (const value of [" ", "test\r\nheader: no", true]) expect((await validation(undefined, value)).valid).toBe(false);
    expect(io.proxy).not.toHaveBeenCalled();
    expect(io.direct).not.toHaveBeenCalled();
  });

  it("lists only advertised pre-recorded models without querying private transcript history", async () => {
    const response = await models(new Request("http://localhost/api/providers/offline/models"), { params: { id: io.saved.id } });
    expect(response.status).toBe(200);
    const entries = (await response.json()).models;
    expect(entries.map(row => row.id)).toEqual(expect.arrayContaining(["assemblyai-stt-3-7", "universal-2"]));
    expect(entries.some(row => row.deprecated || row.kind !== "stt")).toBe(false);
    expect(io.proxy).not.toHaveBeenCalled();
    expect(io.direct).not.toHaveBeenCalled();
  });
});
