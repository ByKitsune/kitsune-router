import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { POST } from "../../src/app/api/translator/send/route.js";
import { removeConnection } from "../../open-sse/services/projectId.js";
import { clearGoogleOAuthModelsCache } from "../../open-sse/services/googleOAuthModels.js";

const io = vi.hoisted(() => ({
  read: vi.fn(), save: vi.fn(), settings: vi.fn(), resolve: vi.fn(), fetch: vi.fn(),
  execute: vi.fn(), refresh: vi.fn(),
}));
vi.mock("@/lib/localDb.js", () => ({
  getProviderConnections: io.read, updateProviderConnection: io.save, getSettings: io.settings,
}));
vi.mock("@/lib/network/connectionProxy.js", () => ({ resolveConnectionProxyConfig: io.resolve }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.fetch }));
vi.mock("open-sse/index.js", () => ({
  getExecutor: () => ({ execute: io.execute, refreshCredentials: io.refresh }),
}));

const account = { id: "translator", accessToken: "fixture", providerSpecificData: { proxyPoolId: "pool" } };
const proxy = { proxyPoolId: "pool", connectionProxyEnabled: true, connectionProxyUrl: "http://proxy.invalid", strictProxy: true };
const verified = { currentTier: { id: "active" }, cloudaicompanionProject: "bound" };
const send = (provider, body = { request: {} }, model = "m") => POST(new Request("http://localhost/api/translator/send", {
  method: "POST", body: JSON.stringify({ provider, model, body }),
}));

beforeEach(() => {
  vi.resetAllMocks();
  io.read.mockResolvedValue([account, { id: "other", accessToken: "other" }]);
  io.resolve.mockResolvedValue(proxy);
  io.settings.mockResolvedValue({});
  io.fetch.mockImplementation(async url => {
    if (url.endsWith(":loadCodeAssist")) return Response.json(verified);
    if (url.endsWith(":fetchAvailableModels")) return Response.json({ models: { m: {} } });
    throw new Error("unexpected request");
  });
  io.execute.mockImplementation(async () => ({ response: new Response("data: result\n\n") }));
  io.refresh.mockResolvedValue({ accessToken: "new" });
});
afterEach(() => {
  removeConnection(account.id);
  clearGoogleOAuthModelsCache();
});

for (const provider of ["antigravity", "gemini-cli"]) {
  describe(provider + " translator dispatch", () => {
    it("checks the tier and catalog with the same route, token and project", async () => {
      const response = await send(provider);
      expect(await response.text()).toBe("data: result\n\n");
      expect(io.resolve).toHaveBeenCalledWith(account.providerSpecificData);
      expect(io.fetch).toHaveBeenCalledTimes(2);
      const [url, init, policy] = io.fetch.mock.calls[0];
      expect(url).toContain(":loadCodeAssist");
      expect(init.headers.Authorization).toBe("Bearer fixture");
      expect(policy).toMatchObject(proxy);
      const [catalogUrl, catalogInit, catalogPolicy] = io.fetch.mock.calls[1];
      expect(catalogUrl).toContain(":fetchAvailableModels");
      expect(catalogInit).toMatchObject({ method: "POST", headers: { Authorization: "Bearer fixture" } });
      expect(JSON.parse(catalogInit.body)).toEqual({ project: "bound" });
      expect(catalogPolicy).toEqual(policy);
      expect(io.execute.mock.calls[0][0].proxyOptions).toBe(policy);
      expect(io.execute.mock.calls[0][0].credentials).toMatchObject({
        connectionId: "translator", accessToken: "fixture", projectId: "bound",
      });
      expect(io.save).not.toHaveBeenCalled();
    });

    it("checks operator policy for the underlying model and fails without executing", async () => {
      io.settings.mockResolvedValue({ providerStrategies: { [provider]: { tierRequirements: { m: ["other"] } } } });
      expect((await send(provider, {}, provider === "gemini-cli" ? "m(high)" : "m-1x1")).status).toBe(403);
      expect(io.fetch).toHaveBeenCalledTimes(1);
      expect(io.execute).not.toHaveBeenCalled();
    });

    it("rejects edits and stale project bindings", async () => {
      expect((await send(provider, { model: "other" })).status).toBe(400);
      expect((await send(provider, { project: "other" })).status).toBe(400);
      io.read.mockResolvedValue([{ ...account, projectId: "other" }]);
      expect((await send(provider)).status).toBe(503);
      expect(io.execute).not.toHaveBeenCalled();
    });

    it("stops on a failed check without onboarding, alternate dispatch, refresh or sensitive data", async () => {
      io.fetch.mockResolvedValueOnce(new Response("private", { status: 403 }));
      const response = await send(provider);
      expect(response.status).toBe(403);
      expect(await response.text()).not.toContain("private");
      expect(io.fetch).toHaveBeenCalledTimes(1);
      expect(io.execute).not.toHaveBeenCalled();
      expect(io.refresh).not.toHaveBeenCalled();
    });

    it("never falls back to direct egress on a proxy setup failure", async () => {
      io.resolve.mockRejectedValueOnce(new Error("private proxy details"));
      const response = await send(provider);
      expect(response.status).toBe(503);
      expect(await response.text()).not.toContain("private");
      expect(io.fetch).not.toHaveBeenCalled();
      expect(io.execute).not.toHaveBeenCalled();
    });
  });
}

for (const provider of ["antigravity", "gemini-cli", "gemini"]) {
  it.each([401, 403])(provider + " never replays a rejected prompt on HTTP %s", async status => {
    io.execute.mockResolvedValueOnce({ response: new Response("private", { status }) });
    const response = await send(provider);
    expect(response.status).toBe(status);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.text()).not.toContain("private");
    if (provider !== "gemini" && status === 403) expect((await send(provider)).status).toBe(403);
    expect(io.execute).toHaveBeenCalledTimes(1);
    expect(io.fetch).toHaveBeenCalledTimes(provider === "gemini" ? 0 : 2);
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.save).not.toHaveBeenCalled();
  });
}

it("preserves other providers' refresh and retry", async () => {
  io.execute.mockResolvedValueOnce({ response: new Response(null, { status: 401 }) });
  expect((await send("openai")).status).toBe(200);
  expect(io.fetch).not.toHaveBeenCalled();
  expect(io.execute).toHaveBeenCalledTimes(2);
  expect(io.save).toHaveBeenCalledWith(account.id, { accessToken: "new" });
});

describe("official Google clients in the packaged worker", () => {
  afterEach(() => vi.unstubAllEnvs());
  it.each(["ag", "gc", "antigravity", "gemini-cli", "Gemini-CLI"])("blocks %s before reading any account", async provider => {
    vi.stubEnv("KITSUNE_OFFICIAL_AGENT_ONLY", "1");
    const response = await send(provider);
    expect(response.status).toBe(403);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect((await response.json()).error.code).toBe("official_agent_required");
    expect(io.read).not.toHaveBeenCalled();
    expect(io.fetch).not.toHaveBeenCalled();
    expect(io.execute).not.toHaveBeenCalled();
  });
});
