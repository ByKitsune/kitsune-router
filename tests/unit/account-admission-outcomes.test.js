import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureExpectedDiagnostics } from "../helpers/expectedDiagnostics.js";

// Real SQLite, credential selection, conditional writes, lock scopes and
// handlers. Upstream transports and the delayed declaration read are synthetic.
const io = vi.hoisted(() => ({ codex: vi.fn(), google: vi.fn(), fetch: vi.fn(), refresh: vi.fn(), prepare: vi.fn() }));
vi.mock("open-sse/providers/declaredCaps.js", async original => ({ ...await original(), getDeclaredModelCaps: io.prepare }));
vi.mock("open-sse/services/usage/codex.js", () => ({ getCodexUsage: io.codex }));
vi.mock("open-sse/services/usage/google.js", () => ({ getAntigravityUsage: io.google }));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.fetch }));
vi.mock("open-sse/services/tokenRefresh.js", async original => ({ ...await original(), refreshTokenByProvider: io.refresh }));

const globals = ["_dbAdapter", Symbol.for("kitsunerouter.db.lifecycle"), Symbol.for("kitsunerouter.db.importState"),
  Symbol.for("kitsunerouter.accountOutcomes.v1"), "_pendingRequests", "_lastErrorProvider", "_statsEmitter",
  "_pendingTimers", "_recentRing", "_connectionMapCache", "_statsEmitTimers", "_requestFailureCounts"];
const previous = new Map();
const epoch = Date.parse("2026-12-25T12:00:00Z");
const iso = delay => new Date(epoch + delay).toISOString();
const base = "gpt-6.2-sol";
const agBase = "gemini-3.8-flash";
const high = `${agBase}-high`;
const low = `${agBase}-low`;
let root, db, driver, auth, ag, diagnostics;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "kitsune-account-admission-"));
  for (const key of globals) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    delete globalThis[key];
  }
  vi.stubEnv("HOME", root);
  vi.stubEnv("DATA_DIR", join(root, "data"));
  vi.stubEnv("REQUIRE_API_KEY", "false");
  vi.stubEnv("LOG_LEVEL", "error");
  vi.stubEnv("ENABLE_REQUEST_LOGS", "false");
  vi.stubEnv("OBSERVABILITY_ENABLED", "false");
  vi.stubEnv("KITSUNE_OFFICIAL_AGENT_ONLY", "0");
  vi.stubGlobal("fetch", () => { throw new Error("Unexpected external fetch"); });
  vi.resetModules();
  driver = await import("@/lib/db/driver.js");
  db = await import("@/lib/db/index.js");
  db.configureDbLifecycle();
  auth = await import("@/sse/services/auth.js");
  ag = await import("@/sse/services/antigravityQuota.js");
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(epoch);
  for (const mock of Object.values(io)) mock.mockReset();
  io.codex.mockResolvedValue({ quotas: { session: { used: 25, total: 100, resetAt: iso(60_000) } } });
  io.google.mockResolvedValue({ quotas: { [high]: { remainingPercentage: 90 } } });
  await db.importDb({ settings: { requireApiKey: false, quotaAwareSelection: false, fallbackStrategy: "fill-first" }, providerConnections: [] });
  diagnostics = captureExpectedDiagnostics();
});

afterEach(() => {
  vi.useRealTimers();
  diagnostics.verify();
});

afterAll(async () => {
  await db?.flushUsageQueue({ stop: true });
  await driver?.closeDb();
  for (const timer of Object.values(globalThis._pendingTimers || {})) clearTimeout(timer);
  for (const timer of Object.values(globalThis._statsEmitTimers || {})) clearTimeout(timer);
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
  await rm(root, { recursive: true, force: true });
});

function add(provider, name, data = {}) {
  return db.createProviderConnection({ provider, name, authType: "oauth", accessToken: `fixture-${name}`,
    expiresAt: iso(86_400_000), testStatus: "active", ...data });
}
const choose = (provider, model, options) => auth.getProviderCredentials(provider, null, model, options);
const fail = (selected, model, status = 429, reason = "Quota exhausted", wait = 60_000) => auth.markAccountUnavailable(
  selected.connectionId, status, reason, selected._connection.provider, model, wait && epoch + wait, null, selected._healthWriteFence,
);
const success = (selected, model, stream = false) => auth.clearAccountError(selected.connectionId, selected, model, null, { preserveNewerHealth: stream });
const quotaError = selected => ag.handleAntigravityQuotaError(selected.connectionId, 429, high, selected.accessToken,
  selected.providerSpecificData, selected._healthWriteFence);

function expectFailure(provider, status) {
  diagnostics.expectError(expect.stringContaining(`${provider} [${status}]:`));
}

