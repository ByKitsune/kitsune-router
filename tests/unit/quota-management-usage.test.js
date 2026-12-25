import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBunSqliteAdapter } from "@/lib/db/adapters/bunSqliteAdapter.js";
import { TABLES, buildCreateTableSql } from "@/lib/db/schema.js";
import { createProviderConnection, getProviderConnectionById, updateProviderConnection } from "@/lib/db/repos/connectionsRepo.js";
import { GET, refreshAndUpdateCredentials } from "@/app/api/usage/[connectionId]/route.js";
import { refreshKiroToken } from "open-sse/services/tokenRefresh/providers.js";
import { getUsageForProvider } from "open-sse/services/usage.js";

const io = vi.hoisted(() => ({ db: null, refresh: vi.fn(), early: vi.fn(), proxy: vi.fn(), fetch: vi.fn() }));
vi.mock("@/lib/db/driver.js", () => ({ getAdapter: async () => io.db, getAdapterSync: () => io.db }));
vi.mock("@/lib/localDb", async () => import("@/lib/db/repos/connectionsRepo.js"));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: io.proxy }));
vi.mock("open-sse/index.js", () => ({}));
vi.mock("open-sse/services/usage.js", async importOriginal => {
  const actual = await importOriginal();
  return { ...actual, getUsageForProvider: vi.fn(actual.getUsageForProvider) };
});
vi.mock("open-sse/executors/index.js", () => ({ getExecutor: () => ({ needsRefresh: io.early, refreshCredentials: io.refresh }) }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.fetch }));

const now = Date.parse("2026-12-01T00:00:00Z");
const proxy = { proxyPoolId: "egress", connectionProxyEnabled: true, connectionProxyUrl: "https://proxy.invalid", strictProxy: true };
const grant = { accessToken: "new-credential", refreshToken: "rotated-grant", expiresIn: 3600 };
const denial = { accountPolicyDenied: true, policyReason: "VALIDATION_REQUIRED", httpStatus: 403,
  code: "upstream_account_policy_denied", message: "fixture-private" };
const create = (provider, fields = {}) => createProviderConnection({ provider, authType: "oauth", isActive: true,
  accessToken: "old-credential", refreshToken: "original-grant", testStatus: "active", ...fields });
function call(id, signal) {
  const request = new Request(`http://localhost/api/usage/${id}?force=1`, { signal });
  return GET(request, { params: Promise.resolve({ connectionId: id }) });
}

