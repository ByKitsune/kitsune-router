import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createBunSqliteAdapter } from "@/lib/db/adapters/bunSqliteAdapter.js";
import { TABLES, buildCreateTableSql } from "@/lib/db/schema.js";
import {
  createProviderConnection, deleteProviderConnection, getProviderConnectionById, updateProviderConnection,
} from "@/lib/db/repos/connectionsRepo.js";
import { runQuotaAutoPingTick } from "@/shared/services/quotaAutoPing.js";
import { refreshAndUpdateCredentials } from "@/app/api/usage/[connectionId]/route.js";

const io = vi.hoisted(() => ({
  db: null, settings: vi.fn(), proxy: vi.fn(), refresh: vi.fn(), needsRefresh: vi.fn(), usage: vi.fn(), send: vi.fn(),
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
  getExecutor: () => ({ needsRefresh: io.needsRefresh, refreshCredentials: io.refresh }),
}));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.send }));

const grant = { accessToken: "rotated-access", refreshToken: "rotated-refresh" };
let id, state;
const now = Date.parse("2026-12-01T00:00:00.000Z");
const resetAt = new Date(now).toISOString();
const usage = active => ({ quotas: { "session (5h)": {
  resetAt: active ? new Date(now + 18_000_000).toISOString() : resetAt, isActive: active, used: 1, total: 100,
} } });
const acceptedMessage = () => Response.json({ type: "message", stop_reason: "max_tokens", content: [{ type: "text", text: "OK" }] });

beforeEach(async () => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(now);
  io.db = await createBunSqliteAdapter(":memory:");
  for (const table of ["_meta", "providerConnections", "connectionRuntime", "kv"]) {
    io.db.exec(buildCreateTableSql(table, TABLES[table]));
  }
  ({ id } = await createProviderConnection({
    provider: "claude", authType: "oauth", accessToken: "old-access", refreshToken: "old-refresh",
  }));
  io.settings.mockResolvedValue({ claudeAutoPing: { connections: { [id]: true } } });
  io.proxy.mockResolvedValue({});
  io.needsRefresh.mockReturnValue(true);
  io.refresh.mockResolvedValue(grant);
  io.usage.mockImplementation(async () => usage(io.send.mock.calls.length > 0));
  io.send.mockImplementation(async () => acceptedMessage());
  state = { running: false, resetCache: {}, failureCache: {} };
});

afterEach(() => {
  io.db?.close();
  io.db = null;
  vi.useRealTimers();
});