describe("per-account route admission", () => {
  it("retains a verified Google access restriction through a success race, activation, scheduler and settings import", async () => {
    const { recordProviderAccessFailure } = await import("@/sse/services/providerAccessState.js");
    const { selectConnectionsNeedingRefresh } = await import("@/sse/services/backgroundTokenRefresh.js");
    const { PUT } = await import("@/app/api/providers/[id]/route.js");
    const account = await add("antigravity", "under-review", { refreshToken: "fixture-restricted", expiresAt: iso(1000) });
    const early = await choose("antigravity", high);
    const denied = await choose("antigravity", high);
    expect(await recordProviderAccessFailure(account.id, "TOS_VIOLATION", denied._healthWriteFence)).toBe(true);
    expect(await success(early, high, true)).toBe(false);
    const update = await PUT(new Request("http://local/connection", { method: "PUT", body: JSON.stringify({
      isActive: true, testStatus: "active", lastError: null,
    }) }), { params: { id: account.id } });
    expect(update.status).toBe(409);
    await db.updateProviderConnection(account.id, { isActive: true, testStatus: "active", providerAccessFailure: null });
    await db.importDb(await db.exportDb());
    const stored = await db.getProviderConnectionById(account.id);
    expect(stored).toMatchObject({ isActive: false, errorCode: 403, testStatus: "restricted", providerAccessFailure: "TOS_VIOLATION" });
    expect(selectConnectionsNeedingRefresh([stored])).toEqual([]);
    expect(await choose("antigravity", low, { preferredConnectionId: account.id })).toBeNull();
    expect(io.fetch).not.toHaveBeenCalled();
  });

  it.each(["TOS_VIOLATION", "VALIDATION_REQUIRED"])("retains a late %s verdict through a concurrent Google access-token renewal", async reason => {
    const { recordProviderAccessFailure } = await import("@/sse/services/providerAccessState.js");
    const account = await add("antigravity", "long-stream", { projectId: "bound", refreshToken: "same-grant" });
    const fence = (await choose("antigravity", high))._healthWriteFence;
    const current = await db.getProviderConnectionById(account.id);
    await db.updateProviderConnection(account.id, { accessToken: "renewed", lastRefreshAt: iso(0) }, { expected: current._writeFence });
    expect(await recordProviderAccessFailure(account.id, reason, fence)).toBe(true);
    expect(await db.getProviderConnectionById(account.id)).toMatchObject({
      accessToken: "renewed", testStatus: "restricted", providerAccessFailure: reason, isActive: false,
    });
  });

  it.each(["operator", "grant", "proxy", "project", "import"])("does not transfer Google policy across %s changes", async mode => {
    const { recordProviderAccessFailure } = await import("@/sse/services/providerAccessState.js");
    const account = await add("antigravity", "old-proof", { projectId: "bound", refreshToken: "original" });
    const fence = (await choose("antigravity", high))._healthWriteFence;
    if (mode === "import") await db.importDb(await db.exportDb());
    const current = await db.getProviderConnectionById(account.id);
    await db.updateProviderConnection(account.id, {
      accessToken: "other",
      ...(mode === "grant" && { refreshToken: "other-grant" }),
      ...(mode === "proxy" && { providerSpecificData: { proxyPoolId: "replacement" } }),
      ...(mode === "project" && { projectId: "other" }),
    }, mode === "operator" ? {} : { expected: current._writeFence });
    expect(await recordProviderAccessFailure(account.id, "TOS_VIOLATION", fence)).toBe(false);
    expect(await db.getProviderConnectionById(account.id)).toMatchObject({ isActive: true, testStatus: "active" });
  });

  it.each(["replacement", "import", "cancelled"])("does not quarantine a different or stale credential on %s", async mode => {
    const { recordProviderAccessFailure } = await import("@/sse/services/providerAccessState.js");
    const account = await add("codex", "original");
    const controller = new AbortController();
    const selected = await choose("codex", base, { signal: controller.signal });
    if (mode === "replacement") await db.updateProviderConnection(account.id, { accessToken: "replacement" });
    else if (mode === "import") await db.importDb(await db.exportDb());
    else controller.abort();
    expect(await recordProviderAccessFailure(account.id, "account_deactivated", selected._healthWriteFence)).toBe(false);
    expect(await db.getProviderConnectionById(account.id)).toMatchObject({ testStatus: "active", isActive: true });
  });

  it.each(["claude_reauth_required", "claude_account_on_hold", "claude_oauth_policy_denied"])(
    "only a genuinely new Claude sign-in can release reauthentication, never an account hold (%s)", async reason => {
      const email = "reauth@example.test";
      const first = await add("claude", "initial", { email, refreshToken: "original-proof" });
      const reauth = reason === "claude_reauth_required";
      await db.updateProviderConnection(first.id, { isActive: false, claudeAccessFailure: reason,
        testStatus: reauth ? "needs_reauth" : "restricted", errorCode: reauth ? 401 : 403 });
      await db.updateProviderConnection(first.id, { isActive: true, testStatus: "active", claudeAccessFailure: null });
      const denied = { code: "PROVIDER_ACCESS_RESTRICTED" };
      await expect(add("claude", "access-only", { email, refreshToken: "original-proof" })).rejects.toMatchObject(denied);
      expect(await db.getProviderConnectionById(first.id)).toMatchObject({ isActive: false, accessToken: first.accessToken,
        claudeAccessFailure: reason, refreshToken: "original-proof" });
      const replacement = add("claude", "replacement", { email, refreshToken: "replacement-proof" });
      if (!reauth) {
        await expect(replacement).rejects.toMatchObject(denied);
        expect(await db.getProviderConnectionById(first.id)).toMatchObject({ refreshToken: "original-proof", isActive: false, testStatus: "restricted" });
        return;
      }
      await expect(replacement).resolves.toMatchObject({ id: first.id, refreshToken: "replacement-proof",
        testStatus: "active", claudeAccessFailure: null, isActive: true, errorCode: null });
      expect(await choose("claude", "claude-sonnet-5-5")).toMatchObject({ connectionId: first.id, accessToken: "fixture-replacement" });
    });

  it("applies a verified hold to the stored Claude OAuth alias, not the separate public API", async () => {
    const { recordClaudeAccessFailure } = await import("@/sse/services/claudeConnectionState.js");
    for (const provider of ["cc", "anthropic"]) {
      const row = await add(provider, "legacy");
      const saved = await db.getProviderConnectionById(row.id);
      await recordClaudeAccessFailure(row.id, "claude_account_on_hold", saved._writeFence);
      await db.updateProviderConnection(row.id, { testStatus: "active", isActive: true });
      expect(await db.getProviderConnectionById(row.id)).toMatchObject(provider === "cc"
        ? { testStatus: "restricted", isActive: false, claudeAccessFailure: "claude_account_on_hold" }
        : { testStatus: "active", isActive: true });
    }
  });

  it("stops a revoked Codex grant before dispatch, while a transient grant error leaves the registration intact", async () => {
    const { checkAndRefreshToken } = await import("@/sse/services/tokenRefresh.js");
    const account = await add("codex", "revoked", { expiresAt: iso(-1000), refreshToken: "rejected-grant" });
    const selected = await choose("codex", base);
    io.refresh.mockResolvedValueOnce({ error: "unrecoverable_refresh_error", code: "refresh_token_reused" });
    await expect(checkAndRefreshToken("codex", selected)).rejects.toMatchObject({ status: 401, code: "upstream_reauthentication_required" });
    expect(await db.getProviderConnectionById(account.id)).toMatchObject({ testStatus: "needs_reauth", isActive: false });
    expect(await choose("codex", base)).toBeNull();
    const peer = await add("codex", "fresh", { expiresAt: iso(60000), refreshToken: "different-grant" });
    io.refresh.mockResolvedValueOnce(null);
    expect((await checkAndRefreshToken("codex", await choose("codex", base))).accessToken).toBe(peer.accessToken);
    expect(await db.getProviderConnectionById(peer.id)).toMatchObject({ testStatus: "active", isActive: true });
    expect(io.fetch).not.toHaveBeenCalled();
  });

  it("requires a real operator replacement before restoring access for a revoked API key", async () => {
    const { recordProviderAccessFailure } = await import("@/sse/services/providerAccessState.js");
    const account = await add("openai", "api", { apiKey: "old-key", authType: "apikey" });
    const { _writeFence } = await db.getProviderConnectionById(account.id);
    expect(await recordProviderAccessFailure(account.id, "credential_revoked", _writeFence)).toBe(true);
    const same = await db.updateProviderConnection(account.id, { apiKey: "old-key", testStatus: "active", isActive: true });
    expect(same).toMatchObject({ isActive: false, testStatus: "needs_reauth" });
    const replacement = await db.updateProviderConnection(account.id, { apiKey: "new-key", testStatus: "active", isActive: true });
    expect(replacement.providerAccessFailure).toBeNull();
    expect(await choose("openai", "m")).toMatchObject({ connectionId: account.id, apiKey: "new-key" });
  });

  it.each(["restricted", "needs_reauth"])("keeps a status-only %s hold across metadata, activation and stale health writes", async testStatus => {
    const { PUT } = await import("@/app/api/providers/[id]/route.js");
    const { id } = await add("openai", "legacy", { authType: "apikey", apiKey: "blocked", testStatus, isActive: false });
    const save = data => PUT(new Request("http://local/connection", { method: "PUT", body: JSON.stringify(data) }), { params: { id } });
    expect((await save({ name: "renamed" })).status).toBe(200);
    for (const patch of [{ isActive: true }, { testStatus: "unknown" }, { testStatus: "active", isActive: true, apiKey: " blocked " }]) {
      expect((await save(patch)).status).toBe(409);
    }
    for (const patch of [{ isActive: 1 }, { apiKey: "  " }, { apiKey: {} }]) expect((await save(patch)).status).toBe(400);
    await db.updateProviderConnection(id, { isActive: true, testStatus: "active" });
    expect(await db.getProviderConnectionById(id)).toMatchObject({ name: "renamed", isActive: false, apiKey: "blocked", testStatus });
    expect(await choose("openai", "m")).toBeNull();
    const renewed = await save({ isActive: true, apiKey: "replacement", testStatus: "active" });
    if (testStatus === "needs_reauth") {
      expect(renewed.status).toBe(200);
      expect(await choose("openai", "m")).toMatchObject({ connectionId: id, apiKey: "replacement" });
    } else {
      expect(renewed.status).toBe(409);
      expect(await db.getProviderConnectionById(id)).toMatchObject({ apiKey: "blocked", testStatus, isActive: false });
    }
  });

  it("refuses a capped diagnostic account without probing another connection or recording inference", async () => {
    const capped = await add("codex", "reserved", { quotaCaps: { weekly: 60 } });
    const other = await add("codex", "other");
    expect(await choose("codex", base, { requiredConnectionId: capped.id, probeOnly: true })).toBeNull();
    expect(io.codex).not.toHaveBeenCalled();
    expect(await choose("codex", base, { requiredConnectionId: other.id, probeOnly: true })).toMatchObject({ connectionId: other.id });
  });

  it("filters durable restrictions, unrelated prefixes and nonmatching variants before quota reads or pins", async () => {
    await db.updateSettings({ quotaAwareSelection: true, quotaAwareProviders: ["codex"], fallbackStrategy: "round-robin" });
    await add("codex", "revoked", { testStatus: "needs_reauth" });
    await add("codex", "restricted", { testStatus: "restricted" });
    const denied = await add("codex", "not-this-route", { providerSpecificData: {
      prefix: "openai", enabledModels: [`openai/${base}`, `${base}-review`, `${base}-fast`, `${base}[1m]`, null, "*"] },
      quotaCaps: { session: 90 } });
    const allowed = await add("codex", "allowed", { providerSpecificData: { prefix: "mine", enabledModels: [` mine/${base} `] } });
    const options = { preferredConnectionId: denied.id, retryConnectionId: denied.id, sessionKey: "pinned" };
    expect(await choose("cx", base, options)).toMatchObject({ connectionId: allowed.id });
    expect(io.codex.mock.calls.map(([token]) => token)).toEqual([allowed.accessToken]);
    expect((await db.getProviderConnectionById(denied.id)).consecutiveUseCount).toBeUndefined();
    expect(await choose("cx", `${base}-ultrafast`, options)).toBeNull();
    expect(io.codex).toHaveBeenCalledOnce();
  });

  it("resolves declared Antigravity tiers, not arbitrary aliases, and checks the grounding model independently of the search lock", async () => {
    const first = await add("antigravity", "low", { providerSpecificData: { enabledModels: [`ag/${low}`] } });
    const second = await add("antigravity", "high", { providerSpecificData: { enabledModels: [`antigravity/${high}`] } });
    const pin = { preferredConnectionId: first.id, retryConnectionId: first.id };
    expect(await choose("ag", high, pin)).toMatchObject({ connectionId: second.id });
    expect(await choose("ag", `${agBase}(high)`, pin)).toMatchObject({ connectionId: second.id });
    expect(await choose("ag", agBase, { ...pin, thinkingIntent: { mode: "level", level: "high" } })).toMatchObject({ connectionId: second.id });
    expect(await choose("ag", `${agBase}(other)`, pin)).toBeNull();
    expect(await choose("ag", high, { ...pin, lockModel: "websearch:antigravity" })).toMatchObject({ connectionId: second.id });
    await db.updateProviderConnection(second.id, { [`modelLock_${high}`]: iso(80_000) });
    expect(await choose("ag", high, { ...pin, lockModel: "websearch:antigravity" })).toMatchObject({ allRateLimited: true, retryAfter: iso(80_000) });
    expect(await choose("ag", low)).toMatchObject({ connectionId: first.id });
  });

  it("preserves legacy unrestricted rows and does not turn a discovery-only list into another provider's admission policy", async () => {
    const row = await add("antigravity", "legacy");
    for (const enabledModels of [undefined, [], "not-an-array"]) {
      await db.updateProviderConnection(row.id, { providerSpecificData: { enabledModels } });
      expect(await choose("ag", high)).toMatchObject({ connectionId: row.id });
    }
    await db.updateProviderConnection(row.id, { providerSpecificData: { enabledModels: [null, " ", {}] } });
    expect(await choose("ag", high)).toBeNull();
    const other = await add("openai", "different", { providerSpecificData: { enabledModels: ["other"] } });
    expect(await choose("openai", base)).toMatchObject({ connectionId: other.id });
  });

  it.each(["combo", "change during preparation"])("dispatches only the eligible resolved Codex leaf through real chat: %s", async scenario => {
    const { handleChat } = await import("@/sse/handlers/chat.js");
    const priorAccounts = (await db.getUsageHistory()).map(row => row.connectionId);
    const first = await add("codex", "not-allowed", { providerSpecificData: {
      enabledModels: scenario === "combo" ? ["my-combo", "my-alias"] : [base],
    } });
    const second = await add("codex", "allowed", { providerSpecificData: { enabledModels: [base] } });
    if (scenario === "combo") {
      await db.setModelAlias("my-alias", `cx/${base}`);
      await db.createCombo({ name: "my-combo", models: ["my-alias"] });
    } else {
      // Model declarations are read by the real core *after* selection,
      // before dispatch. The account's permissions can change during it.
      io.prepare.mockImplementationOnce(async () => {
        await db.updateProviderConnection(first.id, { providerSpecificData: { enabledModels: [`${base}-review`] } });
      });
    }
    io.fetch.mockImplementation(async () => Response.json({
      id: "resp_account_fixture", object: "response", status: "completed", model: base,
      output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "OK" }] }],
      usage: { input_tokens: 2, output_tokens: 1, total_tokens: 3 },
    }));
    const response = await handleChat(new Request("http://localhost/v1/chat/completions", {
      method: "POST", headers: { "content-type": "application/json", "x-connection-id": first.id },
      body: JSON.stringify({ model: scenario === "combo" ? "my-combo" : `cx/${base}`,
        stream: false, messages: [{ role: "user", content: "fixture" }] }),
    }));
    const answer = await response.json();
    expect(response.status, JSON.stringify(answer)).toBe(200);
    expect(answer.choices[0].message.content).toBe("OK");
    expect(io.fetch.mock.calls.map(([, init]) => new Headers(init.headers).get("authorization"))).toEqual([`Bearer ${second.accessToken}`]);
    expect((await db.getProviderConnectionById(first.id)).lastError).toBeUndefined();
    await db.flushUsageQueue();
    expect((await db.getUsageHistory()).map(row => row.connectionId).sort()).toEqual([...priorAccounts, second.id].sort());
  });

  it("rechecks an allowlist edited during a quota probe", async () => {
    await db.updateSettings({ quotaAwareSelection: true, quotaAwareProviders: ["codex"] });
    const row = await add("codex", "probe", { providerSpecificData: { enabledModels: [base] } });
    const entered = Promise.withResolvers();
    const response = Promise.withResolvers();
    io.codex.mockImplementationOnce(() => { entered.resolve(); return response.promise; });
    const pending = choose("codex", base, { preferredConnectionId: row.id });
    await entered.promise;
    await db.updateProviderConnection(row.id, { providerSpecificData: { enabledModels: [`${base}-review`] } });
    response.resolve({ quotas: { session: { used: 1, total: 100 } } });
    expect(await pending).toBeNull();
  });

  it.each(["success", "failure"])("does not let an old quota probe's %s overwrite a later recovery observation", async outcome => {
    const { createQuotaSnapshotCache } = await import("@/sse/services/quotaAwareSelection.js");
    const cache = createQuotaSnapshotCache();
    const delayed = Promise.withResolvers();
    const old = cache.getOrFetch("observed", () => delayed.promise);
    const recovered = { remainingFraction: 0.9, fetchedAt: epoch };
    cache.set("observed", recovered);
    if (outcome === "success") delayed.resolve({ remainingFraction: 0, blockingExhausted: true });
    else delayed.reject(new Error("stale probe failure"));
    expect(await old).toMatchObject({ remainingFraction: 0.9 });
    expect(cache.get("observed")).toEqual(recovered);
  });

  it("ranks GLM by the live session regardless of window order, without treating expired headroom as current", async () => {
    const { normalizeQuotasToSnapshot } = await import("@/sse/services/quotaAwareSelection.js");
    const usage = { quotas: {
      "Weekly (7d)": { remainingPercentage: 30, resetAt: iso(250_000) },
      "Session (3h)": { remainingPercentage: 90, resetAt: iso(30_000) },
    } };
    expect(normalizeQuotasToSnapshot("glm", usage, null, epoch).remainingFraction).toBe(0.9);
    expect(normalizeQuotasToSnapshot("glm", usage, null, epoch + 30_000).remainingFraction).toBe(0.3);
    expect(normalizeQuotasToSnapshot("glm", usage, null, epoch + 250_000).remainingFraction).toBeNull();
  });

  it.each(["cap", "credential gate", "list edit"])("keeps the precise Codex lock when a recovery read encounters a %s", async scenario => {
    const row = await add("codex", "recovery", { providerSpecificData: { workspaceId: "workspace", enabledModels: [base] },
      quotaCaps: { session: 50 } });
    const selected = await choose("cx", base);
    const context = auth.captureCodexEntitlementContext("codex", await db.getProviderConnectionById(row.id));
    expectFailure("codex", 429);
    await auth.markAccountUnavailable(row.id, 429, { code: "usage_limit_reached" }, "codex", base,
      epoch + 180_000, context, selected._healthWriteFence);
    vi.setSystemTime(epoch + 31_000);
    await db.updateSettings({ quotaAwareSelection: true, quotaAwareProviders: ["codex"] });
    io.codex.mockImplementationOnce(async () => {
      if (scenario === "credential gate") await db.updateProviderConnection(row.id, { modelLock___all: iso(240_000) });
      if (scenario === "list edit") await db.updateProviderConnection(row.id, { providerSpecificData: {
        workspaceId: "workspace", enabledModels: [`${base}-review`],
      } });
      return { recoveryEvidence: { accountId: "workspace", families: ["normal"] },
        quotas: { session: { used: scenario === "cap" ? 75 : 5, total: 100, resetAt: iso(300_000) } } };
    });
    const next = await choose("cx", base);
    expect(io.codex.mock.calls.at(-1)[2]).toMatchObject({ recoveryAccountId: "workspace", force: true });
    if (scenario === "list edit") expect(next).toBeNull();
    else expect(next).toMatchObject({ allRateLimited: true, retryAfter: iso(scenario === "credential gate" ? 240_000 : 180_000) });
    expect(await db.getProviderConnectionById(row.id)).toMatchObject({ [`modelLock_${base}`]: iso(180_000) });
  });

  it("retains a passive observation across disable/re-enable and chooses the earliest account after all its applicable gates", async () => {
    await db.updateSettings({ quotaAwareSelection: true, quotaAwareProviders: ["codex"] });
    const observed = await add("codex", "observed");
    const locked = await add("codex", "locked");
    await db.updateProviderConnection(locked.id, { rateLimitedUntil: iso(50_000), [`modelLock_${base}`]: iso(10_000), modelLock_unrelated: iso(90_000) });
    io.codex.mockResolvedValue({ quotas: { weekly: { remaining: 0, resetAt: iso(60_000) } } });
    const retry = { allRateLimited: true, retryAfter: iso(50_000), lastErrorCode: 429 };
    expect(await choose("cx", base)).toMatchObject(retry);
    await db.updateProviderConnection(observed.id, { isActive: false });
    expect(await choose("cx", base)).toMatchObject(retry);
    await db.updateProviderConnection(observed.id, { isActive: true });
    expect(await choose("cx", base)).toMatchObject(retry);
    expect(io.codex.mock.calls.map(([token]) => token)).toEqual([observed.accessToken]);
  });
});

