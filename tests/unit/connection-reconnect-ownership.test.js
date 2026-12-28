import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureExpectedDiagnostics } from "../helpers/expectedDiagnostics.js";

// Real route handlers, login persistence, scheduling predicates and SQLite.
// No provider requests. Park a pool lookup only to order a competing writer.
const io = vi.hoisted(() => ({ duringLookup: null }));
vi.mock("@/dashboardGuard", () => ({ hasValidCliToken: () => true, isAuthenticated: () => false }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: () => { throw new Error("Unexpected upstream request"); } }));
vi.mock("@/models", async original => {
  const models = await original();
  return { ...models, getProxyPoolById: async id => {
    const pool = await models.getProxyPoolById(id);
    await io.duringLookup?.();
    return pool;
  } };
});

const globals = ["_dbAdapter", Symbol.for("kitsunerouter.db.lifecycle"), Symbol.for("kitsunerouter.db.importState"),
  Symbol.for("kitsunerouter.accountOutcomes.v1"), "_pendingRequests", "_lastErrorProvider", "_statsEmitter",
  "_pendingTimers", "_recentRing", "_connectionMapCache", "_statsEmitTimers", "_requestFailureCounts"];
const saved = new Map();
const now = Date.parse("2026-12-28T12:00:00Z");
const iso = delta => new Date(now + delta).toISOString();
const email = "account@example.test";
const base = "http://localhost/api/providers";
const request = (method, body, id) => new Request(id ? `${base}/${id}` : base, { method, body: JSON.stringify(body) });
const put = (id, body) => detail.PUT(request("PUT", body, id), { params: Promise.resolve({ id }) });
const post = body => providers.POST(request("POST", { provider: "openai", ...body }));
const read = id => db.getProviderConnectionById(id);
const oauth = (provider, fields = {}) => db.createProviderConnection({
  provider, authType: "oauth", email, name: "Operator label", testStatus: "active",
  accessToken: "private-access", refreshToken: "private-refresh", expiresAt: iso(1000), ...fields,
});
const reconnect = (provider, extra = {}) => saveOAuthCredentials(provider, {
  accessToken: "private-replacement", refreshToken: "private-grant", email, ...extra,
}, new AbortController().signal);
let root, driver, db, providers, detail, auth, saveOAuthCredentials, proxy, enabled, scheduled, deny, denyClaude;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "kitsune-reconnect-"));
  for (const key of globals) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    delete globalThis[key];
  }
  vi.stubEnv("HOME", root);
  vi.stubEnv("DATA_DIR", join(root, "data"));
  vi.stubEnv("LOG_LEVEL", "error");
  vi.stubEnv("KITSUNE_OFFICIAL_AGENT_ONLY", "0");
  vi.stubGlobal("fetch", () => { throw new Error("Unexpected fetch"); });
  vi.resetModules();
  driver = await import("@/lib/db/driver.js");
  db = await import("@/lib/db/index.js");
  db.configureDbLifecycle();
  providers = await import("@/app/api/providers/route.js");
  detail = await import("@/app/api/providers/[id]/route.js");
  auth = await import("@/sse/services/auth.js");
  ({ saveOAuthCredentials } = await import("@/lib/oauth/utils/server.js"));
  ({ resolveConnectionProxyConfig: proxy } = await import("@/lib/network/connectionProxy.js"));
  ({ isConnectionModelEnabled: enabled } = await import("@/shared/utils/enabledModels.js"));
  ({ selectConnectionsNeedingRefresh: scheduled } = await import("@/sse/services/backgroundTokenRefresh.js"));
  ({ recordProviderAccessFailure: deny } = await import("@/sse/services/providerAccessState.js"));
  ({ recordClaudeAccessFailure: denyClaude } = await import("@/sse/services/claudeConnectionState.js"));
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(now);
  await db.importDb({ providerConnections: [], settings: { quotaAwareSelection: false, fallbackStrategy: "fill-first" } });
});

afterEach(() => {
  io.duringLookup = null;
  vi.useRealTimers();
});

