import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBunSqliteAdapter } from "@/lib/db/adapters/bunSqliteAdapter.js";
import { TABLES, buildCreateTableSql } from "@/lib/db/schema.js";
import {
  createProviderConnection, deleteProviderConnection, getProviderConnectionById, updateProviderConnection,
} from "@/lib/db/repos/connectionsRepo.js";
import { runQuotaAutoPingTick } from "@/shared/services/quotaAutoPing.js";
import { refreshAndUpdateCredentials } from "@/app/api/usage/[connectionId]/route.js";

const io = vi.hoisted(() => ({
  db: null, settings: vi.fn(), proxy: vi.fn(), refresh: vi.fn(), usage: vi.fn(), send: vi.fn(),
}));
vi.mock("@/lib/db/driver.js", () => ({ getAdapter: async () => io.db, getAdapterSync: () => io.db }));
vi.mock("@/lib/localDb", async () => ({
  ...await import("@/lib/db/repos/connectionsRepo.js"), getSettings: io.settings,
}));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: io.proxy }));
vi.mock("open-sse/index.js", () => ({}));
vi.mock("open-sse/services/usage.js", () => ({ getUsageForProvider: io.usage }));
vi.mock("open-sse/services/usage/claude.js", () => ({ getClaudeUsage: io.usage }));
vi.mock("open-sse/services/usage/codex.js", () => ({ getCodexUsage: io.usage }));
vi.mock("open-sse/executors/index.js", () => ({
  getExecutor: () => ({ needsRefresh: () => true, refreshCredentials: io.refresh }),
}));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.send }));

const grant = { accessToken: "rotated-access", refreshToken: "rotated-refresh" };
let id, state;

beforeEach(async () => {
  vi.resetAllMocks();
  io.db = await createBunSqliteAdapter(":memory:");
  for (const table of ["_meta", "providerConnections", "connectionRuntime"]) {
    io.db.exec(buildCreateTableSql(table, TABLES[table]));
  }
  ({ id } = await createProviderConnection({
    provider: "claude", authType: "oauth", accessToken: "old-access", refreshToken: "old-refresh",
  }));
  io.settings.mockResolvedValue({ claudeAutoPing: { connections: { [id]: true } } });
  io.proxy.mockResolvedValue({});
  io.refresh.mockResolvedValue(grant);
  io.usage.mockResolvedValue({ quotas: { "session (5h)": { resetAt: "2020-01-01T00:00:00Z" } } });
  io.send.mockResolvedValue(new Response("{}"));
  state = { running: false, resetCache: {}, failureCache: {} };
});

afterEach(() => {
  io.db?.close();
  io.db = null;
});

describe("auto-ping credential and reset commits", () => {
  it("uses a committed rotating grant and records the accepted reset only once", async () => {
    await runQuotaAutoPingTick(undefined, state);
    expect(await getProviderConnectionById(id)).toMatchObject({
      ...grant, lastPingedResetKey: "2020-01-01T00:00:00.000Z",
    });
    await runQuotaAutoPingTick(undefined, state);
    expect(io.usage.mock.calls.map(([token]) => token)).toEqual([grant.accessToken, grant.accessToken]);
    expect(io.send).toHaveBeenCalledOnce();
    expect(io.send.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${grant.accessToken}`);
  });

  it("keeps ordinary usage refresh on the newest persisted grant", async () => {
    const snapshot = await getProviderConnectionById(id);
    await updateProviderConnection(id, { accessToken: "newer-access", refreshToken: "newer-refresh" });
    const result = await refreshAndUpdateCredentials(snapshot);
    expect(io.refresh.mock.calls[0][0].refreshToken).toBe("newer-refresh");
    expect(result.connection).toMatchObject(grant);
    expect(await getProviderConnectionById(id)).toMatchObject(grant);
  });

  it.each([
    ["replacement", { refreshToken: "replacement" }],
    ["new cap", { quotaCaps: { session: 25 } }],
    ["proxy change", { providerSpecificData: { strictProxy: true } }],
  ])("does not refresh after a %s during proxy resolution", async (_edit, patch) => {
    const started = Promise.withResolvers();
    const resolved = Promise.withResolvers();
    io.proxy.mockImplementationOnce(() => { started.resolve(); return resolved.promise; });
    const tick = runQuotaAutoPingTick(undefined, state);
    await started.promise;
    await updateProviderConnection(id, patch);
    resolved.resolve({});
    await tick;
    expect(io.refresh).not.toHaveBeenCalled();
    expect(io.usage).not.toHaveBeenCalled();
    expect(io.send).not.toHaveBeenCalled();
  });

  it.each(["replace", "delete"])("rejects a grant acquired across a connection %s without probing it", async edit => {
    const started = Promise.withResolvers();
    const acquired = Promise.withResolvers();
    io.refresh.mockImplementationOnce(() => { started.resolve(); return acquired.promise; });
    const tick = runQuotaAutoPingTick(undefined, state);
    await started.promise;
    if (edit === "delete") await deleteProviderConnection(id);
    else await updateProviderConnection(id, { accessToken: "other-access", refreshToken: "other-refresh" });
    acquired.resolve(grant);
    await tick;
    const current = await getProviderConnectionById(id);
    if (edit === "delete") expect(current).toBeNull();
    else expect(current).toMatchObject({ accessToken: "other-access", refreshToken: "other-refresh" });
    expect(io.usage).not.toHaveBeenCalled();
    expect(io.send).not.toHaveBeenCalled();
    expect(state.failureCache).toEqual({});
  });

  it.each([
    ["replacement", { accessToken: "replacement" }],
    ["new cap", { quotaCaps: { session: 25 } }],
    ["concurrent reset", { lastPingedResetKey: "2026-01-02T00:00:00.000Z" }],
  ])("does not stamp a late accepted response over a %s", async (_edit, patch) => {
    const started = Promise.withResolvers();
    const accepted = Promise.withResolvers();
    io.send.mockImplementationOnce(() => { started.resolve(); return accepted.promise; });
    const tick = runQuotaAutoPingTick(undefined, state);
    await started.promise;
    const changed = await updateProviderConnection(id, patch);
    accepted.resolve(new Response("{}"));
    await tick;
    expect(await getProviderConnectionById(id)).toEqual(changed);
    expect(io.send).toHaveBeenCalledOnce();
    expect(state.failureCache).toEqual({});
  });
});
