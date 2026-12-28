import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { UPSTREAM_QUOTA_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";

vi.mock("open-sse/index.js", () => ({}), { virtual: true });

vi.mock("@/lib/db/index.js", () => ({ getDisabledByProvider: async () => [] }));
vi.mock("@/lib/db/driver.js", () => ({ getAdapterSync: () => ({}) }));
vi.mock("@/lib/db/helpers/codexResetLease.js", () => ({
  acquireCodexResetLease: () => ({ isCurrent: () => true, release: vi.fn() }),
}));
vi.mock("open-sse/services/codexModels.js", () => ({
  resolveCodexModels: async () => ({ complete: true, models: [{ id: "gpt-6-luna", kind: "llm", supported_in_api: true }] }),
}));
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
  const sent = () => deps.updateProviderConnection.mock.calls.filter(([, patch]) => patch.lastPingAt);
  const claudeResponse = () => Response.json({ type: "message", stop_reason: "end_turn", content: [{ type: "text", text: "OK" }] });
  const claudeSession = (resetAt, extra = {}) => ({ quotas: { "session (5h)": { used: 0, total: 100, resetAt, ...extra } } });
  const codexResponse = () => new Response('data: {"type":"response.completed","response":{"status":"completed"}}\n\ndata: [DONE]\n\n');

  const previous = Object.getOwnPropertyDescriptor(global, "__quotaAutoPing");
  beforeAll(async () => {
    vi.resetModules();
    delete global.__quotaAutoPing;
    ({ getCodexUsage } = await import("open-sse/services/usage/codex.js"));
    ({ getClaudeUsage } = await import("open-sse/services/usage/claude.js"));
    ({ runQuotaAutoPingTick, configureQuotaAutoPing, stopQuotaAutoPing } = await import("../../src/shared/services/quotaAutoPing.js"));
  });
  afterAll(() => {
    if (previous) Object.defineProperty(global, "__quotaAutoPing", previous);
    else delete global.__quotaAutoPing;
    vi.resetModules();
  });

  beforeEach(() => {
    vi.resetAllMocks();
    Object.assign(global.__quotaAutoPing, { stopped: false, draining: false, resetCache: {}, failureCache: {}, owners: {} });
    deps = {
      getSettings: vi.fn(),
      getProviderConnectionById: vi.fn(),
      updateProviderConnection: vi.fn(),
      resolveConnectionProxyConfig: vi.fn().mockResolvedValue({}),
      refreshAndUpdateCredentials: vi.fn(async (connection) => ({ connection, refreshed: false })),
      proxyAwareFetch: vi.fn(async () => claudeResponse()),
      getExecutor: vi.fn(() => ({
        execute: vi.fn(async () => ({ response: codexResponse() })),
      })),
    };
    state = { running: false, resetCache: {}, failureCache: {} };
    vi.setSystemTime(new Date("2026-01-01T12:00:00.000Z"));
  });

  afterEach(async () => {
    await stopQuotaAutoPing();
    vi.useRealTimers();
  });

  function setAccounts(...rows) {
    deps.updateProviderConnection.mockImplementation(async (id, patch) => Object.assign(rows.find(row => row.id === id), patch));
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
      if (claude.includes(token) && visits.some(([visited]) => visited === token)) {
        return claudeSession("2026-01-01T17:00:00.000Z", { isActive: true });
      }
      visits.push([token, proxy.connectionProxyUrl, proxy.strictProxy, options?.accountId]);
      await gates.get(token).promise;
      if (token === "bad") throw new Error("quota unavailable");
      return claude.includes(token)
        ? claudeSession("2026-01-01T12:00:00.000Z")
        : { quotas: { session: { used: 0, total: 100, resetAt: "2026-01-01T17:01:00.000Z" } } };
    };
    getClaudeUsage.mockImplementation(probe);
    getCodexUsage.mockImplementation(probe);
    const commit = Promise.withResolvers();
    const save = deps.updateProviderConnection.getMockImplementation();
    deps.updateProviderConnection.mockImplementation(async (id, patch) => {
      if (id === "fifth" && patch.lastPingAt) await commit.promise;
      return save(id, patch);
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
      expect(sent()).toHaveLength(1);
      expect(visits.map(([id]) => id)).toEqual([...claude, "fifth", "fifth"]);
      commit.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(visits.map(([id]) => id)).toEqual([...claude, "fifth", "fifth", "sixth"]);
    } finally {
      commit.resolve();
      for (const gate of gates.values()) gate.resolve();
      await tick;
    }

    expect(sent().map(([id]) => id).sort()).toEqual(["fifth", "fourth", "held", "sixth", "third"]);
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
    expect(visits).toEqual([...claude, "fifth", "fifth", "sixth", "sixth"].map(id =>
      [id, `https://${id}.invalid`, true, codex.includes(id) ? id : undefined]));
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

  it("stops queued probes and cancels both providers' private reads without pinging", async () => {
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
    const aborted = [];
    const observe = (token, _proxy, { signal }) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => { aborted.push(token); reject(signal.reason); }, { once: true });
    });
    getCodexUsage.mockImplementation(observe);
    getClaudeUsage.mockImplementation(observe);
    const tick = runQuotaAutoPingTick(deps);
    await vi.advanceTimersByTimeAsync(0);
    const stop = stopQuotaAutoPing({ drain: true });
    expect(aborted).toEqual(["shared", ...ids.slice(0, 3)]);
    await Promise.all([tick, stop]);
    expect(vi.getTimerCount()).toBe(0);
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
    getClaudeUsage.mockResolvedValue(claudeSession("2026-01-01T12:00:00.000Z"));
    getCodexUsage.mockImplementation((_token, _proxy, { signal }) => new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason), { once: true });
    }));
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({ cancel }));
    deps.proxyAwareFetch.mockResolvedValue(response);

    const tick = runQuotaAutoPingTick(deps, state);
    await vi.advanceTimersByTimeAsync(UPSTREAM_QUOTA_TIMEOUT_MS);
    await tick;
    expect(Object.keys(state.failureCache).sort()).toEqual(["claude:stalled", "codex:slow"]);
    expect(cancel).toHaveBeenCalledOnce();
    expect(response.body.locked).toBe(false);
    expect(deps.proxyAwareFetch).toHaveBeenCalledOnce();
    expect(sent()).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ["opt-out", {}], ["cap", { quotaCaps: { weekly: 70 } }], ["deactivation", { isActive: false }],
    ["pause", { pausedUntil: "2026-01-01T13:00:00+00:00" }],
    ["account lock", { rateLimitedUntil: "2026-01-01T13:00:00Z" }],
    ["model lock", { "modelLock_gpt-6-luna": "2026-01-01T12:00:30Z" }],
    ["model disabled", { providerSpecificData: { enabledModels: ["different"] } }],
    ["policy denial", { testStatus: "restricted" }], ["reauth required", { testStatus: "needs_reauth" }],
    ["credential ABA", { credentialEpoch: "replacement" }],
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
    pending.resolve({ quotas: { session: { used: 0, total: 100, resetAt: "2026-01-01T17:01:00.000Z" } } });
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
    deps.getProviderConnectionById.mockResolvedValue(row);
    if (phase === "refresh") deps.refreshAndUpdateCredentials.mockResolvedValueOnce({ connection: capped });
    else getCodexUsage.mockImplementationOnce(async () => {
      deps.getProviderConnectionById.mockResolvedValue(capped);
      return { quotas: { session: { used: 11, total: 100, resetAt: "2026-01-01T17:01:00.000Z" } } };
    });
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

    configureQuotaAutoPing({ codexAutoPing: { connections: [true] }, claudeAutoPing: { connections: { one: "true" } } });
    expect(vi.getTimerCount()).toBe(0);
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
      quotas: { session: { used: 1, total: 100, resetAt: "2026-01-01T13:00:00.000Z" } },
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
      quotas: { session: { used: 0, total: 100, remaining: 100, resetAt: "2026-01-01T17:01:00.000Z" } },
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
      quotas: { session: { used: 0, total: 100, remaining: 100, resetAt: "2026-01-01T17:01:00.000Z" } },
    });

    await runQuotaAutoPingTick(deps, state);

    expect(deps.getExecutor).not.toHaveBeenCalled();
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("does not ping Codex just because reported usage is zero", async () => {
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { "codex-1": true } } });
    codexAccount();
    getCodexUsage.mockResolvedValue({
      quotas: { session: { used: 0, total: 100, resetAt: "2026-01-01T17:00:00.000Z" } },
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
      quotas: { session: { used: 0, total: 100, remaining: 100, resetAt: "2026-01-01T17:01:00.000Z" } },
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
        max_output_tokens: 16,
        reasoning: { effort: "none" },
        store: false,
        stream: true,
      },
    }));
    expect((await executor.execute.mock.results[0].value).response.bodyUsed).toBe(true);
    expect(deps.updateProviderConnection).toHaveBeenCalledWith("codex-1", expect.objectContaining({
      lastPingedResetAt: "2026-01-01T17:01:00.000Z",
      lastPingedResetKey: "2026-01-01T17:01:00.000Z",
    }), expect.any(Object));
  });

  it.each([
    ["in-band error", 'data: {"type":"error","error":{"code":"usage_limit_reached"}}\n\n'],
    ["truncated", 'data: {"type":"response.created"}\n\n'],
    ["incomplete", 'data: {"type":"response.incomplete"}\n\n'],
    ["sentinel only", "data: [DONE]\n\n"],
  ])("does not mark a Codex 200 with %s as completed or replay a sliding reset", async (_kind, body) => {
    const row = { id: "one", provider: "codex", authType: "oauth", accessToken: "token" };
    setAccounts(row);
    deps.getSettings.mockResolvedValue({ codexAutoPing: { connections: { one: true } } });
    state.resetCache["codex:one"] = "2026-01-01T17:00:00.000Z";
    const first = { quotas: { session: { used: 0, total: 100, resetAt: "2026-01-01T17:01:00.000Z" } } };
    getCodexUsage.mockResolvedValueOnce(first).mockResolvedValueOnce(first)
      .mockResolvedValueOnce({ quotas: { session: { used: 0, total: 100, resetAt: "2026-01-01T17:20:00.000Z" } } });
    const execute = vi.fn(async () => ({ response: new Response(body) }));
    deps.getExecutor.mockReturnValue({ execute });
    await runQuotaAutoPingTick(deps, state);
    vi.setSystemTime(new Date("2026-01-01T12:20:00.000Z"));
    await runQuotaAutoPingTick(deps, state);
    expect(execute).toHaveBeenCalledOnce();
    expect(row.quotaPingAttempt.status).toBe("unconfirmed");
    expect(row.lastPingedResetAt).toBeUndefined();
  });

  it.each([
    ["just before reset", "2026-01-01T12:00:03Z", {}],
    ["stale reset", "2026-01-01T09:00:00Z", {}],
    ["already active", "2026-01-01T12:00:00Z", { isActive: true }],
    ["unknown usage", "2026-01-01T12:00:00Z", { used: null }],
    ["exhausted session", "2026-01-01T12:00:00Z", { used: 100, remainingPercentage: 0 }],
  ])("does not submit a Claude generation on %s", async (_kind, reset, fields) => {
    setAccounts({ id: "one", provider: "claude", authType: "oauth", accessToken: "token" });
    deps.getSettings.mockResolvedValue({ claudeAutoPing: { connections: { one: true } } });
    getClaudeUsage.mockResolvedValue(claudeSession(reset, fields));
    await runQuotaAutoPingTick(deps, state);
    expect(deps.proxyAwareFetch).not.toHaveBeenCalled();
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("honors a weekly Claude block, and an active pause before any token or quota request", async () => {
    const row = { id: "one", provider: "claude", authType: "oauth", accessToken: "token", pausedUntil: "2026-01-01T13:01:00+01:00" };
    setAccounts(row);
    deps.getSettings.mockResolvedValue({ claudeAutoPing: { connections: { one: true } } });
    await runQuotaAutoPingTick(deps, state);
    expect(deps.refreshAndUpdateCredentials).not.toHaveBeenCalled();
    expect(getClaudeUsage).not.toHaveBeenCalled();
    vi.setSystemTime(new Date(row.pausedUntil));
    const measurement = claudeSession("2026-01-01T12:01:00Z");
    measurement.quotas["weekly (7d)"] = { used: 100, total: 100, remainingPercentage: 0, resetAt: "2026-01-02T00:00:00Z" };
    getClaudeUsage.mockResolvedValue(measurement);
    await runQuotaAutoPingTick(deps, state);
    expect(getClaudeUsage).toHaveBeenCalledOnce();
    expect(deps.proxyAwareFetch).not.toHaveBeenCalled();
    expect(row.pausedUntil).toBe("2026-01-01T13:01:00+01:00");
  });

  it("releases a losing pre-delivery claim when an operator pauses while it commits", async () => {
    const row = { id: "one", provider: "claude", authType: "oauth", accessToken: "token" };
    setAccounts(row);
    deps.getSettings.mockResolvedValue({ claudeAutoPing: { connections: { one: true } } });
    getClaudeUsage.mockResolvedValueOnce(claudeSession("2026-01-01T12:00:00Z"))
      .mockResolvedValueOnce(claudeSession("2026-01-01T12:00:00Z"))
      .mockResolvedValueOnce(claudeSession("2026-01-01T17:00:00Z", { isActive: true }));
    deps.updateProviderConnection.mockImplementationOnce(async (_id, patch) =>
      Object.assign(row, patch, { pausedUntil: "2026-01-01T12:01:00Z" }));
    await runQuotaAutoPingTick(deps, state);
    expect(deps.proxyAwareFetch).not.toHaveBeenCalled();
    expect(row.quotaPingAttempt).toBeNull();
    vi.setSystemTime(new Date(row.pausedUntil));
    await runQuotaAutoPingTick(deps, state);
    expect(deps.proxyAwareFetch).toHaveBeenCalledOnce();
    expect(row.lastPingedResetKey).toBe("2026-01-01T12:00:00.000Z");
  });

  it("discards a previous registration's observed reset after a same-ID replacement", async () => {
    const row = { id: "one", provider: "claude", authType: "oauth", accessToken: "token" };
    setAccounts(row);
    deps.getSettings.mockResolvedValue({ claudeAutoPing: { connections: { one: true } } });
    getClaudeUsage.mockResolvedValueOnce(claudeSession("2026-01-01T12:01:00Z"))
      .mockResolvedValueOnce(claudeSession("2026-01-01T17:01:00Z"));
    await runQuotaAutoPingTick(deps, state);
    row.credentialEpoch = "new";
    vi.setSystemTime(new Date("2026-01-01T12:01:01Z"));
    await runQuotaAutoPingTick(deps, state);
    expect(getClaudeUsage).toHaveBeenCalledTimes(2);
    expect(deps.proxyAwareFetch).not.toHaveBeenCalled();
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
    getClaudeUsage.mockReset()
      .mockResolvedValueOnce(claudeSession("2026-01-01T12:00:00.000Z"))
      .mockResolvedValueOnce(claudeSession("2026-01-01T17:00:00.000Z"))
      .mockResolvedValue(claudeSession("2026-01-01T17:00:00.000Z", { isActive: true }));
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
    getClaudeUsage.mockResolvedValueOnce(claudeSession("2026-01-01T22:00:00.000Z"))
      .mockResolvedValue(claudeSession("2026-01-01T22:00:00.000Z", { isActive: true }));
    await runQuotaAutoPingTick(deps, state);
    expect(deps.proxyAwareFetch).toHaveBeenCalledTimes(2);
    expect(connection.lastPingedResetKey).toBe("2026-01-01T17:00:00.000Z");
  });

  it.each(["HTTP", "transport"])("retains a missed Claude deadline after a definite %s rejection until cooldown retry succeeds", async failure => {
    const connection = { id: "claude-1", provider: "claude", authType: "oauth", accessToken: "token" };
    deps.getSettings.mockResolvedValue({ claudeAutoPing: { connections: { "claude-1": true } } });
    setAccounts(connection);
    state.resetCache["claude:claude-1"] = "2026-01-01T12:00:00.000Z";
    getClaudeUsage.mockResolvedValueOnce(claudeSession("2026-01-01T17:00:00.000Z"))
      .mockResolvedValueOnce(claudeSession("2026-01-01T17:00:00.000Z"))
      .mockResolvedValue(claudeSession("2026-01-01T17:00:00.000Z", { isActive: true }));
    if (failure === "HTTP") deps.proxyAwareFetch.mockResolvedValueOnce(new Response(null, { status: 429 }));
    else deps.proxyAwareFetch.mockRejectedValueOnce(Object.assign(new Error("no connection"), { code: "ECONNREFUSED" }));
    vi.setSystemTime(new Date("2026-01-01T12:00:30.000Z"));
    await runQuotaAutoPingTick(deps, state);
    expect(deps.proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(sent()).toEqual([]);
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
    getClaudeUsage.mockResolvedValue(claudeSession("2026-01-01T17:00:00.000Z"));
    vi.setSystemTime(new Date("2026-01-01T12:00:30.000Z"));
    await runQuotaAutoPingTick(deps, state);
    expect(deps.proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("keeps Claude session quota key behavior", async () => {
    deps.getSettings.mockResolvedValue({ claudeAutoPing: { connections: { "claude-1": true } } });
    setAccounts({ id: "claude-1", provider: "claude", authType: "oauth", accessToken: "token" });
    getClaudeUsage.mockResolvedValueOnce(claudeSession("2026-01-01T11:59:00.000Z"))
      .mockResolvedValue(claudeSession("2026-01-01T17:00:00.000Z", { isActive: true }));

    await runQuotaAutoPingTick(deps, state);

    expect(deps.proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(JSON.parse(deps.proxyAwareFetch.mock.calls[0][1].body)).toMatchObject({
      model: "claude-haiku-4-5-20251001",
      max_tokens: 1,
      messages: [{ role: "user", content: "hi" }],
    });
  });
});
