import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureExpectedDiagnostics } from "../helpers/expectedDiagnostics.js";

// Real connection selection, grant queue, SQLite writer and import revisions.
// Only the provider transport is synthetic; no fixture may contact an origin.
const send = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: send }));

const globals = ["_dbAdapter", ...["db.lifecycle", "db.importState", "shutdown.lifecycle", "proactiveRefreshTails",
  "accountOutcomes.v1"].map(key => Symbol.for(`kitsunerouter.${key}`))];
const previous = new Map();
const now = Date.parse("2026-12-25T10:15:00Z");
const iso = delta => new Date(now + delta).toISOString();
let root, db, service, scheduler, lifecycle, auth, diagnostics;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "kitsune-token-registration-"));
  for (const key of globals) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    delete globalThis[key];
  }
  vi.stubEnv("DATA_DIR", join(root, "data"));
  vi.stubEnv("HOME", root);
  vi.stubEnv("KITSUNE_ROUTER_MANAGED_SHUTDOWN", "1");
  vi.stubEnv("LOG_LEVEL", "error");
  vi.stubGlobal("fetch", () => { throw new Error("Unexpected outbound fetch"); });
  vi.resetModules();
  lifecycle = await import("@/lib/shutdownLifecycle.js");
  db = await import("@/lib/db/index.js");
  db.configureDbLifecycle({ managed: true });
  auth = await import("@/sse/services/auth.js");
  service = await import("@/sse/services/tokenRefresh.js");
  scheduler = await import("@/sse/services/backgroundTokenRefresh.js");
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(now);
  send.mockReset();
  await db.importDb({ settings: { quotaAwareSelection: false }, providerConnections: [] });
  diagnostics = captureExpectedDiagnostics();
});
afterEach(() => {
  vi.useRealTimers();
  diagnostics.verify();
});
afterAll(async () => {
  await db?.closeDb();
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
  await rm(root, { recursive: true, force: true });
});

async function add(name, patch = {}) {
  const { id } = await db.createProviderConnection({ provider: "codex", authType: "oauth", name,
    accessToken: `${name}-old`, refreshToken: `${name}-proof`, idToken: `${name}-identity`,
    testStatus: "active", expiresAt: iso(-1000), expiresIn: 3600, lastRefreshAt: iso(-3_601_000), ...patch });
  return db.getProviderConnectionById(id);
}
const fresh = (lifetime = 3600) => Response.json({ access_token: "acquired", refresh_token: "rotated",
  id_token: "new-identity", expires_in: lifetime });
function holdGrant() {
  const entered = Promise.withResolvers();
  const grant = Promise.withResolvers();
  send.mockImplementationOnce((_url, { signal }) => {
    entered.resolve(signal);
    // HTTP cancellation cannot undo a provider-side rotation whose response
    // has already been accepted by the transport.
    return grant.promise;
  });
  return { entered: entered.promise, finish: grant.resolve };
}