describe("overlapping account outcomes", () => {
  it.each([false, true])("preserves the newer same-model failure against old success (stream=%s) and delayed error", async stream => {
    const row = await add("openai", "shared", { testStatus: "unavailable", lastError: "old error" });
    const slowSuccess = await choose("openai", base);
    const slowError = await choose("openai", base);
    const recent = await choose("openai", base);
    expectFailure("openai", 429);
    await fail(recent, base);
    expect(await success(slowSuccess, base, stream)).toBe(false);
    await fail(slowError, base, 500, "Delayed failure", 120_000);
    expect(await db.getProviderConnectionById(row.id)).toMatchObject({
      [`modelLock_${base}`]: iso(60_000), testStatus: "unavailable", errorCode: 429, lastError: "Quota exhausted",
    });
    vi.setSystemTime(epoch + 60_000);
    expect(await success(await choose("openai", base), base)).toBe(true);
    expect(await db.getProviderConnectionById(row.id)).toMatchObject({ [`modelLock_${base}`]: null, testStatus: "active", lastError: null });
  });

  it("redacts provider diagnostics before persisting or logging a cooldown", async () => {
    const row = await add("openai", "safe-error");
    const selected = await choose("openai", base);
    expectFailure("openai", 429);
    await fail(selected, base, 429, "Quota: Bearer private-fixture-value; retry at https://fixture.invalid/?token=hidden");
    const current = await db.getProviderConnectionById(row.id);
    expect(current.lastError).toContain("Quota:");
    expect(current.lastError).not.toMatch(/private-fixture-value|fixture\\.invalid|hidden/);
    expect(JSON.stringify(diagnostics.error.mock.calls)).not.toMatch(/private-fixture-value|fixture\\.invalid|hidden/);
  });

  it("orders a successful no-op before a late failure without depending on distinct wall-clock times", async () => {
    const row = await add("openai", "healthy");
    const slow = await choose("openai", base);
    const recent = await choose("openai", base);
    await success(recent, base);
    expect(await fail(slow, base)).toMatchObject({ cooldownMs: 0 });
    const current = await db.getProviderConnectionById(row.id);
    expect(current.testStatus).toBe("active");
    expect(current[`modelLock_${base}`]).toBeUndefined();
  });

  it("accepts a newer failure even when an older success cleared pre-existing diagnostics first", async () => {
    const row = await add("openai", "recovered", { testStatus: "unavailable", lastError: "Earlier error" });
    const old = await choose("openai", base);
    const fresh = await choose("openai", base);
    expect(await success(old, base)).toBe(true);
    expectFailure("openai", 429);
    await fail(fresh, base);
    expect(await db.getProviderConnectionById(row.id)).toMatchObject({ [`modelLock_${base}`]: iso(60_000), errorCode: 429 });
  });

  it.each([false, true])("keeps both model cooldowns and the newer diagnosis (reversed=%s)", async reversed => {
    const row = await add("openai", "parallel");
    const first = await choose("openai", "first");
    const second = await choose("openai", "second");
    const results = [
      [first, "first", 429, "Older quota error", 120_000],
      [second, "second", 500, "Newer capacity failure", 40_000],
    ];
    if (reversed) results.reverse();
    for (const result of results) {
      expectFailure("openai", result[2]);
      await fail(...result);
    }
    expect(await db.getProviderConnectionById(row.id)).toMatchObject({
      modelLock_first: iso(120_000), modelLock_second: iso(40_000), errorCode: 500, lastError: "Newer capacity failure",
    });
    expect(await choose("openai", "third")).toMatchObject({ connectionId: row.id });
  });

  it("keeps an account-wide gate despite a stale sibling result and a scoped management unlock", async () => {
    const row = await add("modelscope", "account-wide");
    const early = await choose("modelscope", "early");
    const late = await choose("modelscope", "late");
    expectFailure("modelscope", 403);
    await fail(late, "late", 403, "403 Aliyun account is not real-name verified", 100_000);
    expect(await success(early, "early")).toBe(false);
    await db.updateProviderConnection(row.id, { modelLock_early: iso(2_000), modelLock_manual: "2099-01-01T00:00:00Z" });
    await db.updateProviderConnection(row.id, { testStatus: "active", modelLock_early: null, lastError: null });
    expect(await db.getProviderConnectionById(row.id)).toMatchObject({ testStatus: "unavailable", errorCode: 403,
      modelLock_early: null, modelLock___all: iso(100_000), modelLock_manual: "2099-01-01T00:00:00Z" });
    expect(await choose("modelscope", "early")).toMatchObject({ allRateLimited: true, retryAfter: iso(100_000) });
  });

  it.each(["replacement", "cycle", "import", "revoked", "policy", "cancelled"])("drops stale callbacks after %s", async action => {
    const controller = new AbortController();
    const row = await add("openai", "identity", { testStatus: "unavailable", lastError: "Previous failure" });
    const slow = await choose("openai", base, { signal: controller.signal });
    const failed = await choose("openai", base, { signal: controller.signal });
    if (action === "replacement") await db.updateProviderConnection(row.id, { accessToken: "replacement" });
    if (action === "cycle") {
      await db.updateProviderConnection(row.id, { isActive: false });
      await db.updateProviderConnection(row.id, { isActive: true });
    }
    if (action === "import") await db.importDb(await db.exportDb());
    if (action === "revoked") await db.updateProviderConnection(row.id, { testStatus: "needs_reauth", errorCode: 401 });
    if (action === "policy") await db.updateProviderConnection(row.id, { testStatus: "restricted", errorCode: 403 });
    if (action === "cancelled") controller.abort();
    const before = await db.getProviderConnectionById(row.id);
    expect(await success(slow, base)).toBe(false);
    await fail(failed, base);
    expect(await db.getProviderConnectionById(row.id)).toEqual(before);
  });

  it("rejects a code-only concurrent diagnosis even when the text matches, and retains current proxy and quota settings", async () => {
    const row = await add("codex", "same-message", { testStatus: "unavailable", lastError: "Same diagnostic", errorCode: 500 });
    const selected = await choose("cx", base);
    await db.updateProviderConnection(row.id, { errorCode: 401 });
    expect(await success(selected, base)).toBe(false);
    const now = await choose("cx", base);
    const patch = { quotaCaps: { weekly: 50 }, providerSpecificData: { strictProxy: true, proxyPoolId: "new-pool" } };
    await db.updateProviderConnection(row.id, patch);
    expect(await auth.revalidateAccountAdmission(now, now, base)).toBe(false);
    await fail(now, base);
    expect(await db.getProviderConnectionById(row.id)).toMatchObject({ ...patch, errorCode: 401, lastError: "Same diagnostic" });
  });

  it("merges passive metadata without undoing a concurrent revocation or restoring a rejected credential", async () => {
    const row = await add("antigravity", "metadata");
    const { _writeFence: expected } = await db.getProviderConnectionById(row.id);
    const refused = { testStatus: "needs_reauth", errorCode: 401, lastError: "Sign in again" };
    await db.updateProviderConnection(row.id, refused);
    await db.updateProviderConnection(row.id, { providerSpecificData: { region: "test-region" } }, { expected });
    expect(await db.getProviderConnectionById(row.id)).toMatchObject(refused);
    const updated = await db.getProviderConnectionById(row.id);
    await db.updateProviderConnection(row.id, { accessToken: "new-credential" });
    await expect(db.updateProviderConnection(row.id, { providerSpecificData: { region: "stale-region" } },
      { expected: updated._writeFence })).rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
    expect(await db.getProviderConnectionById(row.id)).toMatchObject({
      ...refused, accessToken: "new-credential", providerSpecificData: { region: "test-region" },
    });
  });

  it("neither reuses an obsolete named proxy nor applies its late denial to the new route", async () => {
    const pool = await db.createProxyPool({ name: "admission", proxyUrl: "http://proxy.invalid:3128", strictProxy: true });
    const row = await add("antigravity", "policy", { providerSpecificData: { proxyPoolId: pool.id } });
    const selected = await choose("ag", high);
    expect(await auth.revalidateAccountAdmission(selected, selected, high)).toBe(true);
    await db.updateProxyPool(pool.id, { proxyUrl: "http://replacement.invalid:3128" });
    expect(await auth.revalidateAccountAdmission(selected, selected, high)).toBe(false);
    await quotaError(selected);
    expect(io.google).not.toHaveBeenCalled();
    await fail(selected, high);
    expect((await db.getProviderConnectionById(row.id)).lastError).toBeUndefined();
    expect((await choose("ag", high)).providerSpecificData.connectionProxyUrl).toBe("http://replacement.invalid:3128");
  });

  it("revalidates the live cooldown after a real OAuth credential commit instead of trusting the old snapshot", async () => {
    const { updateProviderCredentials } = await import("@/sse/services/tokenRefresh.js");
    const row = await add("antigravity", "rotate");
    const selected = await choose("ag", high);
    const { _writeFence: expected } = await db.getProviderConnectionById(row.id);
    await db.updateProviderConnection(row.id, { rateLimitedUntil: iso(60_000), testStatus: "unavailable", lastError: "Account quota", errorCode: 429 });
    expect(await updateProviderCredentials(row.id, { accessToken: "rotated", testStatus: "active" }, { expected })).toBe(true);
    expect(await auth.revalidateAccountAdmission(selected, { ...selected, accessToken: "rotated" }, high)).toBe(false);
    expect(await db.getProviderConnectionById(row.id)).toMatchObject({ accessToken: "rotated", lastError: "Account quota", rateLimitedUntil: iso(60_000) });
    const { getProviderConnectionHealth } = await import("@/lib/db/repos/connectionsRepo.js");
    expect((await getProviderConnectionHealth()).locked).toBe(1);
    vi.setSystemTime(epoch + 60_000);
    expect((await getProviderConnectionHealth()).locked).toBe(0);
    const eligible = await choose("ag", high);
    const live = await db.getProviderConnectionById(row.id);
    await updateProviderCredentials(row.id, { accessToken: "rotated-again" }, { expected: live._writeFence });
    expect(await auth.revalidateAccountAdmission(eligible, { ...eligible, accessToken: "rotated-again" }, high)).toBe(true);
    expect(await success(eligible, high)).toBe(true);
  });
});