afterAll(async () => {
  await db?.flushUsageQueue({ stop: true });
  await driver?.closeDb();
  for (const timer of Object.values(globalThis._pendingTimers || {})) clearTimeout(timer);
  for (const timer of Object.values(globalThis._statsEmitTimers || {})) clearTimeout(timer);
  for (const [key, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
  await rm(root, { recursive: true, force: true });
});

describe("OAuth registration ownership", () => {
  it("keeps an edited Codex workspace and its pool through re-login and restart, without giving them to its sibling", async () => {
    const pool = await db.createProxyPool({ name: "Bound route", proxyUrl: "http://pool.invalid:3128", strictProxy: true });
    const { id } = await oauth("codex", { priority: 4, globalPriority: 6, defaultModel: "gpt-5.4", idToken: "private-id",
      expiresIn: 45, scope: "prior", lastRefreshAt: iso(-100_000), providerSpecificData: {
        chatgptAccountId: "one", chatgptPlanType: "free", subscriptionTier: "old", refreshTokenExpiresAt: iso(-50),
        copilotToken: "private-service", models: [{ id: "obsolete" }],
      } });
    const policy = { enabledModels: ["work/gpt-5.4"], prefix: "work", serviceTierPermissions: { fast: false },
      note: "Team seat", websockets: false, dataResidency: "eu" };
    expect((await put(id, { proxyPoolId: pool.id, providerSpecificData: policy, quotaCaps: { weekly: 85 }, pausedUntil: iso(40_000) })).status).toBe(200);
    const prior = await read(id);
    expect(await deny(id, "credential_reauthentication", prior._writeFence)).toBe(true);
    const login = await reconnect("codex", { providerSpecificData: {
      chatgptAccountId: "one", chatgptPlanType: "pro", proxyPoolId: "other", enabledModels: [], prefix: "wrong",
    } });
    expect(login.id).toBe(id);
    const other = await reconnect("codex", { accessToken: "private-other", refreshToken: "private-other-grant",
      providerSpecificData: { chatgptAccountId: "two", chatgptPlanType: "pro" } });
    expect(other.id).not.toBe(id);
    expect(await deny(id, "account_deactivated", prior._writeFence)).toBe(false);
    await driver.closeDb();
    const row = await read(id);
    expect(row).toMatchObject({ name: "Operator label", priority: 4, globalPriority: 6, defaultModel: "gpt-5.4",
      accessToken: "private-replacement", refreshToken: "private-grant", lastRefreshAt: iso(0), testStatus: "active",
      isActive: true, providerAccessFailure: null, pausedUntil: iso(40_000), quotaCaps: { weekly: 85 } });
    expect(row.providerSpecificData).toEqual({ ...policy, chatgptAccountId: "one", chatgptPlanType: "pro", proxyPoolId: pool.id });
    for (const field of ["idToken", "expiresIn", "scope"]) expect(row).not.toHaveProperty(field);
    expect(enabled(row, "codex", "gpt-5.4")).toBe(true);
    expect(enabled(row, "codex", "gpt-5.5")).toBe(false);
    expect(await proxy(row.providerSpecificData)).toMatchObject({ source: "pool", strictProxy: true, connectionProxyUrl: "http://pool.invalid:3128" });
    expect(await proxy((await read(other.id)).providerSpecificData)).toMatchObject({ source: "none", proxyPoolId: null, connectionProxyEnabled: false });
    const list = await (await providers.GET(new Request(base))).json();
    expect(list.connections.find(item => item.id === id)).toMatchObject({ lastRefreshAt: iso(0), testStatus: "active" });
    expect(JSON.stringify(list)).not.toContain("private-");
  });

  it.each([true, false])("keeps legacy proxy enabled=%s, even when the grant omits its whole profile", async connectionProxyEnabled => {
    const routing = { connectionProxyEnabled, connectionNoProxy: "localhost", strictProxy: connectionProxyEnabled,
      connectionProxyUrl: "http://private-user:private-password@proxy.invalid:3128" };
    const { id } = await oauth("claude", { providerSpecificData: { ...routing, organizationType: "old", refreshTokenExpiresAt: iso(-1) } });
    await put(id, { isActive: false, quotaCaps: { requireExtraUsageOff: true, session: 70 } });
    await reconnect("claude", { name: "Issuer label", expiresIn: 60 });
    const row = await read(id);
    expect(row).toMatchObject({ name: "Operator label", isActive: false, quotaCaps: { requireExtraUsageOff: true, session: 70 } });
    expect(row.providerSpecificData).toEqual(routing);
    expect((await proxy(row.providerSpecificData)).source).toBe(connectionProxyEnabled ? "legacy" : "none");
    expect(scheduled([row])).toEqual([]);
    const response = await detail.GET(new Request(base), { params: { id } });
    expect(await response.text()).not.toContain("private-");
  });

  it("does not reset a live account cooldown or its model diagnostics during a successful login", async () => {
    const { id } = await oauth("antigravity", { projectId: "bound", providerSpecificData: { enabledModels: ["one"] } });
    const limits = { rateLimitedUntil: iso(60_000), modelLock_one: iso(30_000), modelLock_manual: iso(7 * 86_400_000),
      testStatus: "unavailable", lastError: "Usage window", errorCode: 429, backoffLevel: 4 };
    await db.updateProviderConnection(id, limits);
    await reconnect("antigravity", { projectId: "bound" });
    for (const isActive of [false, true]) {
      const result = await put(id, { isActive, testStatus: "active", lastError: null });
      expect(await result.json()).toMatchObject({ connection: { ...limits, isActive } });
    }
    expect(await read(id)).toMatchObject({ ...limits, accessToken: "private-replacement", providerSpecificData: { enabledModels: ["one"] } });
    expect(await auth.getProviderCredentials("antigravity", null, "one")).toMatchObject({ allRateLimited: true, retryAfter: iso(60_000) });
  });

  it("keeps the real refresh instant across a legacy import and label edit, rejects older, invalid and future grant clocks", async () => {
    const profile = { chatgptAccountId: "one" };
    await db.importDb({ providerConnections: [{ id: "prior", provider: "codex", authType: "oauth", email, isActive: true,
      accessToken: "private-access", refreshToken: "private-refresh", last_refresh: String((now - 1000) * 1000), providerSpecificData: profile }] });
    expect((await put("prior", { name: "Renamed" })).status).toBe(200);
    const initial = await read("prior");
    expect(initial.lastRefreshAt).toBe(iso(-1000));
    for (const lastRefreshAt of [iso(-2000), "2026-02-29T00:00:00Z", "2026-12-28T09:00:00", iso(1000)]) {
      await expect(reconnect("codex", { providerSpecificData: profile, lastRefreshAt })).rejects.toThrow();
      expect(await read("prior")).toEqual(initial);
    }
    await reconnect("codex", { providerSpecificData: profile, lastRefreshAt: "2026-12-28T17:30:00+05:30" });
    const listed = await (await providers.GET(new Request(base))).json();
    expect(listed.connections[0]).toMatchObject({ name: "Renamed", lastRefreshAt: iso(0) });
    expect(listed.connections[0]).not.toHaveProperty("last_refresh");
    for (const metadata of [{ last_refresh: iso(-1000) }, { refreshTokenExpiresAt: iso(60_000) }, { chatgptAccountId: "two" }, { workspaceId: "two" }]) {
      expect((await put("prior", { providerSpecificData: metadata })).status).toBe(409);
    }
    for (const lastErrorAt of ["2026-02-29T10:00:00Z", "2026-12-27T10:00:00", iso(10_000), []]) {
      expect((await put("prior", { name: "Invalid timestamp", lastErrorAt })).status).toBe(400);
    }
    expect(await read("prior")).toMatchObject({ name: "Renamed", lastRefreshAt: iso(0), providerSpecificData: profile });
  });
});

describe("terminal account decisions", () => {
  it("never revives a rejected setup token while toggling a peer; recovery releases only its own lock", async () => {
    const { id } = await oauth("claude", { refreshToken: null });
    const sibling = await oauth("claude", { email: "peer@example.test", accessToken: "peer", isActive: false });
    await db.updateProviderConnection(id, { modelLock_other: iso(90_000) });
    const diagnostics = captureExpectedDiagnostics();
    try {
      diagnostics.expectError(expect.stringContaining("claude [401]:"));
      await auth.markAccountUnavailable(id, 401, "OAuth access token has been revoked.", "claude", "requested");
    } finally { diagnostics.verify(); }
    const held = await read(id);
    expect(held).toMatchObject({ testStatus: "needs_reauth", errorCode: 401, modelLock_requested: expect.any(String) });
    for (const isActive of [true, false]) expect((await put(sibling.id, { isActive })).status).toBe(200);
    expect((await put(id, { name: "Edited" })).status).toBe(200);
    expect((await put(id, { isActive: true, testStatus: "active" })).status).toBe(409);
    expect(scheduled([await read(id)])).toEqual([]);
    expect(await auth.getProviderCredentials("claude", null, "requested")).toBeNull();
    await expect(oauth("claude", { refreshToken: null })).rejects.toMatchObject({ code: "PROVIDER_ACCESS_RESTRICTED" });
    await reconnect("claude");
    expect(await read(id)).toMatchObject({ modelLock_requested: null, modelLock_other: iso(90_000), isActive: true, errorCode: null });
    expect(await auth.getProviderCredentials("claude", null, "requested")).toMatchObject({ connectionId: id, accessToken: "private-replacement" });
  });

  it.each(["claude", "antigravity"])("a confirmed %s account hold supersedes a racing sign-in requirement, never the reverse", async provider => {
    const { id } = await oauth(provider);
    const fence = (await read(id))._writeFence;
    expect(await deny(id, "credential_reauthentication", fence)).toBe(true);
    if (provider === "claude") await denyClaude(id, "claude_account_on_hold", fence);
    else expect(await deny(id, "TOS_VIOLATION", fence)).toBe(true);
    expect(await deny(id, "credential_revoked", (await read(id))._writeFence)).toBe(false);
    await expect(reconnect(provider)).rejects.toMatchObject({ code: "PROVIDER_ACCESS_RESTRICTED" });
    const row = await read(id);
    expect(row).toMatchObject({ isActive: false, testStatus: "restricted", errorCode: 403, accessToken: "private-access",
      ...(provider === "claude" ? { claudeAccessFailure: "claude_account_on_hold" } : { providerAccessFailure: "TOS_VIOLATION" }) });
    expect(scheduled([row])).toEqual([]);
  });

  it.each([["codex", "refresh_token_reused"], ["antigravity", "invalid_grant"]])(
    "keeps a terminal %s refresh rejection through restart until the matching account receives a new grant", async (provider, code) => {
      const { refreshAccessDecision } = await import("open-sse/services/providerAccess.js");
      const providerSpecificData = provider === "codex" ? { chatgptAccountId: "one" } : {};
      const { id } = await oauth(provider, { providerSpecificData, expiresAt: iso(-10) });
      const selected = await read(id);
      const rejection = refreshAccessDecision(provider, { error: "unrecoverable_refresh_error", code });
      expect(await deny(id, rejection.providerAccessFailure, selected._writeFence)).toBe(true);
      await driver.closeDb();
      const row = await read(id);
      expect(row).toMatchObject({ isActive: false, testStatus: "needs_reauth", errorCode: 401 });
      expect(scheduled([row])).toEqual([]);
      await expect(reconnect(provider, { providerSpecificData, refreshToken: selected.refreshToken }))
        .rejects.toMatchObject({ code: "PROVIDER_ACCESS_RESTRICTED" });
      expect(await read(id)).toEqual(row);
      await reconnect(provider, { providerSpecificData, expiresIn: 3600 });
      expect(await read(id)).toMatchObject({ isActive: true, testStatus: "active", errorCode: null, refreshToken: "private-grant" });
    });

  it("keeps the operator's explicit disable after a rejected grant is replaced", async () => {
    const { id } = await oauth("claude");
    await denyClaude(id, "claude_reauth_required", (await read(id))._writeFence);
    expect((await put(id, { isActive: false, pausedUntil: iso(30_000) })).status).toBe(200);
    await reconnect("claude");
    expect((await put(id, { pausedUntil: null, expectedPausedUntil: iso(30_000) })).status).toBe(200);
    expect(await read(id)).toMatchObject({ isActive: false, pausedUntil: null, testStatus: "active", claudeAccessFailure: null });
    expect(await auth.getProviderCredentials("claude", null, "model")).toBeNull();
    expect((await put(id, { isActive: true })).status).toBe(200);
    expect(await auth.getProviderCredentials("claude", null, "model")).toMatchObject({ connectionId: id });
  });

  it.each(["bearer", "grant", "route cycle", "abort"])("limits a delayed Claude policy observation after %s", async change => {
    const { id } = await oauth("claude");
    const expected = (await read(id))._writeFence;
    const controller = new AbortController();
    if (change === "route cycle") {
      const pool = await db.createProxyPool({ name: "A", proxyUrl: "http://a.invalid" });
      await put(id, { proxyPoolId: pool.id });
      await put(id, { proxyPoolId: null });
    } else {
      await db.updateProviderConnection(id, { accessToken: "private-current", ...(change === "grant" && { refreshToken: "private-next" }) }, { expected });
    }
    if (change === "abort") controller.abort();
    const stale = { ...expected, signal: controller.signal };
    await denyClaude(id, "claude_reauth_required", stale);
    expect((await read(id)).isActive).toBe(true);
    await denyClaude(id, "claude_oauth_policy_denied", stale);
    expect((await read(id)).isActive).toBe(change !== "bearer");
  });
});

describe("management edits and named key pools", () => {
  it("requires an exact target on overwrite, keeps passive settings, and never replaces a restricted proof", async () => {
    const create = async (name, apiKey) => (await (await post({ name, apiKey, testStatus: "active" })).json()).connection;
    const first = await create("A", "private-one");
    const second = await create("B", "private-two");
    expect(second.priority).toBe(first.priority + 1);
    for (const id of [first.id, "deleted"]) {
      expect((await post({ id, name: "B", allowOverwrite: true, apiKey: "private-wrong" })).status).toBe(409);
    }
    expect((await read(second.id)).apiKey).toBe("private-two");
    expect((await post({ name: "A", apiKey: "private-wrong" })).status).toBe(409);
    for (const apiKey of ["   ", 1, {}]) expect((await post({ name: "Bad", apiKey })).status).toBe(400);
    await put(first.id, { isActive: false, connectionProxyEnabled: true, connectionProxyUrl: "http://route.invalid:80", pausedUntil: iso(3000) });
    const updated = await post({ id: first.id, name: "A", apiKey: "private-rotated", testStatus: "active" });
    expect(updated.status).toBe(201);
    expect(await updated.text()).not.toContain("private-");
    expect(await read(first.id)).toMatchObject({ apiKey: "private-rotated", isActive: false, pausedUntil: iso(3000),
      providerSpecificData: { connectionProxyEnabled: true, connectionProxyUrl: "http://route.invalid:80" } });
    await db.updateProviderConnection(second.id, { testStatus: "restricted", providerAccessFailure: "credential_revoked", isActive: false });
    expect((await put(second.id, { apiKey: "private-replacement" })).status).toBe(409);
    expect((await post({ name: "B", apiKey: "private-replacement", allowOverwrite: true })).status).toBe(409);
    expect(await read(second.id)).toMatchObject({ testStatus: "restricted", isActive: false, apiKey: "private-two" });
  });

  it("does not treat a stale success echo or padded rejected key as a new registration", async () => {
    const { id } = await db.createProviderConnection({ provider: "openai", authType: "apikey", name: "Seat", apiKey: "private-key", testStatus: "active" });
    const witness = (await read(id))._writeFence;
    await put(id, { name: "Updated", apiKey: "private-key", testStatus: "active" });
    expect(await deny(id, "credential_revoked", witness)).toBe(true);
    expect((await post({ id, name: "Updated", apiKey: " private-key ", testStatus: "active" })).status).toBe(409);
    expect((await put(id, { isActive: true, apiKey: " private-key ", testStatus: "active" })).status).toBe(409);
    expect((await put(id, { apiKey: "private-fresh", testStatus: "active" })).status).toBe(200);
    expect(await auth.getProviderCredentials("openai", null, "model")).toMatchObject({ connectionId: id, apiKey: "private-fresh" });
  });

  it("clears only the old key's 401 backoff and respects an identical deadline later set by an operator", async () => {
    const { id } = await db.createProviderConnection({ provider: "openai", authType: "apikey", name: "API", apiKey: "old" });
    const diagnostics = captureExpectedDiagnostics();
    try {
      for (const model of ["one", "two", "manual"]) {
        diagnostics.expectError(expect.stringContaining("openai [401]:"));
        await auth.markAccountUnavailable(id, 401, "Unauthorized", "openai", model);
      }
    } finally { diagnostics.verify(); }
    const prior = await read(id);
    await db.updateProviderConnection(id, { modelLock_manual: prior.modelLock_manual });
    const updated = await put(id, { apiKey: "new", testStatus: "active" });
    expect(updated.status).toBe(200);
    expect(await read(id)).toMatchObject({ modelLock_one: null, modelLock_two: null, modelLock_manual: prior.modelLock_manual });
    expect(await auth.getProviderCredentials("openai", null, "one")).toMatchObject({ connectionId: id, apiKey: "new" });
    expect(await auth.getProviderCredentials("openai", null, "manual")).toMatchObject({ allRateLimited: true, retryAfter: prior.modelLock_manual });
  });

  it("rejects an in-flight pause and route patch after an identical import instead of writing onto a new account generation", async () => {
    const { id } = await oauth("claude");
    const pool = await db.createProxyPool({ name: "Gate", proxyUrl: "http://gate.invalid" });
    io.duringLookup = async () => db.importDb(await db.exportDb());
    const response = await put(id, { proxyPoolId: pool.id, pausedUntil: iso(10_000), name: "Stale label" });
    expect(response.status).toBe(409);
    const row = await read(id);
    expect(row.name).toBe("Operator label");
    expect(row.pausedUntil).toBeUndefined();
    expect(row.providerSpecificData?.proxyPoolId).toBeUndefined();
  });
});
