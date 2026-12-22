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
    }), expect.objectContaining({ expected }));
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
    expect(mocks.getGlmUsage).toHaveBeenCalledWith("glm-key-dead", "glm", expect.anything());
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