describe("Antigravity observation ordering", () => {
  it("records only a trusted quota refusal against its live registration and stops without a strike", async () => {
    const row = await add("antigravity", "quota-denied", { projectId: "quota-project" });
    const selected = await choose("ag", high);
    const { getAntigravityUsage } = await vi.importActual("open-sse/services/usage/google.js");
    io.google.mockImplementation(getAntigravityUsage);
    io.fetch.mockResolvedValueOnce(Response.json([{ error: { code: 7, status: "PERMISSION_DENIED", details: [{
      "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason: "ACCOUNT_SUSPENDED",
      domain: "cloudcode-pa.googleapis.com", metadata: { appeal_url: "https://private.invalid/appeal" },
    }] } }], { status: 403 }));
    const result = await quotaError(selected);
    expect(result).toEqual({ accountPolicyDenied: true, policyReason: "ACCOUNT_SUSPENDED", httpStatus: 403, shouldFallback: false });
    const saved = await db.getProviderConnectionById(row.id);
    expect(saved).toMatchObject({ isActive: false, testStatus: "restricted", errorCode: 403, providerAccessFailure: "ACCOUNT_SUSPENDED" });
    expect(JSON.stringify([result, saved.lastError])).not.toMatch(/private|appeal_url|fixture-quota-denied/);
    expect(ag.getAntigravityStrikeInfo().counts.size).toBe(0);
    const { verifyGoogleAccess } = await import("open-sse/services/projectId.js");
    expect(await verifyGoogleAccess({ ...row, connectionId: row.id, model: low })).toMatchObject({
      eligible: false, accountPolicyDenied: true, policyReason: "ACCOUNT_SUSPENDED",
    });
    expect(io.fetch).toHaveBeenCalledOnce();
  });

  it("does not publish an obsolete quota denial after a credential is replaced", async () => {
    const row = await add("antigravity", "stale-denial");
    const selected = await choose("ag", high);
    const reached = Promise.withResolvers();
    const reply = Promise.withResolvers();
    const { getAntigravityUsage } = await vi.importActual("open-sse/services/usage/google.js");
    io.google.mockImplementation(getAntigravityUsage);
    io.fetch.mockImplementationOnce(() => { reached.resolve(); return reply.promise; });
    const pending = quotaError(selected);
    await reached.promise;
    await db.updateProviderConnection(row.id, { accessToken: "replacement" });
    reply.resolve(Response.json({ error: { details: [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo",
      reason: "VALIDATION_REQUIRED", domain: "cloudcode-pa.googleapis.com" }] } }, { status: 403 }));
    expect(await pending).toBeNull();
    expect(await db.getProviderConnectionById(row.id)).toMatchObject({ isActive: true, testStatus: "active", accessToken: "replacement" });
    expect(ag.getAntigravityStrikeInfo().counts.size).toBe(0);
    io.fetch.mockResolvedValueOnce(Response.json({ cloudaicompanionProject: "project-proof" }));
    const { getProjectIdForConnection } = await import("open-sse/services/projectId.js");
    expect(await getProjectIdForConnection(row.id, row.accessToken, "antigravity")).toBe("project-proof");
  });

  it("coalesces a fenced quota read but does not make its first caller own a live peer's observation", async () => {
    const row = await add("antigravity", "shared-read", { projectId: "account-bound" });
    const caller = new AbortController();
    const first = await choose("ag", high, { signal: caller.signal });
    const second = await choose("ag", high);
    const reached = Promise.withResolvers();
    const reply = Promise.withResolvers();
    io.google.mockImplementationOnce((_token, _data, _proxy, options) => {
      reached.resolve(options);
      return reply.promise;
    });
    const old = quotaError(first);
    const peer = quotaError(second);
    const options = await reached.promise;
    expect(options).toMatchObject({ connectionId: row.id, projectId: "account-bound" });
    caller.abort(new Error("left quota read"));
    expect(await old).toBeNull();
    expect(options.signal.aborted).toBe(false);
    reply.resolve({ quotas: { [high]: { remainingPercentage: 0, resetAt: iso(60_000) } } });
    expect(await peer).toBe(epoch + 60_000);
    expect(io.google).toHaveBeenCalledOnce();
  });

  it("does not publish a delayed quota read or increment strikes after a newer same-tier success", async () => {
    const row = await add("antigravity", "wait");
    const slow = await choose("ag", high);
    const fresh = await choose("ag", high);
    const entered = Promise.withResolvers();
    const response = Promise.withResolvers();
    io.google.mockImplementationOnce(() => { entered.resolve(); return response.promise; });
    const pending = quotaError(slow);
    await entered.promise;
    await success(fresh, high);
    response.resolve({ quotas: { [high]: { remainingPercentage: 0, resetAt: iso(60_000) } } });
    expect(await pending).toBeNull();
    expect(ag.getAntigravityStrikeInfo().counts.size).toBe(0);
    expect(await choose("ag", high)).toMatchObject({ connectionId: row.id });
  });

  it("keeps later strikes across an old success but does not transfer the block to replacement credentials", async () => {
    const row = await add("antigravity", "stale-success");
    const old = await choose("ag", high);
    await quotaError(await choose("ag", high));
    ag.clearAntigravityStrikes(row.id, high, old._healthWriteFence);
    await quotaError(await choose("ag", high));
    expect(await quotaError(await choose("ag", high))).toBe(epoch + 900_000);
    expect(await choose("ag", high)).toMatchObject({ allRateLimited: true, retryAfter: iso(900_000) });
    await db.updateProviderConnection(row.id, { accessToken: "replacement" });
    expect(await choose("ag", high)).toMatchObject({ accessToken: "replacement" });
  });

  it.each([240_000, 900_000])("retains the actual reset %i while removing a synthetic block", async delay => {
    const row = await add("antigravity", "overlap");
    for (let i = 0; i < 3; i++) await ag.handleAntigravityQuotaError(row.id, 429, high, row.accessToken, {});
    vi.setSystemTime(epoch + 31_000);
    io.google.mockResolvedValueOnce({ quotas: { [high]: { remainingPercentage: 0, resetAt: iso(delay) } } });
    await ag.refreshAntigravityQuota(row.id, row.accessToken, {});
    expect(await choose("ag", high)).toMatchObject({ allRateLimited: true, retryAfter: iso(900_000) });
    ag.clearAntigravityStrikes(row.id, high);
    expect(await choose("ag", high)).toMatchObject({ allRateLimited: true, retryAfter: iso(delay) });
  });
});

