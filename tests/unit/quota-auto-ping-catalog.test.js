import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CodexExecutor } from "open-sse/executors/codex.js";
import { CODEX_MODELS_URL } from "open-sse/config/codexModels.js";
import { clearCodexModelsCache } from "open-sse/services/codexModels.js";
import { createBunSqliteAdapter } from "@/lib/db/adapters/bunSqliteAdapter.js";
import { TABLES, buildCreateTableSql } from "@/lib/db/schema.js";
import { acquireCodexResetLease } from "@/lib/db/helpers/codexResetLease.js";
import { advanceDbImportGeneration } from "@/lib/db/helpers/importGeneration.js";
import { runQuotaAutoPingTick } from "@/shared/services/quotaAutoPing.js";

const io = vi.hoisted(() => ({ fetch: vi.fn(), disabled: vi.fn(), db: null }));
vi.mock("@/lib/db/driver.js", () => ({ getAdapterSync: () => io.db }));
vi.mock("open-sse/index.js", () => ({}));
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: io.fetch }));
vi.mock("open-sse/executors/index.js", () => ({ getExecutor: vi.fn() }));
vi.mock("@/lib/localDb", () => ({ getSettings: vi.fn(), getProviderConnectionById: vi.fn(), updateProviderConnection: vi.fn() }));
vi.mock("@/lib/db/index.js", () => ({ getDisabledByProvider: io.disabled }));
vi.mock("@/lib/network/connectionProxy", () => ({ resolveConnectionProxyConfig: vi.fn() }));
vi.mock("@/app/api/usage/[connectionId]/route.js", () => ({ refreshAndUpdateCredentials: vi.fn() }));

const now = Date.parse("2026-12-26T07:00:00Z");
const minute = 60_000;
const hour = 60 * minute;
const iso = delta => new Date(now + delta).toISOString();
const window = (used = 0, reset = 5 * hour + minute, length = 18000) => ({
  used_percent: used, reset_at: (now + reset) / 1000, limit_window_seconds: length,
});
const live = (slug = "gpt-6-sol", row) => ({ slug, supported_in_api: true, visibility: "list", ...row });
const completed = () => new Response('data: {"type":"response.completed","response":{"status":"completed","id":"resp_one"}}\n\ndata: [DONE]\n\n', {
  headers: { "content-type": "text/event-stream" },
});
const posted = () => io.fetch.mock.calls.filter(([, init]) => init.method === "POST");
const policies = () => io.fetch.mock.calls.map(([, , policy]) => policy);
const policy = { proxyPoolId: "pool", connectionProxyEnabled: true, connectionProxyUrl: "http://fixture.invalid", strictProxy: true };
let row, state, deps, usage, catalog, post, enabled, executor;

beforeEach(async () => {
  vi.resetAllMocks();
  io.db = await createBunSqliteAdapter(":memory:");
  io.db.exec(buildCreateTableSql("_meta", TABLES._meta));
  clearCodexModelsCache();
  vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(now);
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Direct fetch is not allowed"); }));
  io.disabled.mockResolvedValue([]);
  enabled = true;
  executor = new CodexExecutor();
  row = {
    id: "test", provider: "codex", authType: "oauth", accessToken: "synthetic", isActive: true,
    providerSpecificData: { workspaceId: "workspace", proxyPoolId: "pool" }, _writeFence: { importRevision: 1 },
  };
  state = { running: false, resetCache: { "codex:test": iso(5 * hour) }, failureCache: {} };
  usage = { account_id: "workspace", rate_limit: { primary_window: window(), secondary_window: window(10, 72 * hour, 604800) } };
  catalog = () => Response.json({ models: [live()] });
  post = completed;
  io.fetch.mockImplementation(async (url, init) => {
    if (url === CODEX_MODELS_URL) return catalog();
    if (init.method === "GET") return Response.json(usage);
    return post();
  });
  deps = {
    getSettings: async () => ({ [row.provider + "AutoPing"]: { connections: { test: enabled } } }),
    getProviderConnectionById: async () => structuredClone(row),
    updateProviderConnection: vi.fn(async (_id, patch) => Object.assign(row, patch)),
    resolveConnectionProxyConfig: vi.fn(async () => policy),
    refreshAndUpdateCredentials: vi.fn(async connection => ({ connection, refreshed: false })),
    proxyAwareFetch: io.fetch, getExecutor: () => executor,
  };
});

