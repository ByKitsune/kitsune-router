import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getProviderConnections: vi.fn(),
  getProviderConnectionById: vi.fn(),
  getSettings: vi.fn(),
  updateProviderConnection: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(),
  getClaudeUsage: vi.fn(),
  getCodexUsage: vi.fn(),
  getGlmUsage: vi.fn(),
  getOllamaUsage: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getProviderConnections: mocks.getProviderConnections,
  getProviderConnectionById: mocks.getProviderConnectionById,
  getSettings: mocks.getSettings,
  getProxyPools: vi.fn(),
  validateApiKey: vi.fn(),
  updateProviderConnection: mocks.updateProviderConnection,
}));
vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: mocks.resolveConnectionProxyConfig,
  pickProxyPoolId: vi.fn(),
}));
vi.mock("@/shared/constants/providers.js", () => ({
  FREE_PROVIDERS: {},
  resolveProviderId: (provider) => provider,
}));
vi.mock("open-sse/services/usage/claude.js", () => ({
  getClaudeUsage: mocks.getClaudeUsage,
}));
vi.mock("open-sse/services/usage/codex.js", () => ({
  getCodexUsage: mocks.getCodexUsage,
}));
vi.mock("open-sse/services/usage/glm.js", () => ({
  getGlmUsage: mocks.getGlmUsage,
}));
vi.mock("open-sse/services/usage/ollama.js", () => ({
  getOllamaUsage: mocks.getOllamaUsage,
}));
vi.mock("@/sse/utils/logger.js", () => ({
  debug: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
}));

const { getProviderCredentials } = await import("../../src/sse/services/auth.js");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.resolveConnectionProxyConfig.mockResolvedValue({});
  mocks.getSettings.mockResolvedValue({
    quotaAwareSelection: true,
    quotaCacheTtlMs: 45000,
    quotaAwareProviders: ["claude", "codex"],
    fallbackStrategy: "fill-first",
  });
});

describe("operator pauses in account selection", () => {
  it("skips even a preferred account without probing it and resumes at the exact deadline", async () => {
    const now = Date.now();
    const pausedUntil = new Date(now + 2000).toISOString();
    const first = { id: "paused", provider: "claude", accessToken: "paused-key", isActive: true, priority: 1, pausedUntil };
    const peer = { ...first, id: "peer", priority: 2, accessToken: "peer-key", pausedUntil: null };
    mocks.getProviderConnections.mockResolvedValue([first, peer]);
    mocks.getClaudeUsage.mockResolvedValue({ quotas: { "session (5h)": { remainingPercentage: 90 } } });
    expect((await getProviderCredentials("claude", null, "m", { preferredConnectionId: first.id })).connectionId).toBe(peer.id);
    expect(mocks.getClaudeUsage.mock.calls.map(([token]) => token)).toEqual(["peer-key"]);
    mocks.getProviderConnections.mockResolvedValue([first]);
    expect(await getProviderCredentials("claude", null, "m")).toMatchObject({ allRateLimited: true, retryAfter: pausedUntil });
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 2000);
    try {
      expect((await getProviderCredentials("claude", null, "m")).connectionId).toBe(first.id);
    } finally { clock.mockRestore(); }
  });
});

