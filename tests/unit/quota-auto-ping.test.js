import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UPSTREAM_QUOTA_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";

vi.mock("open-sse/index.js", () => ({}), { virtual: true });

vi.mock("@/lib/localDb", () => ({
  getSettings: vi.fn(),
  getProviderConnectionById: vi.fn(),
  updateProviderConnection: vi.fn(),
}));

vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: vi.fn(),
}));

vi.mock("@/app/api/usage/[connectionId]/route.js", () => ({
  refreshAndUpdateCredentials: vi.fn(),
}));

vi.mock("open-sse/providers/shared.js", async importOriginal => ({
  ...await importOriginal(),
  CLAUDE_CLI_SPOOF_HEADERS: { "anthropic-version": "2023-06-01" },
}));

vi.mock("open-sse/services/usage/shared.js", () => ({
  U: () => ({ baseUrl: "https://chatgpt.com/backend-api/codex/responses" }),
}));

vi.mock("open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

vi.mock("open-sse/services/usage/claude.js", () => ({
  getClaudeUsage: vi.fn(),
}));

vi.mock("open-sse/services/usage/codex.js", () => ({
  getCodexUsage: vi.fn(),
}));

vi.mock("open-sse/executors/index.js", () => ({
  getExecutor: vi.fn(),
}));

describe("quota auto-ping", () => {
  let runQuotaAutoPingTick;
  let configureQuotaAutoPing;
  let stopQuotaAutoPing;
  let deps;
  let state;
  let getCodexUsage;
  let getClaudeUsage;
  let getExecutor;
  let codexResponseText;

  beforeEach(async () => {
    vi.resetModules();
    vi.resetAllMocks();
    delete global.__quotaAutoPing;

    ({ getCodexUsage } = await import("open-sse/services/usage/codex.js"));
    ({ getClaudeUsage } = await import("open-sse/services/usage/claude.js"));
    ({ getExecutor } = await import("open-sse/executors/index.js"));
    ({ runQuotaAutoPingTick, configureQuotaAutoPing, stopQuotaAutoPing } = await import("../../src/shared/services/quotaAutoPing.js"));

    deps = {
      getSettings: vi.fn(),
      getProviderConnectionById: vi.fn(),
      updateProviderConnection: vi.fn(),
      resolveConnectionProxyConfig: vi.fn().mockResolvedValue({}),
      refreshAndUpdateCredentials: vi.fn(async (connection) => ({ connection, refreshed: false })),
      proxyAwareFetch: vi.fn().mockResolvedValue({ ok: true }),
      getExecutor: vi.fn(() => ({
        execute: vi.fn().mockResolvedValue({ response: { ok: true, text: codexResponseText } }),
      })),
    };
    codexResponseText = vi.fn().mockResolvedValue("");
    getExecutor.mockReturnValue({
      execute: vi.fn().mockResolvedValue({ response: { ok: true, text: codexResponseText } }),
    });
    state = { running: false, resetCache: {}, failureCache: {} };
    vi.setSystemTime(new Date("2026-01-01T12:00:00.000Z"));
  });

  afterEach(async () => {
    await stopQuotaAutoPing();
    vi.useRealTimers();
    delete global.__quotaAutoPing;
  });

  function setAccounts(...rows) {
    deps.getProviderConnectionById.mockImplementation(async id => {
      const current = rows.find(row => row.id === id);
      return current && { isActive: true, ...current };
    });
  }

  function codexAccount(fields) {
    setAccounts({ id: "codex-1", provider: "codex", authType: "oauth", accessToken: "token", ...fields });
  }

  it("shares four rolling slots across providers, isolates failures and never admits a second tick", async () => {
    vi.useFakeTimers({ now: new Date("2026-01-01T12:00:00Z") });
    const claude = ["held", "bad", "third", "fourth"];
    const codex = ["fifth", "sixth"];
    const gates = new Map([...claude, ...codex].map(id => [id, Promise.withResolvers()]));
    const enabled = ids => Object.fromEntries(ids.map(id => [id, true]));
    deps.getSettings.mockResolvedValue({
      claudeAutoPing: { connections: enabled(claude) }, codexAutoPing: { connections: enabled(codex) },
    });
    setAccounts(...Array.from(gates.keys(), id => ({
      id, provider: claude.includes(id) ? "claude" : "codex", authType: "oauth",
      accessToken: id, providerSpecificData: { workspaceId: id, connectionProxyUrl: `https://${id}.invalid` },
    })));
    deps.resolveConnectionProxyConfig.mockImplementation(async data => ({
      ...data, connectionProxyEnabled: true, strictProxy: true,
    }));
    for (const id of codex) state.resetCache[`codex:${id}`] = "2026-01-01T17:00:00.000Z";
    const visits = [];
    const probe = async (token, proxy, options) => {
      visits.push([token, proxy.connectionProxyUrl, proxy.strictProxy, options?.accountId]);
      await gates.get(token).promise;
      if (token === "bad") throw new Error("quota unavailable");
      return { quotas: claude.includes(token)
        ? { "session (5h)": { resetAt: "2026-01-01T12:00:00.000Z" } }
        : { session: { resetAt: "2026-01-01T17:01:00.000Z" } } };
    };
    getClaudeUsage.mockImplementation(probe);
    getCodexUsage.mockImplementation(probe);
    const commit = Promise.withResolvers();
    deps.updateProviderConnection.mockImplementation(async id => {
      if (id === "fifth") await commit.promise;
      return { id };
    });

    const tick = runQuotaAutoPingTick(deps, state);
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(runQuotaAutoPingTick(deps, state)).toBe(tick);
      expect(visits.map(([id]) => id)).toEqual(claude);
      gates.get("bad").resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(visits.at(-1)[0]).toBe("fifth");
      gates.get("fifth").resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(deps.updateProviderConnection).toHaveBeenCalledOnce();
      expect(visits).toHaveLength(5);
      commit.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(visits).toEqual(Array.from(gates.keys(), id =>
        [id, `https://${id}.invalid`, true, codex.includes(id) ? id : undefined]));
    } finally {
      commit.resolve();
      for (const gate of gates.values()) gate.resolve();
      await tick;
    }

    expect(deps.updateProviderConnection.mock.calls.map(([id]) => id).sort()).toEqual(["fifth", "fourth", "held", "sixth", "third"]);
    expect(deps.proxyAwareFetch.mock.calls.map(([, options, proxy]) =>
      [options.headers.Authorization, proxy.connectionProxyUrl])).toEqual(
      ["held", "third", "fourth"].map(id => [`Bearer ${id}`, `https://${id}.invalid`]));
    expect(deps.getExecutor).toHaveBeenCalledTimes(2);
    for (const { value } of deps.getExecutor.mock.results) {
      expect(value.execute).toHaveBeenCalledOnce();
      const [{ credentials, proxyOptions }] = value.execute.mock.calls[0];
      expect(proxyOptions.connectionProxyUrl).toBe(`https://${credentials.connectionId}.invalid`);
    }
    deps.getSettings.mockResolvedValue({ claudeAutoPing: { connections: { bad: true } } });
    await runQuotaAutoPingTick(deps, state);
    expect(visits).toHaveLength(6);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not refresh accounts capped or opted out while queued, or append new opt-ins to a running scan", async () => {
    vi.useFakeTimers();
    const active = ["one", "two", "three", "four"];
    const rows = [...active, "capped", "disabled", "new"].map(id => ({
      id, provider: "codex", authType: "oauth", accessToken: id,
    }));
    setAccounts(...rows);
    const enabled = Object.fromEntries(rows.map(({ id }) => [id, id !== "new"]));
    deps.getSettings.mockImplementation(async () => ({ codexAutoPing: { connections: { ...enabled } } }));
    const held = Promise.withResolvers();
    getCodexUsage.mockReturnValue(held.promise);
    const tick = runQuotaAutoPingTick(deps, state);
    await vi.advanceTimersByTimeAsync(0);
    rows.find(row => row.id === "capped").quotaCaps = { weekly: 90 };
    enabled.disabled = false;
    enabled.new = true;
    held.resolve({});
    await tick;
    expect(deps.refreshAndUpdateCredentials.mock.calls.map(([row]) => row.id)).toEqual(active);
    expect(getCodexUsage).toHaveBeenCalledTimes(active.length);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops queued probes, cancels private reads and drains the shared Claude read without pinging", async () => {
    vi.useFakeTimers();
    const ids = ["second", "third", "fourth", "queued"];
    deps.getSettings.mockResolvedValue({
      claudeAutoPing: { connections: { shared: true } },
      codexAutoPing: { connections: Object.fromEntries(ids.map(id => [id, true])) },
    });
    setAccounts(
      { id: "shared", provider: "claude", authType: "oauth", accessToken: "shared" },
      ...ids.map(id => ({ id, provider: "codex", authType: "oauth", accessToken: id })),
    );
    const shared = Promise.withResolvers();
    getClaudeUsage.mockReturnValue(shared.promise);
    const aborted = [];
    getCodexUsage.mockImplementation((token, _proxy, { signal }) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => { aborted.push(token); reject(signal.reason); }, { once: true });
    }));
    const tick = runQuotaAutoPingTick(deps);
    await vi.advanceTimersByTimeAsync(0);
    let drained = false;
    const stop = stopQuotaAutoPing({ drain: true }).then(() => { drained = true; });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(aborted).toEqual(ids.slice(0, 3));
      expect(vi.getTimerCount()).toBe(0);
      expect(drained).toBe(false);
    } finally {
      shared.resolve({ quotas: { "session (5h)": { resetAt: "2026-01-01T12:00:00.000Z" } } });
      await Promise.all([tick, stop]);
    }
    expect(getCodexUsage).toHaveBeenCalledTimes(3);
    expect(deps.proxyAwareFetch).not.toHaveBeenCalled();
    expect(deps.getExecutor).not.toHaveBeenCalled();
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
    expect(global.__quotaAutoPing.failureCache).toEqual({});
  });

  it("bounds private quota reads and stalled generation bodies and releases their deadlines", async () => {
    vi.useFakeTimers({ now: new Date("2026-01-01T12:00:00Z") });
    deps.getSettings.mockResolvedValue({
      claudeAutoPing: { connections: { stalled: true } }, codexAutoPing: { connections: { slow: true } },
    });
    setAccounts(
      { id: "stalled", provider: "claude", authType: "oauth", accessToken: "a" },
      { id: "slow", provider: "codex", authType: "oauth", accessToken: "b" },
    );
    getClaudeUsage.mockResolvedValue({ quotas: { "session (5h)": { resetAt: "2026-01-01T12:00:00.000Z" } } });
    getCodexUsage.mockImplementation((_token, _proxy, { signal }) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({ cancel }));
    deps.proxyAwareFetch.mockResolvedValue(response);

    const tick = runQuotaAutoPingTick(deps, state);
    await vi.advanceTimersByTimeAsync(UPSTREAM_QUOTA_TIMEOUT_MS);
    expect(Object.keys(state.failureCache)).toEqual(["codex:slow"]);
    expect(cancel).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    await tick;
    expect(cancel).toHaveBeenCalledOnce();
    expect(response.body.locked).toBe(false);
    expect(deps.proxyAwareFetch).toHaveBeenCalledOnce();
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
    expect(Object.keys(state.failureCache)).toContain("claude:stalled");
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ["opt-out", {}], ["cap", { quotaCaps: { weekly: 70 } }], ["deactivation", { isActive: false }],
    ["credential change", { accessToken: "replacement" }], ["refresh token change", { refreshToken: "replacement" }],
    ["proxy change", { providerSpecificData: { connectionProxyUrl: "https://other.invalid" } }],
    ["same reset accepted", { lastPingedResetKey: "2026-01-01T17:01:00.000Z" }],
    ["recent ping", { lastPingAt: "2026-01-01T11:59:00.000Z" }],
  ])("rechecks %s while usage is pending before admitting a generation", async (edit, patch) => {
    const row = { id: "one", provider: "codex", authType: "oauth", accessToken: "token" };
    setAccounts(row);
    const connections = { one: true };
    deps.getSettings.mockImplementation(async () => ({ codexAutoPing: { connections: { ...connections } } }));
    state.resetCache["codex:one"] = "2026-01-01T17:00:00.000Z";
    const pending = Promise.withResolvers();
    const admitted = Promise.withResolvers();
    getCodexUsage.mockImplementation(() => { admitted.resolve(); return pending.promise; });

    const tick = runQuotaAutoPingTick(deps, state);
    await admitted.promise;
    if (edit === "opt-out") connections.one = false;
    else Object.assign(row, patch);
    pending.resolve({ quotas: { session: { resetAt: "2026-01-01T17:01:00.000Z" } } });
    await tick;
    expect(deps.getExecutor).not.toHaveBeenCalled();
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
  });

  it.each(["claude", "codex"])("skips opted-in %s accounts with quota caps before any network access", async provider => {
    deps.getSettings.mockResolvedValue({ [provider + "AutoPing"]: { connections: { one: true } } });
    setAccounts(
      { id: "one", provider, authType: "oauth", accessToken: "token", quotaCaps: { weekly: 70 } },
      { id: "peer", provider, authType: "oauth", accessToken: "other" },
    );
    await runQuotaAutoPingTick(deps, state);
    for (const call of [deps.resolveConnectionProxyConfig, deps.refreshAndUpdateCredentials, getClaudeUsage, getCodexUsage,
      deps.proxyAwareFetch, deps.getExecutor, deps.updateProviderConnection]) expect(call).not.toHaveBeenCalled();
  });

  it.each(["refresh", "usage"])("does not ping if caps were added during %s", async phase => {
    const row = { id: "one", provider: "codex", authType: "oauth", isActive: true, accessToken: "token" };
    const capped = { ...row, quotaCaps: { session: 10 } };
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { one: true } } });
    deps.getProviderConnectionById.mockResolvedValueOnce(row).mockResolvedValue(capped);
    if (phase === "refresh") deps.refreshAndUpdateCredentials.mockResolvedValueOnce({ connection: capped });
    state.resetCache["codex:one"] = "2026-01-01T17:00:00.000Z";
    getCodexUsage.mockResolvedValue({ quotas: { session: { used: 11, total: 100, resetAt: "2026-01-01T17:01:00.000Z" } } });
    await runQuotaAutoPingTick(deps, state);
    expect(getCodexUsage).toHaveBeenCalledTimes(phase === "refresh" ? 0 : 1);
    expect(deps.getExecutor).not.toHaveBeenCalled();
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("does not ping Codex when setting is absent", async () => {
    deps.getSettings.mockResolvedValue({});

    await runQuotaAutoPingTick(deps, state);

    expect(deps.getProviderConnectionById).not.toHaveBeenCalled();
    expect(deps.proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("starts the scheduler only when an account opts in", () => {
    vi.useFakeTimers();

    configureQuotaAutoPing({ codexAutoPing: { connections: {} } });
    expect(vi.getTimerCount()).toBe(0);

    configureQuotaAutoPing({ codexAutoPing: { connections: { "codex-1": true } } });
    expect(vi.getTimerCount()).toBe(1);
  });

  it("stops the scheduler when the last account opts out", () => {
    vi.useFakeTimers();
    configureQuotaAutoPing({ claudeAutoPing: { connections: { "claude-1": true } } });

    configureQuotaAutoPing({ claudeAutoPing: { connections: { "claude-1": false } } });

    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not ping Codex on the first resetAt observation", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    codexAccount();
    getCodexUsage.mockResolvedValue({
      quotas: { session: { used: 1, resetAt: "2026-01-01T13:00:00.000Z" } },
    });

    await runQuotaAutoPingTick(deps, state);

    expect(deps.getExecutor).not.toHaveBeenCalled();
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
    expect(state.resetCache["codex:codex-1"]).toBe("2026-01-01T13:00:00.000Z");
  });

  it("sends Codex ping when session resetAt slides", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    codexAccount();
    state.resetCache["codex:codex-1"] = "2026-01-01T17:00:00.000Z";
    getCodexUsage.mockResolvedValue({
      quotas: { session: { used: 1, total: 100, remaining: 99, resetAt: "2026-01-01T17:01:00.000Z" } },
    });

    await runQuotaAutoPingTick(deps, state);

    const executor = deps.getExecutor.mock.results[0].value;
    expect(executor.execute).toHaveBeenCalledTimes(1);
    expect(deps.updateProviderConnection).toHaveBeenCalledWith("codex-1", expect.objectContaining({
      lastPingedResetAt: "2026-01-01T17:01:00.000Z",
      lastPingedResetKey: "2026-01-01T17:01:00.000Z",
    }), expect.any(Object));
  });

  it("does not ping Codex when resetAt is stable", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    codexAccount();
    state.resetCache["codex:codex-1"] = "2026-01-01T17:00:00.000Z";
    getCodexUsage.mockResolvedValue({
      quotas: { session: { used: 1, total: 100, remaining: 99, resetAt: "2026-01-01T17:00:00.000Z" } },
    });

    await runQuotaAutoPingTick(deps, state);

    expect(deps.getExecutor).not.toHaveBeenCalled();
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("does not repeat Codex ping inside the minimum ping interval", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    codexAccount({ lastPingAt: "2026-01-01T11:55:00.000Z" });
    state.resetCache["codex:codex-1"] = "2026-01-01T17:00:00.000Z";
    getCodexUsage.mockResolvedValue({
      quotas: { session: { used: 1, total: 100, remaining: 99, resetAt: "2026-01-01T17:01:00.000Z" } },
    });

    await runQuotaAutoPingTick(deps, state);

    expect(deps.getExecutor).not.toHaveBeenCalled();
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("does not ping Codex just because reported usage is zero", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    codexAccount();
    getCodexUsage.mockResolvedValue({
      quotas: { session: { used: 0, resetAt: "2026-01-01T17:00:00.000Z" } },
    });

    await runQuotaAutoPingTick(deps, state);

    expect(deps.getExecutor).not.toHaveBeenCalled();
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
    expect(state.resetCache["codex:codex-1"]).toBe("2026-01-01T17:00:00.000Z");
  });

  it("does not ping Codex when weekly quota is exhausted", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    codexAccount();
    state.resetCache["codex:codex-1"] = "2026-01-01T17:00:00.000Z";
    getCodexUsage.mockResolvedValue({
      quotas: {
        session: { used: 0, total: 100, remaining: 100, resetAt: "2026-01-01T17:01:00.000Z" },
        weekly: { used: 100, total: 100, remaining: 0, resetAt: "2026-01-03T12:00:00.000Z" },
      },
    });

    await runQuotaAutoPingTick(deps, state);

    expect(deps.getExecutor).not.toHaveBeenCalled();
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("does not ping Codex when monthly quota is exhausted", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    codexAccount();
    state.resetCache["codex:codex-1"] = "2026-01-01T17:00:00.000Z";
    getCodexUsage.mockResolvedValue({
      quotas: {
        session: { used: 0, total: 100, remaining: 100, resetAt: "2026-01-01T17:01:00.000Z" },
        monthly: { used: 100, total: 100, remaining: 0, resetAt: "2026-02-01T00:00:00.000Z" },
      },
    });

    await runQuotaAutoPingTick(deps, state);

    expect(deps.getExecutor).not.toHaveBeenCalled();
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("does not ping Codex when session quota is exhausted", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    codexAccount();
    state.resetCache["codex:codex-1"] = "2026-01-01T17:00:00.000Z";
    getCodexUsage.mockResolvedValue({
      quotas: { session: { used: 100, total: 100, remaining: 0, resetAt: "2026-01-01T17:01:00.000Z" } },
    });

    await runQuotaAutoPingTick(deps, state);

    expect(deps.getExecutor).not.toHaveBeenCalled();
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("sends one tiny request on a currently supported Codex model through the executor", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    codexAccount({ providerSpecificData: { workspaceId: "ws-1" } });
    state.resetCache["codex:codex-1"] = "2026-01-01T17:00:00.000Z";
    getCodexUsage.mockResolvedValue({
      quotas: { session: { used: 1, total: 100, remaining: 99, resetAt: "2026-01-01T17:01:00.000Z" } },
    });

    await runQuotaAutoPingTick(deps, state);

    const executor = deps.getExecutor.mock.results[0].value;
    expect(deps.getExecutor).toHaveBeenCalledWith("codex");
    expect(executor.execute.mock.calls[0][0].attemptBudget.canRetry(503)).toBe(false);
    expect(executor.execute).toHaveBeenCalledWith(expect.objectContaining({
      model: "gpt-6-luna",
      stream: true,
      credentials: expect.objectContaining({
        accessToken: "token",
        connectionId: "codex-1",
        providerSpecificData: { workspaceId: "ws-1" },
      }),
      body: {
        model: "gpt-6-luna",
        input: [{
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: "hi" }],
        }],
        instructions: "Reply with OK.",
        reasoning: { effort: "none", summary: "auto" },
        store: false,
        stream: true,
      },
    }));
    expect(codexResponseText).toHaveBeenCalledTimes(1);
    expect(deps.updateProviderConnection).toHaveBeenCalledWith("codex-1", expect.objectContaining({
      lastPingedResetAt: "2026-01-01T17:01:00.000Z",
      lastPingedResetKey: "2026-01-01T17:01:00.000Z",
    }), expect.any(Object));
  });

  it("does not ping same Codex reset twice when seconds drift", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    codexAccount({ lastPingedResetAt: "2026-01-01T11:59:44.000Z" });
    state.resetCache["codex:codex-1"] = "2026-01-01T11:59:44.000Z";
    getCodexUsage.mockResolvedValue({
      quotas: { session: { used: 0, total: 100, remaining: 100, resetAt: "2026-01-01T11:59:47.000Z" } },
    });

    await runQuotaAutoPingTick(deps, state);

    expect(deps.getExecutor).not.toHaveBeenCalled();
  });

  it("skips non-OAuth Codex connections", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    codexAccount({ authType: "apikey" });

    await runQuotaAutoPingTick(deps, state);

    expect(getCodexUsage).not.toHaveBeenCalled();
    expect(deps.getExecutor).not.toHaveBeenCalled();
  });

  it.each([10, 30, 54])("catches an observed Claude reset when its next tick is %s seconds late", async seconds => {
    const connection = { id: "claude-1", provider: "claude", authType: "oauth", accessToken: "token" };
    deps.getSettings.mockResolvedValue({ claudeAutoPing: { connections: { "claude-1": true } } });
    setAccounts(connection);
    deps.updateProviderConnection.mockImplementation(async (_id, patch) => Object.assign(connection, patch));
    getClaudeUsage.mockReset()
      .mockResolvedValueOnce({ quotas: { "session (5h)": { resetAt: "2026-01-01T12:00:00.000Z" } } })
      .mockResolvedValue({ quotas: { "session (5h)": { resetAt: "2026-01-01T17:00:00.000Z" } } });
    vi.setSystemTime(new Date(`2026-01-01T11:59:${seconds}.000Z`));
    await runQuotaAutoPingTick(deps, state);
    expect(deps.proxyAwareFetch).not.toHaveBeenCalled();

    vi.setSystemTime(new Date(`2026-01-01T12:00:${seconds}.000Z`));
    await runQuotaAutoPingTick(deps, state);
    expect(deps.proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(connection.lastPingedResetKey).toBe("2026-01-01T12:00:00.000Z");
    expect(state.resetCache["claude:claude-1"]).toBe("2026-01-01T17:00:00.000Z");

    vi.setSystemTime(new Date("2026-01-01T12:01:59.000Z"));
    await runQuotaAutoPingTick(deps, state);
    expect(deps.proxyAwareFetch).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date("2026-01-01T17:00:30.000Z"));
    getClaudeUsage.mockResolvedValue({ quotas: { "session (5h)": { resetAt: "2026-01-01T22:00:00.000Z" } } });
    await runQuotaAutoPingTick(deps, state);
    expect(deps.proxyAwareFetch).toHaveBeenCalledTimes(2);
    expect(connection.lastPingedResetKey).toBe("2026-01-01T17:00:00.000Z");
  });

  it.each(["HTTP", "transport"])("retains a missed Claude deadline across %s failure until cooldown retry succeeds", async failure => {
    const connection = { id: "claude-1", provider: "claude", authType: "oauth", accessToken: "token" };
    deps.getSettings.mockResolvedValue({ claudeAutoPing: { connections: { "claude-1": true } } });
    setAccounts(connection);
    state.resetCache["claude:claude-1"] = "2026-01-01T12:00:00.000Z";
    getClaudeUsage.mockResolvedValue({ quotas: { "session (5h)": { resetAt: "2026-01-01T17:00:00.000Z" } } });
    if (failure === "HTTP") deps.proxyAwareFetch.mockResolvedValueOnce({ ok: false });
    else deps.proxyAwareFetch.mockRejectedValueOnce(new Error("connection reset"));
    vi.setSystemTime(new Date("2026-01-01T12:00:30.000Z"));
    await runQuotaAutoPingTick(deps, state);
    expect(deps.proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
    expect(state.resetCache["claude:claude-1"]).toBe("2026-01-01T12:00:00.000Z");

    vi.setSystemTime(new Date("2026-01-01T12:01:30.000Z"));
    await runQuotaAutoPingTick(deps, state);
    expect(deps.proxyAwareFetch).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date("2026-01-01T12:16:00.000Z"));
    await runQuotaAutoPingTick(deps, state);
    expect(deps.proxyAwareFetch).toHaveBeenCalledTimes(2);
    expect(deps.updateProviderConnection).toHaveBeenCalledWith("claude-1", expect.objectContaining({
      lastPingedResetKey: "2026-01-01T12:00:00.000Z",
    }), expect.any(Object));
    expect(state.resetCache["claude:claude-1"]).toBe("2026-01-01T17:00:00.000Z");
  });

  it("does not catch up an observed Claude deadline that was already accepted", async () => {
    deps.getSettings.mockResolvedValue({ claudeAutoPing: { connections: { "claude-1": true } } });
    setAccounts({
      id: "claude-1", provider: "claude", authType: "oauth", accessToken: "token",
      lastPingedResetKey: "2026-01-01T12:00:00.000Z",
    });
    state.resetCache["claude:claude-1"] = "2026-01-01T12:00:00.000Z";
    getClaudeUsage.mockResolvedValue({ quotas: { "session (5h)": { resetAt: "2026-01-01T17:00:00.000Z" } } });
    vi.setSystemTime(new Date("2026-01-01T12:00:30.000Z"));
    await runQuotaAutoPingTick(deps, state);
    expect(deps.proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("keeps Claude session quota key behavior", async () => {
    deps.getSettings.mockResolvedValue({ claudeAutoPing: { connections: { "claude-1": true } } });
    setAccounts({ id: "claude-1", provider: "claude", authType: "oauth", accessToken: "token" });
    getClaudeUsage.mockResolvedValue({
      quotas: { "session (5h)": { resetAt: "2026-01-01T11:59:00.000Z" } },
    });

    await runQuotaAutoPingTick(deps, state);

    expect(deps.proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(deps.proxyAwareFetch.mock.calls[0][1].body)).toMatchObject({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 1,
      messages: [{ role: "user", content: "hi" }],
    });
  });
});