describe("auto-ping credential and reset commits", () => {
  it("uses a committed rotating grant and records the accepted reset only once", async () => {
    await runQuotaAutoPingTick(undefined, state);
    expect(await getProviderConnectionById(id)).toMatchObject({
      ...grant, lastPingedResetKey: resetAt, quotaPingAttempt: { status: "active" },
    });
    await runQuotaAutoPingTick(undefined, state);
    expect(io.usage.mock.calls.map(([token]) => token)).toEqual([grant.accessToken, grant.accessToken]);
    expect(io.send).toHaveBeenCalledOnce();
    expect(io.send.mock.calls[0][1].headers.Authorization).toBe(`Bearer ${grant.accessToken}`);
  });

  it("admits only one POST when independent schedulers observe the same due window", async () => {
    io.needsRefresh.mockReturnValue(false);
    const both = Promise.withResolvers();
    const arrived = Promise.withResolvers();
    const observe = async () => {
      if (io.usage.mock.calls.length === 2) arrived.resolve();
      await both.promise;
      return usage(false);
    };
    io.usage.mockImplementationOnce(observe).mockImplementationOnce(observe);
    const first = runQuotaAutoPingTick(undefined, state);
    const second = runQuotaAutoPingTick(undefined, { running: false, resetCache: {}, failureCache: {} });
    await arrived.promise;
    both.resolve();
    await Promise.all([first, second]);
    expect(io.send).toHaveBeenCalledOnce();
    expect(await getProviderConnectionById(id)).toMatchObject({ lastPingedResetAt: resetAt, quotaPingAttempt: { status: "active" } });
  });

  it.each(["inactive", "receipt lost", "incomplete message"])("never claims activation or replays a charged Claude POST after %s", async mode => {
    io.needsRefresh.mockReturnValue(false);
    io.usage.mockResolvedValue(usage(false));
    if (mode === "receipt lost") io.send.mockRejectedValueOnce(new Error("private-token"));
    if (mode === "incomplete message") io.send.mockResolvedValueOnce(Response.json({ type: "message", content: [] }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      await runQuotaAutoPingTick(undefined, state);
      const record = await getProviderConnectionById(id);
      expect(record.quotaPingAttempt).toMatchObject({ resetAt, status: mode === "inactive" ? "inactive" : "unconfirmed" });
      expect(record.lastPingedResetAt).toBeUndefined();
      expect(record.lastPingAt).toBeUndefined();
      expect(warn).toHaveBeenCalled();
      expect(JSON.stringify(warn.mock.calls)).not.toContain("private-token");
      vi.setSystemTime(now + 16 * 60_000);
      await runQuotaAutoPingTick(undefined, { running: false, resetCache: {}, failureCache: {} });
      expect(io.send).toHaveBeenCalledOnce();
      const headers = new Headers(io.send.mock.calls[0][1].headers);
      expect(headers.has("x-app")).toBe(false);
      expect(headers.has("user-agent")).toBe(false);
    } finally {
      warn.mockRestore();
    }
  });

  it("does not repeat a restricted Claude usage check with a live bearer", async () => {
    io.needsRefresh.mockReturnValue(false);
    io.usage.mockResolvedValue({ claudeAccessFailure: "claude_account_on_hold" });
    await runQuotaAutoPingTick(undefined, state);
    expect(await getProviderConnectionById(id)).toMatchObject({ isActive: false, testStatus: "restricted" });
    await runQuotaAutoPingTick(undefined, { running: false, resetCache: {}, failureCache: {} });
    expect(io.usage).toHaveBeenCalledOnce();
    expect(io.send).not.toHaveBeenCalled();
  });

  it("records a confirmed live-catalog hold on the selected Codex grant without claiming a POST", async () => {
    const account = await createProviderConnection({ provider: "codex", authType: "oauth", accessToken: "synthetic" });
    io.settings.mockResolvedValue({ codexAutoPing: { connections: { [account.id]: true } } });
    io.needsRefresh.mockReturnValue(false);
    state.resetCache[`codex:${account.id}`] = resetAt;
    io.usage.mockResolvedValue({ quotas: { session: { used: 0, total: 100, resetAt: new Date(now + 18_000_000).toISOString() } } });
    io.send.mockResolvedValue(Response.json({ error: { code: "account_suspended" } }, { status: 403 }));
    await runQuotaAutoPingTick(undefined, state);
    const denied = await getProviderConnectionById(account.id);
    expect(denied).toMatchObject({ isActive: false, testStatus: "restricted", providerAccessFailure: "account_suspended" });
    expect(denied.quotaPingAttempt).toBeUndefined();
    expect(io.send.mock.calls.map(([, options]) => options.method)).toEqual(["GET"]);
  });

  it("refuses a ping when the proxy pool changed independently of the connection", async () => {
    const data = { proxyPoolId: "new-egress" };
    await updateProviderConnection(id, { providerSpecificData: data });
    const proxy = { ...data, strictProxy: true, connectionProxyEnabled: true, connectionProxyUrl: "http://before.invalid" };
    io.proxy.mockResolvedValue(proxy);
    io.usage.mockImplementationOnce(async () => {
      io.proxy.mockResolvedValue({ ...proxy, connectionProxyUrl: "http://after.invalid" });
      return usage(false);
    });
    await runQuotaAutoPingTick(undefined, state);
    expect(io.refresh.mock.calls[0][2]).toMatchObject(proxy);
    expect(io.usage.mock.calls[0][1]).toMatchObject(proxy);
    expect(io.send).not.toHaveBeenCalled();
    expect((await getProviderConnectionById(id)).quotaPingAttempt).toBeUndefined();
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
    ["pause", { pausedUntil: "2026-12-01T00:00:30Z" }],
    ["restriction", { testStatus: "restricted" }],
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
    accepted.resolve(acceptedMessage());
    await tick;
    expect(await getProviderConnectionById(id)).toEqual(changed);
    expect(io.send).toHaveBeenCalledOnce();
    expect(state.failureCache).toEqual({});
  });
});