describe("proactive renewal against a live registration", () => {
  it.each([0, -5, "0.0", "-2", "1e100", { malformed: true }, null])("saves the rotated proof and clears a stale lifetime on %j", async invalid => {
    const row = await add(`invalid-${JSON.stringify(invalid)}`);
    await db.updateProviderConnection(row.id, { tokenExpiresAt: iso(-500) });
    const original = await db.getProviderConnectionById(row.id);
    send.mockResolvedValueOnce(fresh(invalid));
    const result = await service.checkAndRefreshToken("codex", original);
    expect(result).toMatchObject({ accessToken: "acquired", refreshToken: "rotated", expiresAt: null,
      expiresIn: null, tokenExpiresAt: null, lastRefreshAt: iso(0) });
    const saved = await db.getProviderConnectionById(row.id);
    expect(saved).toMatchObject({ accessToken: "acquired", refreshToken: "rotated", expiresAt: null,
      expiresIn: null, tokenExpiresAt: null, lastRefreshAt: iso(0) });
    vi.setSystemTime(now + 11_000);
    expect((await service.checkAndRefreshToken("codex", original)).accessToken).toBe("acquired");
    expect(send).toHaveBeenCalledOnce();
    expect(original.expiresAt).toBe(iso(-1000));
  });

  it("rechecks a consumed foreground grant before a scheduled renewal, even with an equal issuance stamp", async () => {
    const row = await add("foreground", { lastRefreshAt: String(now / 1000) });
    const held = holdGrant();
    const active = service.checkAndRefreshToken("codex", row);
    await held.entered;
    const scheduled = scheduler.runBackgroundTokenRefreshTick({ loadConnections: async () => [row] });
    held.finish(fresh("3600.125"));
    await Promise.all([active, scheduled]);
    const after = await db.getProviderConnectionById(row.id);
    expect(after).toMatchObject({ accessToken: "acquired", refreshToken: "rotated", idToken: "new-identity",
      expiresAt: iso(3_600_125), expiresIn: 3600.125 });
    expect(send).toHaveBeenCalledOnce();
  });

  it("renews a long-lived idle credential on the four-day boundary under its saved strict pool only once", async () => {
    const pool = await db.createProxyPool({ name: "synthetic", proxyUrl: "http://pool.invalid:8888", strictProxy: true });
    const row = await add("age", { lastRefreshAt: now - 4 * 86_400_000 + 1, expiresAt: iso(7 * 86_400_000),
      providerSpecificData: { proxyPoolId: pool.id } });
    send.mockResolvedValueOnce(fresh());
    await scheduler.runBackgroundTokenRefreshTick();
    expect(send).not.toHaveBeenCalled();
    vi.setSystemTime(now + 1);
    await scheduler.runBackgroundTokenRefreshTick();
    await scheduler.runBackgroundTokenRefreshTick();
    expect(send).toHaveBeenCalledOnce();
    expect(send.mock.calls[0][2]).toMatchObject({ proxyPoolId: pool.id, strictProxy: true, connectionProxyUrl: pool.proxyUrl });
    expect(await db.getProviderConnectionById(row.id)).toMatchObject({ refreshToken: "rotated", lastRefreshAt: iso(1) });
  });

  it("adopts same-registration access, ID and expiry after a native reload without borrowing optional caller fields", async () => {
    const row = await add("reload", { lastRefreshAt: String(now / 1000), providerSpecificData: { workspaceId: "workspace" } });
    const selected = await auth.getProviderCredentials("codex", null, "gpt-6.2-sol");
    selected.providerSpecificData.requestOnly = "keep-on-request";
    await db.updateProviderConnection(row.id, { accessToken: "after-reload", idToken: "reloaded-id", expiresAt: iso(3_600_000),
      lastRefreshAt: `${now}.0`, email: "fixture@example.invalid", scope: "profile openid" }, { expected: row._writeFence });
    const adopted = await service.checkAndRefreshToken("codex", selected);
    expect(adopted).toMatchObject({ accessToken: "after-reload", idToken: "reloaded-id", expiresAt: iso(3_600_000),
      providerSpecificData: { requestOnly: "keep-on-request", workspaceId: "workspace" } });
    expect(selected.accessToken).toBe(row.accessToken);
    expect(await auth.revalidateAccountAdmission(selected, adopted, "gpt-6.2-sol")).toBe(true);
    expect(send).not.toHaveBeenCalled();
  });

  it.each(["disable", "disable and re-enable", "identical import", "new proxy policy"])("stops stale scheduled and interactive selections after %s", async change => {
    const row = await add(`stale-${change.replaceAll(" ", "-")}`);
    const selected = await auth.getProviderCredentials("codex", null, "gpt-6.2-sol");
    if (change === "identical import") await db.importDb(await db.exportDb());
    else if (change === "new proxy policy") await db.updateProviderConnection(row.id, { providerSpecificData: { strictProxy: true, proxyPoolId: "unavailable" } });
    else {
      await db.updateProviderConnection(row.id, { isActive: false });
      if (change === "disable and re-enable") await db.updateProviderConnection(row.id, { isActive: true });
    }
    await expect(service.checkAndRefreshToken("codex", selected)).rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
    await scheduler.runBackgroundTokenRefreshTick({ loadConnections: async () => [row] });
    expect(send).not.toHaveBeenCalled();
    expect((await db.getProviderConnectionById(row.id)).refreshToken).toBe(row.refreshToken);
  });

  it.each(["restricted", "needs_reauth"])("does not commit tokens through a concurrent status-only %s decision", async testStatus => {
    const row = await add("status-" + testStatus);
    await db.updateProviderConnection(row.id, { testStatus });
    await expect(db.updateProviderConnection(row.id, { accessToken: "stale", refreshToken: "stale-rotation" },
      { expected: row._writeFence })).rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
    expect(await db.getProviderConnectionById(row.id)).toMatchObject({
      testStatus, accessToken: row.accessToken, refreshToken: row.refreshToken,
    });
  });

  it("does not write resolved transport credentials into a service-token refresh", async () => {
    const pool = await db.createProxyPool({ name: "github-route", proxyUrl: "http://user:synthetic@pool.invalid:8080", strictProxy: true });
    const row = await add("github", { provider: "github", expiresAt: iso(24 * 3_600_000),
      providerSpecificData: { proxyPoolId: pool.id, copilotToken: "expired", copilotTokenExpiresAt: "broken" } });
    const selected = await auth.getProviderCredentials("github");
    send.mockResolvedValueOnce(Response.json({ token: "new-service-token", expires_at: String(now + 3_600_250) }));
    const result = await service.checkAndRefreshToken("github", selected);
    expect(send.mock.calls[0][2]).toMatchObject({ connectionProxyUrl: pool.proxyUrl, strictProxy: true });
    expect(result.copilotToken).toBe("new-service-token");
    const latest = await db.getProviderConnectionById(row.id);
    expect(latest.providerSpecificData).toEqual({ proxyPoolId: pool.id, copilotToken: "new-service-token", copilotTokenExpiresAt: now / 1000 + 3600.25 });
    expect(latest.lastRefreshAt).toBe(row.lastRefreshAt);
    await service.checkAndRefreshToken("github", selected);
    expect(send).toHaveBeenCalledOnce();
  });

  it("renews expired Claude credentials on demand without clearing an independent quota cooldown", async () => {
    const row = await add("standby", { provider: "claude", testStatus: "unavailable",
      lastError: "quota", rateLimitedUntil: iso(60_000), expiresAt: iso(-36_000_000) });
    await db.updateProviderConnection(row.id, { modelLock_target: iso(120_000) });
    send.mockResolvedValueOnce(Response.json({ access_token: "fresh-claude", expires_in: 3600 }));
    const refreshed = await service.checkAndRefreshToken("claude", row);
    expect(refreshed.accessToken).toBe("fresh-claude");
    expect(await db.getProviderConnectionById(row.id)).toMatchObject({
      accessToken: "fresh-claude", refreshToken: row.refreshToken, testStatus: "unavailable",
      rateLimitedUntil: iso(60_000), modelLock_target: iso(120_000), lastError: "quota",
    });
    await service.checkAndRefreshToken("claude", row);
    expect(send).toHaveBeenCalledOnce();
  });

  it("rejects a grant completing after a same-ID import, without touching that registration's health or credentials", async () => {
    const original = await add("in-flight-import");
    const held = holdGrant();
    const pending = service.checkAndRefreshToken("codex", original);
    await held.entered;
    await db.importDb({ providerConnections: [{ ...original, testStatus: "unavailable", lastError: "preserve", rateLimitedUntil: iso(60_000) }] });
    diagnostics.expectError(expect.stringContaining("Error updating credentials in localDb"));
    held.finish(fresh());
    await expect(pending).rejects.toMatchObject({ code: "STALE_CONNECTION_WRITE" });
    expect(await db.getProviderConnectionById(original.id)).toMatchObject({ refreshToken: original.refreshToken,
      testStatus: "unavailable", lastError: "preserve", rateLimitedUntil: iso(60_000) });
    expect(send).toHaveBeenCalledOnce();
  });

  it("releases the last HTTP waiter as its deadline expires but commits the accepted rotation before another reader", async () => {
    const original = await add("deadline");
    const caller = new AbortController();
    const held = holdGrant();
    const pending = service.checkAndRefreshToken("codex", original, { signal: caller.signal }).catch(error => error);
    const shared = await held.entered;
    const deadline = new DOMException("fixture deadline", "TimeoutError");
    caller.abort(deadline);
    expect(await pending).toBe(deadline);
    expect(shared.aborted).toBe(true);
    const next = service.checkAndRefreshToken("codex", original);
    held.finish(fresh());
    expect(await next).toMatchObject({ refreshToken: "rotated", accessToken: "acquired", idToken: "new-identity" });
    expect(await db.getProviderConnectionById(original.id)).toMatchObject({ refreshToken: "rotated", testStatus: "active", isActive: true });
    expect(send).toHaveBeenCalledOnce();
  });
});

it("drains a detached rotating grant before managed shutdown gets to the database", async () => {
  const original = await add("shutdown");
  const caller = new AbortController();
  const held = holdGrant();
  const pending = service.checkAndRefreshToken("codex", original, { signal: caller.signal }).catch(error => error);
  await held.entered;
  caller.abort(new Error("left before shutdown"));
  expect(await pending).toBe(caller.signal.reason);
  const saved = [];
  lifecycle.registerShutdownHook("fixture-read-before-db-close", 59, async () => {
    saved.push((await db.getProviderConnectionById(original.id)).refreshToken);
  });
  const stopped = lifecycle.runShutdownHooks({ deadlineMs: 1500 });
  await new Promise(resolve => setImmediate(resolve));
  expect(saved).toEqual([]);
  held.finish(fresh());
  await stopped;
  expect(saved).toEqual(["rotated"]);
  expect(send).toHaveBeenCalledOnce();
});