afterEach(() => {
  io.db.close();
  clearCodexModelsCache();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const tick = () => runQuotaAutoPingTick(deps, state);

describe("consented Codex quota activation", () => {
  it("uses the preferred eligible native model and one bound, capped POST on the account's proxy", async () => {
    row.providerSpecificData.enabledModels = ["gpt-6-luna", "gpt-6.1-sol", "cx/gpt-6-sol", "gpt-5.6-luna"];
    row["modelLock_gpt-6.1-sol-fast"] = iso(hour);
    io.disabled.mockResolvedValue(["gpt-5.6-luna-fast"]);
    catalog = () => Response.json({ models: [
      live("gpt-6-astra", { priority: 0 }), live("gpt-6.1-sol", { priority: 1 }), live("gpt-5.6-luna", { priority: 2 }),
      live("gpt-6-luna", { priority: 15 }), live("gpt-6-sol", { priority: 3, supported_reasoning_levels: [{ effort: "low" }] }),
    ] });
    await tick();
    expect(io.fetch.mock.calls.map(([url, init]) => [new URL(url).pathname, init.method])).toEqual([
      ["/backend-api/wham/usage", "GET"], ["/backend-api/codex/models", "GET"],
      ["/backend-api/wham/usage", "GET"], ["/backend-api/codex/responses", "POST"],
    ]);
    for (const [, init] of io.fetch.mock.calls) {
      const headers = new Headers(init.headers);
      expect(headers.get("chatgpt-account-id")).toBe("workspace");
      expect(headers.get("authorization")).toBe("Bearer synthetic");
    }
    expect(policies()).toEqual([policy, policy, policy, policy]);
    expect(JSON.parse(posted()[0][1].body)).toMatchObject({ model: "gpt-6-sol", max_output_tokens: 16, reasoning: { effort: "low" }, store: false });
    expect(row.quotaPingAttempt).toMatchObject({ model: "gpt-6-sol", status: "completed" });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["empty", []], ["hidden", [live("gpt-6-luna", { visibility: "hide" })]],
    ["ChatGPT only", [live("gpt-6-sol", { supported_in_api: false })]],
    ["unspecified support", [{ slug: "gpt-6-sol" }]], ["disabled", [live("gpt-6-sol", { enabled: false })]],
    ["undocumented route", [live("arbitrary-model")]], ["conflicting slug", [live("gpt-6-luna", { id: "gpt-6-sol" })]],
    ["known route rejection", [live("gpt-5.4-mini")]],
    ["media", [live("gpt-image-2"), live("gpt-6-sol", { kind: "image" })]],
    ["other quota or paid tier", [live("gpt-reserve"), live("gpt-5.3-codex-spark"), live("gpt-6-sol-review"), live("gpt-6-luna-fast")]],
    ["too small", [live("gpt-6-sol", { max_output_tokens: 12 })]],
    ["requires high reasoning", [live("gpt-6-sol", { supported_reasoning_levels: [{ effort: "high" }] })]],
  ])("does not claim a window for catalog: %s", async (_reason, models) => {
    catalog = () => Response.json({ models });
    await tick();
    expect(io.fetch.mock.calls.some(([url]) => url === CODEX_MODELS_URL)).toBe(true);
    expect(posted()).toEqual([]);
    expect(row.quotaPingAttempt).toBeUndefined();
  });

  it("does not substitute a live model for the account's omitted selection", async () => {
    row.providerSpecificData.enabledModels = ["cx/gpt-6-luna"];
    await tick();
    expect(io.fetch.mock.calls.some(([url]) => url === CODEX_MODELS_URL)).toBe(true);
    expect(posted()).toEqual([]);
    expect(row.quotaPingAttempt).toBeUndefined();
  });

  it("recognizes a new empty five-hour window after an observed deadline", async () => {
    state.resetCache = {};
    usage.rate_limit.primary_window = window(90, minute);
    await tick();
    expect(posted()).toEqual([]);
    vi.setSystemTime(now + minute);
    usage.rate_limit.primary_window = window(0, 5 * hour + minute);
    await tick();
    expect(posted()).toHaveLength(1);
    expect(row.quotaPingAttempt).toMatchObject({ status: "completed", resetAt: iso(5 * hour + minute) });
  });

  it("does not use a previous catalog success when the new observation fails", async () => {
    const original = structuredClone(row);
    await tick();
    expect(posted()).toHaveLength(1);
    row = original;
    state.resetCache["codex:test"] = iso(5 * hour);
    catalog = () => new Response(null, { status: 503 });
    await tick();
    expect(io.fetch.mock.calls.filter(([url]) => url === CODEX_MODELS_URL)).toHaveLength(2);
    expect(posted()).toHaveLength(1);
    expect(row.quotaPingAttempt).toBeUndefined();
  });

  it.each([
    ["wildcard", () => io.disabled.mockResolvedValue(["*"])],
    ["malformed selection", () => { row.providerSpecificData.enabledModels = "gpt-6-sol"; }],
    ["unavailable selection", () => { row.providerSpecificData.enabledModels = ["gpt-6-luna-fast", "gpt-image-2"]; }],
    ["manual hold", () => { row.manuallyDisabled = true; }],
    ["all locked", () => { row.modelLock___all = iso(hour); }],
    ["selected model locked", () => { row.providerSpecificData.enabledModels = ["cx/gpt-6-sol"]; row["modelLock_gpt-6-sol"] = iso(hour); }],
    ["missing pool", () => deps.resolveConnectionProxyConfig.mockResolvedValue({})],
    ["legacy proxy substituted for pool", () => deps.resolveConnectionProxyConfig.mockResolvedValue({ ...policy, source: "legacy" })],
  ])("does not refresh or probe when %s", async (_reason, change) => {
    change();
    await tick();
    expect(deps.refreshAndUpdateCredentials).not.toHaveBeenCalled();
    expect(io.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["stale cached reset", () => { state.resetCache["codex:test"] = iso(-2 * hour); }],
    ["correction within current session", () => { state.resetCache["codex:test"] = iso(hour); usage.rate_limit.primary_window = window(0, hour + minute); }],
    ["active usage", () => { usage.rate_limit.primary_window.used_percent = 1; }],
    ["weekly-only plan", () => { usage.rate_limit = { primary_window: window(0, 5 * hour + minute, 604800) }; }],
    ["relative deadline", () => { usage.rate_limit.primary_window = { used_percent: 0, reset_after_seconds: 18000 }; }],
    ["stale weekly window", () => { usage.rate_limit.secondary_window = window(25, -minute, 604800); }],
    ["weekly headroom unknown", () => { delete usage.rate_limit.secondary_window.reset_at; }],
    ["different workspace", () => { usage.account_id = "other"; }],
  ])("rejects %s before requesting a catalog", async (_reason, change) => {
    change();
    await tick();
    expect(io.fetch.mock.calls.map(([url]) => new URL(url).pathname)).toEqual(["/backend-api/wham/usage"]);
    expect(row.quotaPingAttempt).toBeUndefined();
  });

  it.each([
    ["pause", () => { row.pausedUntil = iso(hour); }],
    ["opt-out", () => { enabled = false; }],
    ["restriction", () => { row.testStatus = "restricted"; }],
    ["account activity", () => { row.lastUsedAt = iso(0); }],
    ["quota cap", () => { row.quotaCaps = { weekly: 70 }; }],
    ["credential replacement", () => { row.credentialEpoch = "other"; }],
    ["sibling import", () => { row._writeFence.importRevision++; }],
    ["same-process import", () => advanceDbImportGeneration()],
    ["pool edit", () => deps.resolveConnectionProxyConfig.mockResolvedValue({ ...policy, connectionProxyUrl: "http://other.invalid" })],
    ["model disable", () => io.disabled.mockResolvedValue(["gpt-6-sol"])],
    ["matching lock", () => { row["modelLock_gpt-6-sol-fast"] = iso(hour); }],
    ["weekly expiry", () => vi.setSystemTime(now + 2000)],
    ["observation timeout", () => vi.setSystemTime(now + minute)],
  ])("does not dispatch when catalog delivery races %s", async (reason, change) => {
    if (reason === "weekly expiry") usage.rate_limit.secondary_window = window(20, 1000, 604800);
    const start = Promise.withResolvers();
    const reply = Promise.withResolvers();
    catalog = () => { start.resolve(); return reply.promise; };
    const pending = tick();
    await start.promise;
    change();
    reply.resolve(Response.json({ models: [live()] }));
    await pending;
    expect(posted()).toEqual([]);
    expect(row.quotaPingAttempt).toBeUndefined();
  });

  it("never overlaps a credit redemption via another connection for the same workspace", async () => {
    const lease = acquireCodexResetLease(io.db, { id: "other" }, "workspace", now + minute);
    try {
      await tick();
      expect(posted()).toEqual([]);
      expect(row.quotaPingAttempt).toBeUndefined();
      expect(lease.isCurrent()).toBe(true);
    } finally {
      lease.release();
    }
  });

  it.each([
    ["another user started work", () => { usage.rate_limit.primary_window.used_percent = 1; }],
    ["reset moved", () => { usage.rate_limit.primary_window = window(0, 5 * hour); }],
    ["weekly exhausted", () => { usage.rate_limit.secondary_window.used_percent = 100; }],
    ["no observation", () => { usage = {}; }],
  ])("checks quota again before claiming after catalog delivery: %s", async (_reason, change) => {
    catalog = () => { change(); return Response.json({ models: [live()] }); };
    await tick();
    expect(posted()).toEqual([]);
    expect(row.quotaPingAttempt).toBeUndefined();
    const next = acquireCodexResetLease(io.db, { id: "other" }, "workspace", now + minute);
    expect(next).not.toBeNull();
    next.release();
  });

  it("releases the reservation if an exclusion lands during executor preparation", async () => {
    const prepare = Promise.withResolvers();
    const ready = Promise.withResolvers();
    executor.prefetchImages = async () => { prepare.resolve(); await ready.promise; };
    const pending = tick();
    await Promise.race([prepare.promise, pending]);
    expect(row.quotaPingAttempt.status).toBe("unconfirmed");
    io.disabled.mockResolvedValue(["gpt-6-sol"]);
    ready.resolve();
    await pending;
    expect(posted()).toEqual([]);
    expect(row.quotaPingAttempt).toBeNull();
  });

  it("does not count a completion belonging to a different response", async () => {
    post = () => new Response('data: {"type":"response.created","response":{"id":"first"}}\n\ndata: {"type":"response.completed","response":{"status":"completed","id":"other"}}\n\n');
    await tick();
    expect(posted()).toHaveLength(1);
    expect(row.quotaPingAttempt.status).toBe("unconfirmed");
    expect(row.lastPingAt).toBeUndefined();
  });
});

describe("Claude reset evidence and retry ownership", () => {
  beforeEach(() => {
    row.provider = "claude";
    state.resetCache = { "claude:test": iso(-minute) };
    usage = {
      five_hour: { utilization: 0, resets_at: null, is_active: false },
      seven_day: { utilization: 10, resets_at: iso(72 * hour) },
    };
    post = () => Response.json({ type: "message", stop_reason: "end_turn", content: [{ type: "text", text: "OK" }] });
  });

  it("accepts explicit inactivity with a withdrawn reset only after seeing it become due", async () => {
    state.resetCache = {};
    await tick();
    expect(posted()).toEqual([]);
    state = { resetCache: {}, failureCache: {} };
    usage.five_hour = { utilization: 30, is_active: true, resets_at: iso(minute) };
    await tick();
    expect(posted()).toEqual([]);
    vi.setSystemTime(now + minute + 1000);
    usage.five_hour = { utilization: 0, is_active: false, resets_at: null };
    await tick();
    expect(posted()).toHaveLength(1);
    expect(row.quotaPingAttempt).toMatchObject({ resetAt: iso(minute), status: "inactive" });
    expect(row.lastPingAt).toBeUndefined();
  });

  it.each([
    ["weekly exhaustion", () => { usage.seven_day.utilization = 100; }],
    ["unknown weekly capacity", () => { delete usage.seven_day; }],
    ["paid extra usage enabled", () => { usage.extra_usage = { is_enabled: true }; }],
    ["stale upstream reset", () => { usage.five_hour.resets_at = iso(-hour); }],
    ["corrected future reset", () => { usage.five_hour.resets_at = iso(minute); }],
    ["unverified inactivity", () => { delete usage.five_hour.is_active; }],
    ["newly active session", () => { usage.five_hour = { utilization: 1, resets_at: iso(5 * hour) }; }],
  ])("does not use an old due reset to override %s", async (_reason, change) => {
    change();
    await tick();
    expect(posted()).toEqual([]);
    expect(row.quotaPingAttempt).toBeUndefined();
  });

  it.each([
    ["metering", () => Response.json({ error: { type: "rate_limit_error" }, usage: { input_tokens: 12 } }, { status: 429 })],
    ["header veto", () => new Response(null, { status: 429, headers: { "x-should-retry": "false" } })],
    ["body veto", () => Response.json({ error: { type: "rate_limit_error", retryable: false } }, { status: 429 })],
    ["truncation", () => new Response('{"error":', { status: 429 })],
    ["post-header transport failure", () => new Response(new ReadableStream({ start(c) { c.error(Object.assign(new Error("lost"), { code: "ECONNREFUSED" })); } }))],
  ])("never replays a possible charge after %s, even if the reset drifts", async (_reason, reply) => {
    post = reply;
    await tick();
    expect(row.quotaPingAttempt.status).toBe("unconfirmed");
    vi.setSystemTime(now + hour);
    usage.five_hour.resets_at = iso(hour);
    state = { resetCache: {}, failureCache: {} };
    await tick();
    expect(posted()).toHaveLength(1);
  });

  it.each(["import", "replacement"])("does not reuse a rejected deadline after an %s", async change => {
    usage.five_hour.resets_at = iso(5 * hour);
    post = () => new Response(null, { status: 429 });
    await tick();
    expect(row.quotaPingAttempt.status).toBe("rejected");
    state = { resetCache: {}, failureCache: {} };
    vi.setSystemTime(now + 16 * minute);
    if (change === "import") row._writeFence.importRevision++;
    else row.credentialEpoch = "replacement";
    await tick();
    expect(posted()).toHaveLength(1);
  });

  it("preserves a definite rejection and its Retry-After across a scheduler restart", async () => {
    usage.five_hour.resets_at = iso(5 * hour);
    post = () => new Response(null, { status: 429, headers: { "Retry-After": "1200" } });
    await tick();
    expect(row.quotaPingAttempt).toMatchObject({ status: "rejected", retryAt: now + 20 * minute });
    state = { resetCache: {}, failureCache: {} };
    vi.setSystemTime(now + 16 * minute);
    await tick();
    expect(posted()).toHaveLength(1);
    vi.setSystemTime(now + 20 * minute);
    await tick();
    expect(posted()).toHaveLength(2);
  });
});