describe("Claude remaining-first routing", () => {
  it.each([
    ["default selector", undefined, null],
    ["chat opt-in", { surfaceClaudeAccessFailure: true }, { claudeAccessFailure: "claude_account_on_hold" }],
  ])("stops selection after a confirmed Claude restriction for the %s", async (_name, options, result) => {
    const restricted = { id: `cl-restricted-${Boolean(options)}`, provider: "claude", isActive: true,
      accessToken: "restricted-probe-token", refreshToken: "fixture-refresh" };
    const independent = { id: "cl-independent", provider: "claude", isActive: true, accessToken: "independent-probe-token" };
    mocks.getProviderConnections.mockResolvedValue([restricted, independent]);
    const expected = { importRevision: "1", connection: restricted };
    mocks.getProviderConnectionById.mockResolvedValue({ ...restricted, _writeFence: expected });
    mocks.updateProviderConnection.mockResolvedValue(true);
    mocks.getClaudeUsage.mockImplementation(async token => token === restricted.accessToken
      ? { claudeAccessFailure: "claude_account_on_hold" }
      : { quotas: { "session (5h)": { remainingPercentage: 90 } } });

    await expect(getProviderCredentials("claude", null, null, options)).resolves.toEqual(result);
    await expect(getProviderCredentials("claude", null, null, options)).resolves.toEqual(result);
    expect(mocks.updateProviderConnection).toHaveBeenCalledOnce();
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith(restricted.id, expect.objectContaining({
      isActive: false, claudeAccessFailure: "claude_account_on_hold",
    }), expect.objectContaining({ expected: expect.objectContaining({ ...expected, signal: expect.any(AbortSignal) }) }));
  });

  it("does not disable a replacement Claude account using an earlier transport's denial", async () => {
    const row = { id: "cl-policy", provider: "claude", isActive: true, accessToken: "synthetic-shared" };
    const current = { ...row, _writeFence: { connection: row, importRevision: "1" } };
    mocks.getProviderConnections.mockResolvedValue([row]);
    mocks.getProviderConnectionById.mockResolvedValue(current);
    mocks.resolveConnectionProxyConfig.mockResolvedValueOnce({ proxyPoolId: "prior" })
      .mockResolvedValue({ proxyPoolId: "replacement" });
    mocks.getClaudeUsage.mockResolvedValue({ claudeAccessFailure: "claude_account_on_hold" });
    await expect(getProviderCredentials("claude", null, null, { surfaceClaudeAccessFailure: true }))
      .resolves.toMatchObject({ connectionId: row.id });
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("treats a Claude refusal on the usage endpoint as an unknown quota", async () => {
    const connection = { id: "cl-usage-refused", provider: "claude", isActive: true, accessToken: "usage-refused-token" };
    mocks.getProviderConnections.mockResolvedValue([connection]);
    mocks.getClaudeUsage.mockResolvedValue({ claudeAccessFailure: "claude_request_refused" });

    await expect(getProviderCredentials("claude")).resolves.toMatchObject({ connectionId: connection.id });
    expect(mocks.getProviderConnectionById).not.toHaveBeenCalled();
    expect(mocks.updateProviderConnection.mock.calls.every(([, update]) => !update.claudeAccessFailure)).toBe(true);
  });

  it("prefers the account with higher session remaining", async () => {
    mocks.getProviderConnections.mockResolvedValue([
      { id: "cl-low", email: "low@example.com", isActive: true, accessToken: "t-low", priority: 1 },
      { id: "cl-high", email: "high@example.com", isActive: true, accessToken: "t-high", priority: 2 },
    ]);
    mocks.getClaudeUsage.mockImplementation(async (token) => {
      if (token === "t-high") {
        return { quotas: { "session (5h)": { remaining: 80, total: 100, remainingPercentage: 80 }, "weekly (7d)": { remaining: 50, total: 100, remainingPercentage: 50 } } };
      }
      return { quotas: { "session (5h)": { remaining: 10, total: 100, remainingPercentage: 10 }, "weekly (7d)": { remaining: 50, total: 100, remainingPercentage: 50 } } };
    });

    await expect(getProviderCredentials("claude")).resolves.toMatchObject({
      connectionId: "cl-high",
    });
  });

  it("skips account with blocking weekly exhausted", async () => {
    mocks.getProviderConnections.mockResolvedValue([
      { id: "cl-dead", email: "dead@example.com", isActive: true, accessToken: "t-dead" },
      { id: "cl-ok", email: "ok@example.com", isActive: true, accessToken: "t-ok" },
    ]);
    mocks.getClaudeUsage.mockImplementation(async (token) => {
      if (token === "t-dead") {
        return { quotas: { "session (5h)": { remaining: 90, total: 100, remainingPercentage: 90 }, "weekly (7d)": { remaining: 0, total: 100, remainingPercentage: 0 } } };
      }
      return { quotas: { "session (5h)": { remaining: 20, total: 100, remainingPercentage: 20 }, "weekly (7d)": { remaining: 40, total: 100, remainingPercentage: 40 } } };
    });

    await expect(getProviderCredentials("claude")).resolves.toMatchObject({
      connectionId: "cl-ok",
    });
  });

  it("uses DB order when quotaAwareSelection is false", async () => {
    mocks.getSettings.mockResolvedValue({
      quotaAwareSelection: false,
      fallbackStrategy: "fill-first",
    });
    mocks.getProviderConnections.mockResolvedValue([
      { id: "cl-first", email: "first@example.com", isActive: true, accessToken: "t1", priority: 1 },
      { id: "cl-second", email: "second@example.com", isActive: true, accessToken: "t2", priority: 2 },
    ]);

    await expect(getProviderCredentials("claude")).resolves.toMatchObject({
      connectionId: "cl-first",
    });
    expect(mocks.getClaudeUsage).not.toHaveBeenCalled();
  });

  it("returns allRateLimited when every account is blocking-exhausted", async () => {
    const resetAt = new Date(Date.now() + 3600000).toISOString();
    mocks.getProviderConnections.mockResolvedValue([
      { id: "cl-a", email: "a@example.com", isActive: true, accessToken: "t-a" },
      { id: "cl-b", email: "b@example.com", isActive: true, accessToken: "t-b" },
    ]);
    mocks.getClaudeUsage.mockResolvedValue({
      quotas: {
        "session (5h)": { remaining: 50, total: 100, remainingPercentage: 50 },
        "weekly (7d)": { remaining: 0, total: 100, remainingPercentage: 0, resetAt },
      },
    });

    await expect(getProviderCredentials("claude")).resolves.toMatchObject({
      allRateLimited: true,
      retryAfter: resetAt,
    });
  });

  it("reports evidenced quota without inventing a reset when every account is exhausted", async () => {
    mocks.getProviderConnections.mockResolvedValue([{ id: "cl-no-reset", isActive: true, accessToken: "synthetic-no-reset" }]);
    mocks.getClaudeUsage.mockResolvedValue({ quotas: { "weekly (7d)": { remaining: 0, total: 100, remainingPercentage: 0 } } });
    await expect(getProviderCredentials("claude")).resolves.toMatchObject({ allRateLimited: true, lastErrorCode: 429, retryAfter: null });
  });

  it("shares one probe across models but evaluates matching quota windows per selection", async () => {
    mocks.getProviderConnections.mockResolvedValue([{ id: "cl-fable", isActive: true, accessToken: "synthetic-scoped" }]);
    mocks.getClaudeUsage.mockResolvedValue({ quotas: {
      "session (5h)": { remaining: 80, total: 100 },
      "weekly fable (7d)": { remaining: 0 },
    } });
    await expect(getProviderCredentials("claude", null, "claude-fable-5")).resolves.toMatchObject({ allRateLimited: true });
    await expect(getProviderCredentials("claude", null, "claude-sonnet-4-6")).resolves.toMatchObject({ connectionId: "cl-fable" });
    expect(mocks.getClaudeUsage).toHaveBeenCalledTimes(1);
  });

  it("admits another selection while an advisory probe is still in flight", async () => {
    const started = Promise.withResolvers();
    const response = Promise.withResolvers();
    const caller = new AbortController();
    mocks.getProviderConnections.mockResolvedValue([{ id: "cl-slow", isActive: true, accessToken: "synthetic-slow" }]);
    mocks.getClaudeUsage.mockImplementation(async (_token, _transport, { signal }) => {
      started.resolve(signal);
      return response.promise;
    });
    const first = getProviderCredentials("claude", null, "claude-sonnet-4-6", { signal: caller.signal });
    const probeSignal = await started.promise;
    mocks.getSettings.mockResolvedValue({ quotaAwareSelection: false });
    try {
      await expect(getProviderCredentials("claude")).resolves.toMatchObject({ connectionId: "cl-slow" });
      caller.abort();
      await expect(first).resolves.toBeNull();
      expect(probeSignal.aborted).toBe(false);
    } finally {
      response.resolve({ quotas: {} });
    }
  });

  it("routes with unknown quota when the advisory selection budget expires", async () => {
    const started = Promise.withResolvers();
    const response = Promise.withResolvers();
    const selectionBudget = new AbortController();
    const probeDeadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout")
      .mockReturnValueOnce(selectionBudget.signal)
      .mockReturnValueOnce(probeDeadline.signal);
    mocks.getProviderConnections.mockResolvedValue([{ id: "cl-budget", isActive: true, accessToken: "synthetic-budget" }]);
    mocks.getClaudeUsage.mockImplementation(async (_token, _transport, { signal }) => {
      started.resolve(signal);
      return response.promise;
    });
    const selection = getProviderCredentials("claude");
    try {
      expect(await started.promise).toBe(probeDeadline.signal);
      selectionBudget.abort();
      await expect(selection).resolves.toMatchObject({ connectionId: "cl-budget" });
    } finally {
      selectionBudget.abort();
      probeDeadline.abort();
      response.resolve({ quotas: {} });
      timeout.mockRestore();
    }
  });

  it("skips a GLM connection whose session window is exhausted until reset (decolua/9router#6105)", async () => {
    const resetAt = new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString();
    mocks.getSettings.mockResolvedValue({
      quotaAwareSelection: true,
      quotaCacheTtlMs: 45000,
      quotaAwareProviders: ["claude", "codex", "glm", "glm-cn", "ollama"],
      fallbackStrategy: "fill-first",
    });
    mocks.getProviderConnections.mockResolvedValue([
      { id: "glm-dead", provider: "glm", isActive: true, apiKey: "glm-key-dead" },
      { id: "glm-ok", provider: "glm", isActive: true, apiKey: "glm-key-ok" },
    ]);
    mocks.getGlmUsage.mockImplementation(async (apiKey) => apiKey === "glm-key-dead"
      ? { quotas: { "Session (5h)": { remainingPercentage: 0, resetAt } } }
      : { quotas: { "Session (5h)": { remainingPercentage: 80, resetAt } } });

    await expect(getProviderCredentials("glm")).resolves.toMatchObject({ connectionId: "glm-ok" });
    expect(mocks.getGlmUsage).toHaveBeenCalledWith("glm-key-dead", "glm", expect.anything(), expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it.each(["glm", "glm-cn", "ollama"])("cancels %s advisory transport at the probe deadline, not the selection waiter's deadline", async provider => {
    const budget = new AbortController();
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(budget.signal).mockReturnValueOnce(deadline.signal);
    const row = { id: `budget-${provider}`, provider, apiKey: "synthetic-budget", isActive: true };
    mocks.getSettings.mockResolvedValue({ quotaAwareProviders: [provider] });
    mocks.getProviderConnections.mockResolvedValue([row]);
    const entered = Promise.withResolvers();
    const probe = provider === "ollama" ? mocks.getOllamaUsage : mocks.getGlmUsage;
    probe.mockImplementationOnce((_token, _provider, _policy, options) => {
      entered.resolve(options?.signal);
      return new Promise((_, reject) => options?.signal?.addEventListener("abort", () => reject(options.signal.reason), { once: true }));
    });
    try {
      const selection = getProviderCredentials(provider);
      const signal = await entered.promise;
      budget.abort();
      await expect(selection).resolves.toMatchObject({ connectionId: row.id });
      expect(signal.aborted).toBe(false);
      deadline.abort();
      expect(signal.aborted).toBe(true);
    } finally {
      budget.abort();
      deadline.abort();
      timeout.mockRestore();
    }
  });

  it("keeps a timed-out non-cancellable probe single-flight until the transport settles", async () => {
    const started = Promise.withResolvers();
    const pending = Promise.withResolvers();
    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout")
      .mockReturnValueOnce(new AbortController().signal)
      .mockReturnValueOnce(deadline.signal);
    const row = { id: "glm-timeout", provider: "glm", apiKey: "synthetic-glm", isActive: true };
    mocks.getSettings.mockResolvedValue({ quotaAwareProviders: ["glm"] });
    mocks.getProviderConnections.mockResolvedValue([row]);
    mocks.getGlmUsage.mockImplementationOnce(() => {
      started.resolve();
      return pending.promise;
    }).mockResolvedValue({ quotas: { "Session (5h)": { remainingPercentage: 80 } } });
    try {
      const first = getProviderCredentials("glm");
      await started.promise;
      deadline.abort();
      await expect(first).resolves.toMatchObject({ connectionId: row.id });
      await expect(getProviderCredentials("glm")).resolves.toMatchObject({ connectionId: row.id });
      expect(mocks.getGlmUsage).toHaveBeenCalledOnce();

      pending.resolve({ quotas: { "Session (5h)": { remainingPercentage: 0 } } });
      await expect(getProviderCredentials("glm")).resolves.toMatchObject({ connectionId: row.id });
      expect(mocks.getGlmUsage).toHaveBeenCalledTimes(2);
    } finally {
      pending.resolve({});
      timeout.mockRestore();
    }
  });

  it("surfaces retry metadata when every GLM connection is session-exhausted (#6105)", async () => {
    const resetAt = new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString();
    mocks.getSettings.mockResolvedValue({
      quotaAwareSelection: true,
      quotaCacheTtlMs: 45000,
      quotaAwareProviders: ["glm"],
      fallbackStrategy: "fill-first",
    });
    mocks.getProviderConnections.mockResolvedValue([
      { id: "glm-only", provider: "glm", isActive: true, apiKey: "glm-key-only" },
    ]);
    mocks.getGlmUsage.mockResolvedValue({ quotas: { "Session (5h)": { remainingPercentage: 0, resetAt } } });

    await expect(getProviderCredentials("glm")).resolves.toMatchObject({
      allRateLimited: true, retryAfter: resetAt, lastErrorCode: 429,
    });
  });

  it("pins an immediate retry without incrementing round-robin rotation", async () => {
    mocks.getSettings.mockResolvedValue({ quotaAwareSelection: false, fallbackStrategy: "round-robin", stickyRoundRobinLimit: 1 });
    mocks.getProviderConnections.mockResolvedValue([
      { id: "cl-last", isActive: true, lastUsedAt: new Date().toISOString(), consecutiveUseCount: 1 },
      { id: "cl-next", isActive: true },
    ]);
    await expect(getProviderCredentials("claude", null, "fixture", { retryConnectionId: "cl-last" })).resolves.toMatchObject({ connectionId: "cl-last" });
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
    await expect(getProviderCredentials("claude", new Set(["cl-last"]), "fixture", { retryConnectionId: "cl-last" })).resolves.toMatchObject({ connectionId: "cl-next" });
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("cl-next", expect.objectContaining({ consecutiveUseCount: 1 }));
  });
});

describe("strict per-connection quota caps (#6243)", () => {
  const account = { id: "reserved", provider: "codex", accessToken: "reserved-token", isActive: true,
    providerSpecificData: { workspaceId: "workspace" }, quotaCaps: { session: 50, weekly: 70 } };
  const sessionReset = new Date(Date.now() + 600000).toISOString();
  const weekReset = new Date(Date.now() + 7200000).toISOString();
  const usage = (used, weekly) => ({ quotas: {
    session: { used, total: 100, resetAt: sessionReset }, weekly: { used: weekly, total: 100, resetAt: weekReset },
  } });
  beforeEach(() => {
    mocks.getSettings.mockResolvedValue({ quotaAwareSelection: false, fallbackStrategy: "fill-first" });
    mocks.getProviderConnections.mockResolvedValue([account]);
  });

  it("blocks either limit even when advisory selection is disabled, then rechecks before readmission", async () => {
    mocks.getCodexUsage.mockResolvedValueOnce(usage(50, 69)).mockResolvedValueOnce(usage(50, 70))
      .mockResolvedValueOnce(usage(49, 71)).mockResolvedValueOnce(usage(1, 0));
    for (const retryAfter of [sessionReset, weekReset, weekReset]) {
      expect(await getProviderCredentials("codex")).toMatchObject({ allRateLimited: true, lastErrorCode: 429, retryAfter });
    }
    expect((await getProviderCredentials("codex")).connectionId).toBe(account.id);
    expect(mocks.getCodexUsage).toHaveBeenCalledTimes(4);
    expect(mocks.getCodexUsage.mock.calls[0][2]).toMatchObject({ force: true, accountId: "workspace" });
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
  });
  it("does not borrow cached headroom after an error or an incomplete probe", async () => {
    mocks.getSettings.mockResolvedValue({ quotaAwareSelection: true });
    mocks.getCodexUsage.mockResolvedValueOnce(usage(2, 3)).mockRejectedValueOnce(Error("offline"))
      .mockResolvedValueOnce({ quotas: { session: { used: 0, total: 100 } } })
      .mockResolvedValueOnce(usage(-1, 3))
      .mockResolvedValueOnce({ quotas: { ...usage(1, 3).quotas, session: { used: 10, total: 100, resetAt: "2020-01-01" } } });
    expect((await getProviderCredentials("codex")).connectionId).toBe(account.id);
    for (let i = 0; i < 4; i++) {
      expect(await getProviderCredentials("codex")).toMatchObject({ allRateLimited: true, lastErrorCode: 503 });
    }
  });
  it("never revives a capped account through a pin or forced retry and leaves uncapped rows alone", async () => {
    mocks.getProviderConnections.mockResolvedValue([account, { ...account, id: "other", quotaCaps: null }]);
    mocks.getCodexUsage.mockResolvedValue(usage(3, 70));
    expect((await getProviderCredentials("codex", null, null, { preferredConnectionId: account.id })).connectionId).toBe("other");
    const retry = await getProviderCredentials("codex", null, null, { retryConnectionId: account.id });
    expect(retry?.connectionId).not.toBe(account.id);
    expect(mocks.getCodexUsage).toHaveBeenCalledTimes(2);
  });
  it.each(["headroom", "failure"])("joins a queued account's overlapping probe before the first wave drains (%s)", async outcome => {
    const waiting = Promise.withResolvers();
    const started = Promise.withResolvers();
    const wave = Promise.withResolvers();
    const full = Promise.withResolvers();
    const others = Array.from({ length: 4 }, (_, i) => ({ ...account, id: `wait-${i}`, accessToken: `synthetic-wait-${i}` }));
    mocks.getProviderConnections.mockResolvedValue([...others, account]);
    let inWave = 0;
    mocks.getCodexUsage.mockImplementation(token => {
      if (token === account.accessToken) {
        started.resolve();
        return waiting.promise;
      }
      if (++inWave === others.length) full.resolve();
      return wave.promise;
    });

    const owner = getProviderCredentials("codex", new Set(others.map(row => row.id)));
    await started.promise;
    const joined = getProviderCredentials("codex");
    try {
      await full.promise;
      if (outcome === "failure") waiting.reject(new Error("offline"));
      else waiting.resolve(usage(5, 5));
      const expected = outcome === "failure" ? { allRateLimited: true, lastErrorCode: 503 } : { connectionId: account.id };
      await expect(owner).resolves.toMatchObject(expected);
      wave.resolve(usage(80, 80));
      await expect(joined).resolves.toMatchObject(expected);
      expect(mocks.getCodexUsage).toHaveBeenCalledTimes(5);
    } finally {
      waiting.resolve({});
      wave.resolve({});
      await Promise.allSettled([owner, joined]);
    }
  });

  it.each(["exhaustion", "failure"])("does not admit earlier headroom superseded by a newer %s", async state => {
    const held = Promise.withResolvers();
    const secondWave = Promise.withResolvers();
    const others = Array.from({ length: 4 }, (_, i) => ({ ...account, id: `slow-${i}`, accessToken: `synthetic-slow-${i}` }));
    mocks.getProviderConnections.mockResolvedValue([account, ...others]);
    let initial = true;
    mocks.getCodexUsage.mockImplementation(async token => {
      if (token !== account.accessToken) {
        // This fifth probe can only start after the fast account's success.
        if (token === others.at(-1).accessToken) secondWave.resolve();
        return held.promise;
      }
      if (initial) {
        initial = false;
        return usage(1, 2);
      }
      if (state === "failure") throw new Error("offline");
      return usage(90, 2);
    });

    const slow = getProviderCredentials("codex", null, null, { preferredConnectionId: account.id });
    const expected = { allRateLimited: true, lastErrorCode: state === "failure" ? 503 : 429 };
    try {
      await secondWave.promise;
      await expect(getProviderCredentials("codex", new Set(others.map(row => row.id)))).resolves.toMatchObject(expected);
      held.resolve(usage(80, 80));
      await expect(slow).resolves.toMatchObject(expected);
      expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
    } finally {
      held.resolve({});
      await slow;
    }
  });

  it("detaches a cancelled caller without interrupting the other selector's strict observation", async () => {
    const started = Promise.withResolvers();
    const pending = Promise.withResolvers();
    const parallel = Promise.withResolvers();
    const cancelled = new AbortController();
    const peer = { ...account, id: "concurrent", accessToken: "synthetic-peer" };
    mocks.getProviderConnections.mockResolvedValue([account, peer]);
    mocks.getCodexUsage.mockImplementation(async (token, _proxy, { signal }) => {
      if (token === peer.accessToken) {
        parallel.resolve();
        return usage(60, 80);
      }
      started.resolve(signal);
      return pending.promise;
    });
    const first = getProviderCredentials("codex", new Set([peer.id]), null, { signal: cancelled.signal });
    const signal = await started.promise;
    const second = getProviderCredentials("codex");
    try {
      await parallel.promise;
      cancelled.abort();
      await expect(first).resolves.toBeNull();
      expect(signal.aborted).toBe(false);
      pending.resolve(usage(1, 2));
      await expect(second).resolves.toMatchObject({ connectionId: account.id });
      expect(mocks.getCodexUsage).toHaveBeenCalledTimes(2);
    } finally {
      pending.resolve({});
      await Promise.allSettled([first, second]);
    }
  });

  it.each([
    ["replaced credential", { accessToken: "synthetic-new" }, 503],
    ["different workspace", { providerSpecificData: { workspaceId: "replacement" } }, 503],
    ["tighter cap", { quotaCaps: { session: 10 } }, 429],
  ])("applies a %s observed during a strict probe", async (_scenario, change, status) => {
    const started = Promise.withResolvers();
    const pending = Promise.withResolvers();
    mocks.getCodexUsage.mockImplementationOnce(() => {
      started.resolve();
      return pending.promise;
    });
    const ongoing = getProviderCredentials("codex");
    await started.promise;
    mocks.getProviderConnections.mockResolvedValue([{ ...account, ...change }]);
    pending.resolve(usage(15, 4));
    await expect(ongoing).resolves.toMatchObject({ allRateLimited: true, lastErrorCode: status });
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("rejects a late success when the event loop has not yet delivered the timeout", async () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(0);
    mocks.getCodexUsage.mockImplementationOnce(async () => {
      clock.mockReturnValue(1501);
      return usage(1, 2);
    });
    try {
      await expect(getProviderCredentials("codex")).resolves.toMatchObject({ allRateLimited: true, lastErrorCode: 503 });
    } finally {
      clock.mockRestore();
    }
  });

  it("does not upgrade an advisory reading when a cap is added during the probe", async () => {
    mocks.getSettings.mockResolvedValue({ quotaAwareSelection: true });
    mocks.getProviderConnections.mockResolvedValueOnce([{ ...account, quotaCaps: null }]);
    mocks.getCodexUsage.mockResolvedValueOnce(usage(2, 3));
    await expect(getProviderCredentials("codex")).resolves.toMatchObject({ allRateLimited: true, lastErrorCode: 503 });
    expect(mocks.getCodexUsage).toHaveBeenCalledOnce();
  });

  it("does not use an API key as evidence for a missing OAuth quota credential", async () => {
    mocks.getProviderConnections.mockResolvedValue([{ ...account, accessToken: null, apiKey: "synthetic-key" }]);
    mocks.getCodexUsage.mockResolvedValue(usage(1, 2));
    await expect(getProviderCredentials("codex")).resolves.toMatchObject({ allRateLimited: true, lastErrorCode: 503 });
    expect(mocks.getCodexUsage).not.toHaveBeenCalled();
  });

  it("does not commit rotation when the caller aborts during final scope resolution", async () => {
    const caller = new AbortController();
    mocks.getSettings.mockResolvedValue({ quotaAwareSelection: false, fallbackStrategy: "round-robin" });
    mocks.getCodexUsage.mockResolvedValue(usage(2, 3));
    mocks.resolveConnectionProxyConfig.mockResolvedValueOnce({}).mockImplementationOnce(async () => {
      caller.abort();
      return {};
    });
    await expect(getProviderCredentials("codex", null, null, { signal: caller.signal })).resolves.toBeNull();
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("requires an explicit current Claude usage-credit opt-out even with advisory selection off and a preferred account", async () => {
    const claude = { ...account, id: "credits-guard", authType: "oauth", provider: "claude", quotaCaps: { requireExtraUsageOff: true } };
    const second = { ...claude, id: "unrestricted", accessToken: "synthetic-other", quotaCaps: null };
    mocks.getProviderConnections.mockResolvedValue([claude, second]);
    const quotas = { "session (5h)": { used: 0, total: 100, resetAt: sessionReset } };
    for (const extraUsage of [undefined, null, {}, { is_enabled: "false" }, { monthly_limit: 0 },
      { is_enabled: true, used_credits: 0 }, { is_enabled: false, isEnabled: true }]) {
      mocks.getClaudeUsage.mockResolvedValueOnce({ quotas, extraUsage });
      const selected = await getProviderCredentials("claude", null, "claude-opus-5-5", { preferredConnectionId: claude.id });
      expect(selected.connectionId).toBe(second.id);
    }
    mocks.getProviderConnections.mockResolvedValue([claude]);
    mocks.getClaudeUsage.mockResolvedValueOnce({ quotas, extraUsage: { is_enabled: false } })
      .mockRejectedValueOnce(new Error("temporarily unavailable"));
    expect((await getProviderCredentials("claude")).connectionId).toBe(claude.id);
    expect(await getProviderCredentials("claude")).toMatchObject({ allRateLimited: true, lastErrorCode: 503, retryAfter: null });
    expect(mocks.getClaudeUsage.mock.calls.every(([, , opts]) => opts.strict === true && opts.force === true)).toBe(true);
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("filters only applicable Claude windows and shares an in-flight probe", async () => {
    mocks.getProviderConnections.mockResolvedValue([{ ...account, provider: "claude", quotaCaps: { weekly: 50 } }]);
    mocks.getClaudeUsage.mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 15));
      return { quotas: { "weekly (7d)": { used: 1, total: 100 }, "weekly opus (7d)": { used: 50, total: 100 } } };
    });
    const [opus, sonnet] = await Promise.all(["claude-opus-4-6", "claude-sonnet-4-6"].map(model =>
      getProviderCredentials("claude", null, model)));
    expect(opus).toMatchObject({ allRateLimited: true, lastErrorCode: 429 });
    expect(sonnet.connectionId).toBe(account.id);
    expect(mocks.getClaudeUsage).toHaveBeenCalledOnce();
    expect(mocks.getClaudeUsage.mock.calls[0][2].force).toBe(true);
  });
});