beforeEach(async () => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(now);
  vi.stubEnv("KITSUNE_OFFICIAL_AGENT_ONLY", "0");
  io.db = await createBunSqliteAdapter(":memory:");
  for (const table of ["_meta", "providerConnections", "connectionRuntime"]) io.db.exec(buildCreateTableSql(table, TABLES[table]));
  io.proxy.mockResolvedValue(proxy);
  io.refresh.mockResolvedValue(grant);
  io.early.mockReturnValue(false);
});
afterEach(() => {
  io.db?.close();
  io.db = null;
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("GET usage credential ownership", () => {
  it.each([["restricted", 403], ["needs_reauth", 401]])("does not refresh or read a %s credential", async (testStatus, status) => {
    const { id } = await create("codex", { testStatus });
    expect((await call(id)).status).toBe(status);
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.proxy).not.toHaveBeenCalled();
    expect(io.fetch).not.toHaveBeenCalled();
  });

  it("rotates only on a definite Codex 401 and retains the paused row, workspace and proxy", async () => {
    const pausedUntil = "2026-12-01T03:00:00Z";
    const { id } = await create("codex", { pausedUntil, providerSpecificData: { workspaceId: "work", proxyPoolId: "egress" } });
    io.fetch.mockResolvedValueOnce(Response.json({ error: { message: "fixture-private" } }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ workspace_id: "work", rate_limit: { primary_window: { used_percent: 0 } } }));
    const result = await call(id);
    expect(result.status).toBe(200);
    expect(result.headers.get("cache-control")).toContain("no-store");
    expect(await result.json()).toMatchObject({ quotas: { session: { used: 0 } }, resetCredits: { availableCount: null } });
    expect(io.refresh).toHaveBeenCalledOnce();
    const policy = io.refresh.mock.calls[0][2];
    expect(policy).toMatchObject(proxy);
    for (const [, init, route] of io.fetch.mock.calls) {
      expect(route).toBe(policy);
      expect(init.headers["ChatGPT-Account-ID"]).toBe("work");
      expect(init.redirect).toBe("error");
      expect(init.method).toBe("GET");
    }
    expect(io.fetch.mock.calls.map(([, init]) => init.headers.Authorization)).toEqual(["Bearer old-credential", "Bearer new-credential"]);
    expect(await getProviderConnectionById(id)).toMatchObject({ ...grant, pausedUntil });
  });

  it("does not retry a GitHub OAuth challenge with a refreshed service token alone", async () => {
    const { id } = await create("github");
    io.refresh.mockResolvedValueOnce({ copilotToken: "service-only" });
    getUsageForProvider.mockResolvedValueOnce({ httpStatus: 401 });
    expect((await call(id)).status).toBe(401);
    expect(getUsageForProvider).toHaveBeenCalledOnce();
    expect(io.refresh).toHaveBeenCalledOnce();
    expect((await getProviderConnectionById(id)).accessToken).toBe("old-credential");
  });

  it("does not attach a late quota restriction to a re-registered account with identical bearer text", async () => {
    const { id } = await create("gemini-cli");
    getUsageForProvider.mockImplementationOnce(async () => {
      await updateProviderConnection(id, { isActive: false });
      await updateProviderConnection(id, { isActive: true });
      return denial;
    });
    expect((await call(id)).status).toBe(409);
    expect(await getProviderConnectionById(id)).toMatchObject({ testStatus: "active", isActive: true });
  });

  it("does not reuse an expired Kiro bearer after a failed refresh", async () => {
    const { id } = await create("kiro", { expiresIn: 30, lastRefreshAt: "2026-11-30T23:58:00Z" });
    io.refresh.mockResolvedValue(null);
    expect((await call(id)).status).toBe(401);
    expect(io.refresh).toHaveBeenCalledOnce();
    expect(getUsageForProvider).not.toHaveBeenCalled();
  });

  it("persists the exact Kiro grant lifetime and preserves unrelated quota state", async () => {
    const rateLimitedUntil = "2026-12-02T00:00:00Z";
    const { id } = await create("kiro", { rateLimitedUntil, testStatus: "unavailable", expiresAt: "2020-01-01T00:00:00Z" });
    const expiresAt = "2026-12-01T00:59:45.000Z";
    io.refresh.mockResolvedValue({ ...grant, expiresAt, lastRefreshAt: "2026-11-30T23:59:45.000Z" });
    getUsageForProvider.mockResolvedValueOnce({ quotas: {} });
    expect((await call(id)).status).toBe(200);
    expect(getUsageForProvider.mock.calls[0][0].accessToken).toBe(grant.accessToken);
    expect(await getProviderConnectionById(id)).toMatchObject({ ...grant, expiresAt, rateLimitedUntil, testStatus: "unavailable" });
  });

  it.each(["same", "replaced"])("commits a detached Kiro rotation only to the owning client (%s registration)", async registration => {
    const proof = `detached-kiro-${registration}`;
    const original = { clientId: "registered-client", clientSecret: "original-secret",
      authMethod: "idc", region: "eu-west-1", profileArn: "selected-profile" };
    io.fetch.mockResolvedValueOnce(Response.json(grant));
    await refreshKiroToken(proof, original, null, proxy);
    const metadata = registration === "same" ? original : { ...original, clientSecret: "replacement-secret" };
    const { id } = await create("kiro", { refreshToken: proof, providerSpecificData: metadata });
    const row = await getProviderConnectionById(id);
    const caller = new AbortController();
    const reason = new Error("quota requester left");
    io.refresh.mockImplementationOnce(async () => { caller.abort(reason); throw reason; });
    await expect(refreshAndUpdateCredentials(row, true, proxy, null, caller.signal)).rejects.toBe(reason);
    const saved = await getProviderConnectionById(id);
    if (registration === "same") expect(saved).toMatchObject({ ...grant, providerSpecificData: original });
    else expect(saved).toEqual(row);
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(getUsageForProvider).not.toHaveBeenCalled();
  });

  it("rejects a stale 401, rather than refreshing the replacement's token", async () => {
    const { id } = await create("codex");
    io.fetch.mockImplementationOnce(async () => {
      await updateProviderConnection(id, { accessToken: "replacement" });
      return Response.json({}, { status: 401 });
    });
    expect((await call(id)).status).toBe(409);
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.fetch).toHaveBeenCalledOnce();
    expect((await getProviderConnectionById(id)).accessToken).toBe("replacement");
  });

  it("stops on a rejected refresh grant without an access or quota retry", async () => {
    const { id } = await create("codex");
    io.early.mockReturnValue(true);
    io.refresh.mockResolvedValue({ error: "unrecoverable_refresh_error", code: "refresh_token_reused" });
    expect((await call(id)).status).toBe(401);
    expect(await getProviderConnectionById(id)).toMatchObject({ isActive: false, testStatus: "needs_reauth" });
    expect((await call(id)).status).toBe(401);
    expect(io.refresh).toHaveBeenCalledOnce();
    expect(io.fetch).not.toHaveBeenCalled();
  });

  it("fences a verified Google policy denial to the rotated credential and never retries it", async () => {
    const { id } = await create("gemini-cli");
    getUsageForProvider.mockResolvedValueOnce({ httpStatus: 401 }).mockResolvedValueOnce(denial);
    const result = await call(id);
    expect(result.status).toBe(403);
    expect(result.headers.get("x-should-retry")).toBe("false");
    const body = await result.json();
    expect(body.code).toBe(denial.code);
    expect(JSON.stringify(body)).not.toContain("fixture-private");
    expect(await getProviderConnectionById(id)).toMatchObject({ ...grant, isActive: false, testStatus: "restricted",
      providerAccessFailure: "VALIDATION_REQUIRED" });
    expect((await call(id)).status).toBe(403);
    expect(io.refresh).toHaveBeenCalledOnce();
    expect(getUsageForProvider).toHaveBeenCalledTimes(2);
  });

  it.each(["first", "retry"])("sanitizes cancellation during the %s observation, without recording a late restriction", async stage => {
    const { id } = await create("gemini-cli");
    const caller = new AbortController();
    const entered = Promise.withResolvers();
    const held = Promise.withResolvers();
    if (stage === "retry") getUsageForProvider.mockResolvedValueOnce({ httpStatus: 401 });
    getUsageForProvider.mockImplementationOnce((_row, _policy, options) => {
      entered.resolve(options.signal);
      return held.promise;
    });
    const request = call(id, caller.signal);
    const signal = await entered.promise;
    const snapshot = await getProviderConnectionById(id);
    caller.abort(new Error("fixture-private"));
    const response = await request;
    held.resolve(denial);
    expect(response.status).toBe(499);
    expect(await response.text()).not.toContain("fixture-private");
    expect(signal.aborted).toBe(true);
    expect(await getProviderConnectionById(id)).toEqual(snapshot);
    expect(io.refresh).toHaveBeenCalledTimes(stage === "retry" ? 1 : 0);
  });

  it("does not treat provider prose, a 403, or a policy verdict on the wrong provider as an expired credential", async () => {
    const { id } = await create("kiro");
    getUsageForProvider.mockResolvedValueOnce({ message: "An unrelated estimate expired on 401" }).mockResolvedValueOnce(denial);
    expect((await call(id)).status).toBe(200);
    expect((await call(id)).status).toBe(403);
    expect(io.refresh).not.toHaveBeenCalled();
    expect(await getProviderConnectionById(id)).toMatchObject({ testStatus: "active", isActive: true });
  });

  it("returns a neutral upstream failure when the network exception contains private details", async () => {
    const { id } = await create("kiro");
    getUsageForProvider.mockRejectedValueOnce(new Error("fixture-private"));
    const response = await call(id);
    expect(response.status).toBe(502);
    expect(await response.text()).not.toContain("fixture-private");
  });
});
