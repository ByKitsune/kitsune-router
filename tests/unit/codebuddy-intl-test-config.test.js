import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const io = vi.hoisted(() => ({ lookup: vi.fn(), update: vi.fn(), fetch: vi.fn() }));
vi.mock("@/lib/localDb", () => ({ getProviderConnectionById: io.lookup, updateProviderConnection: io.update }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: async () => ({}) }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ getEnvProxyUrl: () => null, proxyAwareFetch: vi.fn() }));
vi.mock("@/shared/utils/ssrfGuard.js", () => ({ fetchPublic: io.fetch }));
vi.mock("@/dashboardGuard", () => ({ hasValidCliToken: async () => true }));

import { POST } from "@/app/api/providers/[id]/test/route.js";

const request = async () => (await POST(new Request("http://local.test", { method: "POST" }), { params: { id: "row" } })).json();
beforeEach(() => vi.resetAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe.each([ ["codebuddy-intl", "www.codebuddy.ai"], ["codebuddy-cn", "copilot.tencent.com"] ])("%s saved account verification (#4232)", (provider, host) => {
  beforeEach(() => {
    io.lookup.mockResolvedValue({ id: "row", provider, authType: "oauth", accessToken: "fixture-bearer" });
  });

  it("requires an authenticated account resource response, even with zero packages", async () => {
    io.fetch.mockResolvedValue(Response.json({ code: 0, data: { Response: { Data: { Accounts: [] } } } }));
    expect(await request()).toMatchObject({ valid: true, refreshed: false });
    expect(io.fetch).toHaveBeenCalledOnce();
    const [url, init, policy] = io.fetch.mock.calls[0];
    expect(url).toBe(`https://${host}/v2/billing/meter/get-user-resource`);
    expect(init).toMatchObject({ method: "POST", body: "{}", redirect: "error", headers: { Authorization: "Bearer fixture-bearer" } });
    expect(policy).toEqual({ maxRedirects: 0 });
  });

  it("uses the configuration read, not personal billing or chat, for a WorkBuddy key (#5342)", async () => {
    const apiKey = "ck_synthetic-account";
    io.lookup.mockResolvedValue({ id: "row", provider, authType: "apikey", apiKey });
    io.fetch.mockResolvedValueOnce(Response.json({ code: 0, data: { models: [] } }));
    expect(await request()).toMatchObject({ valid: true, refreshed: false });
    expect(io.fetch).toHaveBeenCalledOnce();
    const [url, init] = io.fetch.mock.calls[0];
    expect(url).toBe(`https://${host}/v3/config`);
    expect(init).toMatchObject({ method: "GET", headers: { Authorization: `Bearer ${apiKey}`, "X-API-Key": apiKey } });
    expect(init.body).toBeUndefined();
  });

  it.each([200, 401, 403, 429, 503])("does not validate token presence when the resource lookup fails (%i)", async status => {
    io.fetch.mockResolvedValue(Response.json({ code: 5, msg: "private provider detail" }, { status }));
    const result = await request();
    expect(result.valid).toBe(false);
    expect(JSON.stringify(result)).not.toMatch(/fixture-bearer|private provider detail|not supported/i);
    if ([401, 403].includes(status)) {
      expect(result.statusCode).toBe(status);
      expect(io.update.mock.calls[0][1]).toMatchObject({ testStatus: "error", errorCode: status });
    } else expect(io.update).not.toHaveBeenCalled();
  });
});