describe("account-bound video refresh", () => {
  it("keeps a polling cooldown scoped to its creating credential instead of asking a sibling about its job", async () => {
    const { handleVideoGet } = await import("@/sse/handlers/videoGeneration.js");
    const row = await add("xai", "locked-poll");
    await add("xai", "other-poll");
    await db.updateProviderConnection(row.id, { modelLock___video__: iso(60_000), errorCode: 429, lastError: "Quota exhausted" });
    const request = new Request("http://localhost/v1/videos/fixture", { headers: { "x-connection-id": row.id } });
    const response = await handleVideoGet(request, "fixture");
    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("60");
    expect(io.fetch).not.toHaveBeenCalled();
    expect(await choose("xai", "grok-imagine-video")).toMatchObject({ connectionId: row.id });
  });

  it("consumes the token-expiry rejection and does not resend when admission is lost during renewal", async () => {
    const { handleVideoGet } = await import("@/sse/handlers/videoGeneration.js");
    const row = await add("xai", "video", { refreshToken: "fixture-refresh" });
    const expired = Response.json({ error: { code: "access_token_expired" } }, { status: 401 });
    io.fetch.mockResolvedValueOnce(expired);
    io.refresh.mockImplementationOnce(async () => {
      await db.updateProviderConnection(row.id, { modelLock___video__: iso(60_000), lastError: "Newer error", testStatus: "unavailable" });
      return { accessToken: "new-access", refreshToken: "new-refresh" };
    });
    const request = new Request("http://localhost/v1/videos/fixture", { headers: { "x-connection-id": row.id } });
    const response = await handleVideoGet(request, "fixture");
    expect(response.status).toBe(503);
    expect(expired.bodyUsed).toBe(true);
    expect(expired.body.locked).toBe(false);
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(await db.getProviderConnectionById(row.id)).toMatchObject({ modelLock___video__: iso(60_000), lastError: "Newer error", accessToken: "new-access" });
  });
});
