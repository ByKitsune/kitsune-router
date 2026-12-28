import { beforeEach, describe, expect, it, vi } from "vitest";
const io = vi.hoisted(() => ({
  list: vi.fn(), read: vi.fn(), update: vi.fn(), resolve: vi.fn(),
  fetch: vi.fn(), getExecutor: vi.fn(), ping: vi.fn(), declared: vi.fn(),
}));
vi.mock("@/lib/localDb", () => ({
  getProviderConnections: io.list, getProviderConnectionById: io.read, updateProviderConnection: io.update,
  getSettings: vi.fn(),
}));
vi.mock("@/models", () => ({ getProviderConnections: io.list, getProviderNodeById: vi.fn() }));
vi.mock("@/dashboardGuard", () => ({ hasValidCliToken: async () => true, isAuthenticated: async () => false }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: io.resolve }));
vi.mock("@/app/api/models/test/ping", () => ({ pingModelByKind: io.ping }));
vi.mock("open-sse/index.js", () => ({ getExecutor: io.getExecutor }));
vi.mock("open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: io.declared }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.fetch }));

import { POST as send } from "@/app/api/translator/send/route.js";
import { POST as testModels } from "@/app/api/providers/[id]/test-models/route.js";
import { POST as testSingle } from "@/app/api/providers/[id]/test/route.js";
import { POST as testBatch } from "@/app/api/providers/test-batch/route.js";

const row = {
  id: "one", authType: "oauth", provider: "codex", accessToken: "fixture", quotaCaps: { session: 50 },
  providerSpecificData: { workspaceId: "workspace", chatgptAccountId: "other", proxyPoolId: "pool" },
};
const proxy = { strictProxy: true, connectionProxyEnabled: true, connectionProxyUrl: "http://proxy.invalid" };
const ctx = { params: { id: row.id } };
const request = body => new Request("http://localhost/test", { method: "POST", body: JSON.stringify(body) });

beforeEach(() => {
  vi.resetAllMocks();
  io.read.mockResolvedValue(row);
  io.list.mockResolvedValue([row]);
  io.resolve.mockResolvedValue(proxy);
  io.fetch.mockImplementation(async () => Response.json({
    account_id: "workspace", rate_limit: { primary_window: { used_percent: 98, limit_window_seconds: 18000 } },
  }));
});

describe("quota caps outside the inference selector (#6243)", () => {
  it.each(["claude", "codex"])("never forwards a capped %s diagnostic to the selected credential or a peer", async provider => {
    const selected = { ...row, provider };
    io.read.mockResolvedValue(selected);
    io.list.mockResolvedValue([selected, { ...selected, id: "peer", quotaCaps: null }]);
    const res = await send(request({ provider, model: "first", body: { model: "other" } }));
    expect(res.status).toBe(409);
    expect(res.headers.get("x-should-retry")).toBe("false");
    expect((await testModels(request({}), ctx)).status).toBe(409);
    for (const call of [io.resolve, io.fetch, io.getExecutor, io.ping, io.update]) expect(call).not.toHaveBeenCalled();
  });

  it("uses the saved model endpoint and refuses to send a stale preview on a different wire", async () => {
    const provider = "openai-compatible-chat-test";
    const stored = { apiType: "chat", baseUrl: "https://fixture.invalid/v1" };
    io.list.mockResolvedValue([{ id: "active", provider, authType: "apikey", apiKey: "fixture", providerSpecificData: stored }]);
    io.declared.mockResolvedValue({ upstreamApi: "responses" });
    const execute = vi.fn(async () => ({ response: Response.json({ object: "response", status: "completed", output: [] }) }));
    io.getExecutor.mockReturnValue({ execute });
    const data = { provider, model: "vendor/m", body: { input: "test", stream: false } };
    expect((await send(request(data))).status).toBe(200);
    expect(execute.mock.calls[0][0].credentials.providerSpecificData).toEqual({ ...stored, apiType: "responses" });
    expect(stored.apiType).toBe("chat");
    io.declared.mockResolvedValue(undefined);
    expect((await send(request(data))).status).toBe(409);
    expect((await send(request({ ...data, body: { ...data.body, messages: [] } }))).status).toBe(400);
    expect(execute).toHaveBeenCalledOnce();
    expect(io.update).not.toHaveBeenCalled();
  });

  it("does not dispatch an operator diagnostic to a retired direct model", async () => {
    const response = await send(request({ provider: "openai", model: "o1-mini", body: { input: "ping" } }));
    expect(response.status).toBe(410);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(io.list).not.toHaveBeenCalled();
    expect(io.getExecutor).not.toHaveBeenCalled();
  });

  it("never routes an active operator pause through a direct diagnostic or another account", async () => {
    const original = { ...row, provider: "openai", pausedUntil: "2090-02-03T01:45:00Z" };
    io.list.mockResolvedValue([original, { ...original, id: "other", pausedUntil: null }]);
    const result = await send(request({ provider: original.provider, model: "m", body: {} }));
    expect(result.status).toBe(409);
    expect(io.getExecutor).not.toHaveBeenCalled();
    expect(io.resolve).not.toHaveBeenCalled();
  });

  it.each(["capped", "changed", "replaced", "paused", "stable"])("rechecks the same account and proxy on translator retry (%s)", async mode => {
    const original = { ...row, quotaCaps: null };
    const current = { ...original, accessToken: "refreshed" };
    if (mode === "capped") current.quotaCaps = { weekly: 60 };
    if (mode === "paused") current.pausedUntil = "2090-02-03T01:45:00Z";
    if (mode === "changed") current.providerSpecificData = { proxyPoolId: "new" };
    if (mode === "replaced") io.update.mockRejectedValueOnce({ code: "STALE_CONNECTION_WRITE" });
    io.list.mockResolvedValueOnce([original]).mockResolvedValue([current]);
    const execute = vi.fn().mockResolvedValueOnce({ response: new Response(null, { status: 401 }) })
      .mockResolvedValue({ response: Response.json({ object: "response", status: "completed", output: [] }) });
    const refreshCredentials = vi.fn().mockResolvedValue({ accessToken: "refreshed" });
    io.getExecutor.mockReturnValue({ execute, refreshCredentials });
    const res = await send(request({ provider: "codex", model: "m", body: { model: "m" } }));
    expect(res.status).toBe(mode === "stable" ? 200 : 409);
    expect(execute).toHaveBeenCalledTimes(mode === "stable" ? 2 : 1);
    expect(refreshCredentials.mock.calls[0][2]).toMatchObject(proxy);
    expect(io.update.mock.calls[0][2].expectedValues).toMatchObject({
      provider: "codex", accessToken: "fixture", providerSpecificData: original.providerSpecificData,
    });
    for (const [args] of execute.mock.calls) expect(args.proxyOptions).toMatchObject(proxy);
  });

  it.each(["single", "batch"])("uses one account-bound passive GET for %s Codex checks without changing health", async mode => {
    const res = mode === "single" ? await testSingle(request({}), ctx) : await testBatch(request({ mode: "all" }));
    const data = await res.json();
    expect(mode === "single" ? data.valid : data.results[0].valid).toBe(true);
    expect(io.fetch).toHaveBeenCalledOnce();
    const [url, init, policy] = io.fetch.mock.calls[0];
    expect(new URL(url).pathname).toContain("usage");
    expect(init).toMatchObject({ method: "GET", redirect: "error", headers: { "ChatGPT-Account-ID": "workspace" } });
    expect(policy).toMatchObject(proxy);
    expect(io.update).not.toHaveBeenCalled();
  });

  it.each(["mismatch", "offline"])("never falls back to inference after a %s usage check", async reason => {
    if (reason === "mismatch") io.fetch.mockResolvedValue(Response.json({
      account_id: "other", rate_limit: { primary_window: { used_percent: 1 } },
    }));
    else io.fetch.mockRejectedValue(new Error("fixture-private"));
    const data = await (await testSingle(request({}), ctx)).json();
    expect(data.valid).toBe(false);
    expect(data.error).not.toContain("fixture");
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.update).not.toHaveBeenCalled();
  });
});
