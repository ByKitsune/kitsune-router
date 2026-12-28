import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getUsageForProvider } from "open-sse/services/usage.js";
import { getClaudeUsage } from "open-sse/services/usage/claude.js";
import {
  consumeCodexRateLimitResetCredit, getCodexRateLimitResetCredits, getCodexUsage,
} from "open-sse/services/usage/codex.js";
import { evaluateQuotaCaps } from "@/sse/services/quotaAwareSelection.js";
import { createQuotaPage, readQuota } from "@/app/(dashboard)/dashboard/usage/components/ProviderLimits/quotaPage.js";
import {
  canEnableQuotaPing, canUseCodexCredit, getBulkQuotaTargets, getQuotaOverview,
  getRemainingPercentage, parseQuotaData, sortVisibleConnections,
} from "@/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";

const upstream = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: upstream }));

const now = Date.parse("2026-12-01T00:00:00Z");
const future = "2026-12-01T01:00:00.000Z";
const workspace = { workspaceId: "work" };
const account = (id, provider = "codex") => ({ id, provider, authType: "oauth", isActive: true });
const codex = token => getUsageForProvider({ ...account(token), accessToken: token, providerSpecificData: workspace });
const response = (used, count) => Response.json({ workspace_id: "work", rate_limit: { primary_window: { used_percent: used } },
  rate_limit_reset_credits: { available_count: count } });
const read = async (connection, payload) => {
  vi.stubGlobal("fetch", async () => Response.json(payload));
  return readQuota(connection, false, new AbortController().signal);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] }).setSystemTime(now);
  upstream.mockReset();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("Codex subscription windows", () => {
  it("maps mixed-duration buckets before display, preserving zero, workspace, absolute reset and scoped rows", async () => {
    upstream.mockResolvedValueOnce(Response.json({
      workspace_id: "work", plan_type: "pro",
      rate_limit: {
        primary_window: { limitWindowSeconds: 604800, used_percent: 100, reset_at: now / 1000 + 3600, reset_after_seconds: 60 },
        secondary_window: { limit_window_seconds: 18000, used_percent: 0, reset_after_seconds: 120 },
      },
      rate_limits_by_limit_id: { "gpt-5.3-codex-spark": { primary_window: { limit_window_seconds: 604800, used_percent: 35 } } },
      code_review_rate_limit: { secondary_window: { limit_window_seconds: 18000, used_percent: 4 } },
    }));
    const usage = await codex("mixed");
    expect(usage.quotas.weekly).toMatchObject({ used: 100, remaining: 0, windowSeconds: 604800, resetAt: future });
    expect(usage.quotas.session).toMatchObject({ used: 0, windowSeconds: 18000, resetAt: "2026-12-01T00:02:00.000Z" });
    const rows = parseQuotaData("codex", usage);
    expect(rows.map(row => [row.name, row.windowSeconds, getRemainingPercentage(row)])).toEqual([
      ["Weekly", 604800, 0], ["5h", 18000, 100], ["Review (5h)", 18000, 96], ["Spark (Weekly)", 604800, 65],
    ]);
    expect(upstream.mock.calls[0][1]).toMatchObject({ method: "GET", cache: "no-store", headers: { "ChatGPT-Account-ID": "work" } });
  });

  it("never fabricates a session on a weekly-only plan, or restarts its relative countdown on a cached read", async () => {
    upstream.mockResolvedValueOnce(Response.json({ rateLimit: { primaryWindow: {
      limitWindowSeconds: 604800, usedPercent: 0, resetAfterSeconds: 45,
    } } })).mockResolvedValueOnce(response(10, 0));
    const first = await codex("weekly-only");
    expect(Object.keys(first.quotas)).toEqual(["weekly"]);
    expect(first.quotas.weekly.resetAt).toBe("2026-12-01T00:00:45.000Z");
    vi.setSystemTime(now + 30_000);
    const cached = await read(account("first"), await codex("weekly-only"));
    expect(cached.observedAt).toBe(now);
    expect(cached.quotas[0].resetAt).toBe(first.quotas.weekly.resetAt);
    expect(canEnableQuotaPing(account("first"), cached)).toBe(false);
    vi.setSystemTime(now + 45_000);
    expect((await codex("weekly-only")).quotas.session.used).toBe(10);
    expect(upstream).toHaveBeenCalledTimes(2);
  });

  it("uses a positional dashboard payload's actual duration without merging contradictory measurements", async () => {
    const conn = account("old-server");
    const session = { used: 0, total: 100, windowSeconds: 604800 };
    const known = await read(conn, { quotas: { session } });
    expect(known.quotas).toMatchObject([{ name: "Weekly", quotaType: "weekly" }]);
    expect(canEnableQuotaPing(conn, known)).toBe(false);
    const conflict = await read(conn, { quotas: {
      session, review_session: { used: 25, total: 100 }, weekly: { used: 100, total: 100 },
    } });
    expect(conflict.quotas.map(row => row.name)).toEqual(["Review (5h)"]);
    expect(getBulkQuotaTargets([{ ...conn, isActive: false }], { [conn.id]: conflict }).enable).toEqual([]);
  });

  it("keeps reserve and paid overage separate from ordinary capacity, hard caps and reset credits", async () => {
    const body = {
      rate_limit: { allowed: false, limit_reached: true, primary_window: { used_percent: 0, limit_window_seconds: 604800 } },
      additional_rate_limits: [{ limit_name: "gpt-reserve", rate_limit: {
        limit_reached: false, primary_window: { used_percent: 4, limit_window_seconds: 604800 },
      } }],
      credits: { has_credits: true, balance: "62500", overage_limit_reached: true },
      rate_limit_reset_credits: { available_count: 0 },
    };
    upstream.mockImplementation(async () => Response.json(body));
    const disabled = { ...account("reserve"), isActive: false };
    const usage = await codex("reserve");
    expect(usage.reserveLimitReached).toBe(false);
    const reading = await read(disabled, usage);
    expect(reading.quotas).toMatchObject([
      { name: "Weekly", remaining: 100 }, { name: "Luna Reserve (Weekly)", remaining: 96 },
      { name: "Credits", isCreditBalance: true, balance: 62500, unavailable: true },
    ]);
    expect(getRemainingPercentage(reading.quotas[2])).toBeNull();
    expect(reading.resetCreditCount).toBe(0);
    expect(getBulkQuotaTargets([disabled], { reserve: reading }, now).enable).toEqual([]);
    const strict = await getCodexUsage("reserve", null, { accountId: "work", strict: true });
    expect(strict.quotas).toEqual({ weekly: null });
    expect(strict).not.toHaveProperty("credits");
    expect(evaluateQuotaCaps("codex", { weekly: 85 }, strict, "gpt-6-sol", now)).toMatchObject({ blocked: true, unknown: true });
  });

  it("does not treat relative, contradictory, alternative or cross-workspace evidence as a recovered account", async () => {
    const window = { used_percent: 0, reset_at: now / 1000 + 300, limit_window_seconds: 18000 };
    const native = { allowed: true, limit_reached: false, primary_window: window };
    for (const data of [
      { rate_limit: { ...native, primary_window: { ...window, reset_at: null, reset_after_seconds: 300 } } },
      { rate_limit: { ...native, primary_window: { ...window, limitWindowSeconds: 604800 } } },
      { rate_limit: { ...native, primary_window: { ...window, workspace_id: "foreign" } } },
      { rate_limit: { ...native, primary_window: { ...window, allowed: false } } },
      { rate_limit: { ...native, primaryWindow: { usedPercent: 100 } } },
      { rate_limit: native, rateLimit: { allowed: false } },
      { rate_limit: native, allowed: false },
    ]) {
      upstream.mockResolvedValueOnce(Response.json(data));
      const result = await getCodexUsage("recovery", null, { recoveryAccountId: "work", force: true });
      expect(result.recoveryEvidence).toBeFalsy();
    }
    upstream.mockResolvedValueOnce(Response.json({ rate_limit: native }));
    expect((await getCodexUsage("recovery", null, { recoveryAccountId: "work" })).recoveryEvidence)
      .toEqual({ accountId: "work", families: ["normal"] });
  });
});

describe("Claude subscription windows", () => {
  it.each([true, false, undefined, "false"])("admits a protected Claude account only on explicit usage-credit evidence (%j)", async enabled => {
    const caps = { requireExtraUsageOff: true, weekly: 75 };
    const conn = { ...account("protected", "claude"), isActive: false, quotaCaps: caps };
    upstream.mockResolvedValueOnce(Response.json({ seven_day: { utilization: 25, resets_at: future },
      extra_usage: { is_enabled: enabled, monthly_limit: 0, used_credits: 0 } }));
    const usage = await getClaudeUsage("synthetic-protected", null, { strict: true });
    expect(evaluateQuotaCaps("claude", caps, usage, "claude-opus-5-5", now).blocked).toBe(enabled !== false);
    const reading = await read(conn, usage);
    expect(getBulkQuotaTargets([conn], { protected: reading }, now).enable).toEqual(enabled === false ? [conn.id] : []);
    expect(canEnableQuotaPing({ ...conn, isActive: true }, reading)).toBe(false);
    expect(evaluateQuotaCaps("claude", caps, { ...usage, organizationUsage: true }, "claude-opus-5-5", now).blocked).toBe(true);
  });

  it("keeps weekly_all separate from Fable when there is no active five-hour session", async () => {
    upstream.mockResolvedValueOnce(Response.json({ five_hour: null, limits: [
      { kind: "weekly_all", group: "weekly", percent: 62, resets_at: future },
      { kind: "weekly_scoped", group: "weekly", scope: { model: { display_name: "Fable" }, surface: null }, percent: 100 },
    ] }));
    const usage = await getClaudeUsage("weekly-all", null, { strict: true });
    expect(usage.quotas).not.toHaveProperty("session (5h)");
    expect(usage.quotas["weekly (7d)"]).toMatchObject({ used: 62, remaining: 38, resetAt: future });
    expect(evaluateQuotaCaps("claude", { weekly: 80 }, usage, "claude-opus-5-5", now).blocked).toBe(false);
    expect(evaluateQuotaCaps("claude", { weekly: 80 }, usage, "claude-fable-5-1", now).blocked).toBe(true);
    const conn = account("claude", "claude");
    const reading = await read(conn, usage);
    expect(canEnableQuotaPing(conn, reading)).toBe(false);
    expect(getBulkQuotaTargets([conn], { claude: reading }, now).disable).toEqual([]);
  });

  it("keeps precise inactive measurements but withholds conflicting weekly values from bulk activation", async () => {
    upstream.mockResolvedValueOnce(Response.json({ seven_day: { utilization: 0 }, limits: [
      { kind: "session", group: "session", percent: 3, percent_precise: 2.6, is_active: false },
      { kind: "weekly_all", group: "weekly", percent: 92 },
    ] }));
    const conn = { ...account("claude", "claude"), isActive: false };
    const raw = await getClaudeUsage("conflict");
    expect(raw.quotas["weekly (7d)"]).toBeNull();
    const reading = await read(conn, raw);
    expect(reading.quotas).toMatchObject([{ name: "session (5h)", used: 2.6, isActive: false }]);
    expect(getBulkQuotaTargets([conn], { claude: reading }, now).enable).toEqual([]);
  });

  it("cannot cache an organization fallback as the subscription or use it to activate a disabled credential", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    upstream.mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ organization_id: "org" }))
      .mockResolvedValueOnce(Response.json({ "weekly (7d)": { used: 0, total: 100 } }))
      .mockResolvedValueOnce(Response.json({ seven_day: { utilization: 100 } }));
    const conn = { ...account("claude", "claude"), isActive: false };
    const reading = await read(conn, await getClaudeUsage("org-fallback"));
    expect(getBulkQuotaTargets([conn], { claude: reading }, now).enable).toEqual([]);
    expect((await getClaudeUsage("org-fallback")).quotas["weekly (7d)"].remaining).toBe(0);
  });
});

describe("Codex reset inventory and receipt ownership", () => {
  it("derives only usable entries, keeps explicit zero, and refuses contradictory counts", async () => {
    const credit = { id: "usable", status: "available", expiresAt: future };
    const credits = [credit, { ...credit, id: "expired", expiresAt: now }, { ...credit, id: "held", is_active: false },
      { ...credit, id: "used", redeemed: true }, { ...credit, id: "ambiguous", expires_at: now + 1000 },
      { ...credit, id: "not-granted", granted_at: "bad" }, { ...credit, id: "future", granted_at: now + 3000 }];
    upstream.mockResolvedValueOnce(Response.json({ credits }))
      .mockResolvedValueOnce(Response.json({ credits, available_count: 0 }))
      .mockResolvedValueOnce(Response.json({ credits, available_count: 1, availableCount: 0 }));
    const listing = await getCodexRateLimitResetCredits("inventory");
    expect(listing.availableCount).toBe(1);
    expect(listing.credits.filter(item => item.status === "available").map(item => item.id)).toEqual(["usable"]);
    expect(listing.credits[1].status).toBe("expired");
    expect((await getCodexRateLimitResetCredits("inventory")).availableCount).toBe(0);
    await expect(getCodexRateLimitResetCredits("inventory")).rejects.toThrow(/count/);
    expect(upstream.mock.calls.every(([, init]) => init.method === "GET")).toBe(true);
  });

  it.each(["confirmed", "uncertain"])("retires the pre-action cache after a %s POST, never replays it", async mode => {
    const token = `receipt-${mode}`;
    upstream.mockResolvedValueOnce(response(100, 1))
      .mockResolvedValueOnce(Response.json({ code: "reset", windows_reset: 1, success: mode === "confirmed" }))
      .mockResolvedValueOnce(response(0, 0));
    expect((await codex(token)).resetCredits.availableCount).toBe(1);
    const receipt = consumeCodexRateLimitResetCredit(token, "once", null, "chosen", workspace);
    if (mode === "confirmed") await expect(receipt).resolves.toMatchObject({ ok: true });
    else await expect(receipt).rejects.toThrow(/Unconfirmed/);
    expect((await codex(token)).resetCredits.availableCount).toBe(0);
    expect(upstream.mock.calls.map(([, init]) => init.method)).toEqual(["GET", "POST", "GET"]);
  });

  it("will not classify contradictory success on a 401 as permission to replay a redemption", async () => {
    upstream.mockResolvedValueOnce(Response.json({ success: true }, { status: 401 }));
    await expect(consumeCodexRateLimitResetCredit("contradiction", "once", null, "chosen", workspace))
      .rejects.toThrow("Unconfirmed Codex reset credit redemption.");
    expect(upstream).toHaveBeenCalledOnce();
  });

  it("rejects a late pre-redemption usage response without affecting another workspace", async () => {
    const started = Promise.withResolvers();
    const old = Promise.withResolvers();
    upstream.mockImplementationOnce((_url, init) => { started.resolve(init.signal); return old.promise; })
      .mockResolvedValueOnce(Response.json({ workspace_id: "other", rate_limit: { primary_window: { used_percent: 42 } } }))
      .mockResolvedValueOnce(Response.json({ code: "reset", windows_reset: 1 }))
      .mockResolvedValueOnce(response(0, 0));
    const inflight = codex("late-dashboard");
    const transport = await started.promise;
    const other = () => getCodexUsage("late-dashboard", null, { dashboard: true, accountId: "other" });
    expect((await other()).quotas.session.used).toBe(42);
    await consumeCodexRateLimitResetCredit("late-dashboard", "once", null, "chosen", workspace);
    old.resolve(response(100, 1));
    await expect(inflight).rejects.toBe(transport.reason);
    expect((await other()).quotas.session.used).toBe(42);
    expect((await codex("late-dashboard")).quotas.session.used).toBe(0);
  });
});

describe("Tracker observation ownership and controls", () => {
  it("sorts by the tightest live shared window, excludes stale and ancillary-only accounts, and summarizes real exhaustion once", () => {
    const accounts = ["A", "B", "C", "D", "E"].map(id => account(id));
    const futureWindow = { total: 100, used: 0, resetAt: future };
    const entry = (quotas, age = 0) => ({ observedAt: now - age, quotas: parseQuotaData("codex", { quotas }) });
    const data = {
      A: entry({ session: futureWindow, weekly: { ...futureWindow, used: 100 } }),
      B: entry({ spark_session: { ...futureWindow, used: 99, resetAt: "2026-12-01T00:00:01Z" } }),
      C: entry({ weekly: { ...futureWindow, used: 100 } }, 300_000),
      D: entry({ session: { ...futureWindow, used: 75 }, weekly: { ...futureWindow, used: 80 } }),
      E: entry({ weekly: { ...futureWindow, used: 50 } }, -10_000),
    };
    const ordered = mode => sortVisibleConnections(accounts, data, false, "codex", mode, now).map(row => row.id);
    expect(ordered("remaining-asc")).toEqual(["A", "D", "B", "C", "E"]);
    expect(ordered("remaining-desc")).toEqual(["D", "A", "B", "C", "E"]);
    expect(getQuotaOverview(accounts, data, now)[0]).toMatchObject({ active: 5, measured: 2, empty: 1, nextResetAt: future });
    expect(getQuotaOverview(accounts, data, now, { codex: { hidden: ["Weekly"] } })[0].empty).toBeUndefined();
  });

  it("requires every configured cap to have verifiable headroom before bulk activation and rechecks a stale credit", async () => {
    const capped = { ...account("capped"), quotaCaps: { weekly: 80 } };
    const quota = { weekly: { total: 100, used: 80 }, session: { total: 100, used: 0 } };
    const reading = await read(capped, { quotas: quota, resetCredits: { availableCount: 1 } });
    expect(canEnableQuotaPing(capped, reading)).toBe(false);
    const off = { ...capped, isActive: false };
    expect(getBulkQuotaTargets([off], { capped: reading }, now).enable).toEqual([]);
    const partial = await read(off, { quotas: { session: quota.session } });
    expect(getBulkQuotaTargets([off], { capped: partial }, now).enable).toEqual([]);
    const under = await read(off, { quotas: { weekly: { total: 100, used: 79.9 } } });
    expect(getBulkQuotaTargets([off], { capped: under }, now).enable).toEqual(["capped"]);
    expect(canUseCodexCredit(capped, reading, now)).toBe(true);
    expect(canUseCodexCredit(capped, reading, now + 300_000)).toBe(false);
    expect(canUseCodexCredit({ ...capped, pausedUntil: future }, reading, now)).toBe(false);
    expect(canUseCodexCredit({ ...capped, testStatus: "restricted" }, reading, now)).toBe(false);
  });

  it.each(["inventory", "usage"])("cannot offer a missing or expired credit when %s returns first after a stale selection", async first => {
    const row = account("reset");
    const initial = Promise.withResolvers();
    const pending = Promise.withResolvers();
    const refreshed = Promise.withResolvers();
    let snapshot;
    vi.stubGlobal("fetch", async path => path.includes("/providers/") ? Response.json({ connections: [row] })
      : path.endsWith("?force=1") ? pending.promise
        : Response.json({ quotas: { session: { used: 100, total: 100 } }, resetCredits: { availableCount: 2 } }));
    const owner = createQuotaPage({ provider: "all", accountStatus: "all", page: 1, pageSize: 20, acceptPage: rows => rows,
      publish(state) {
        snapshot = state.quotaData.reset;
        if (!state.refreshing) (snapshot.quotas[0].used === 100 ? initial : refreshed).resolve();
      },
    });
    const at = new Date(now + 1000).toISOString();
    try {
      await owner.refresh("initial");
      await initial.promise;
      owner.load(row, { supersede: true });
      if (first === "inventory") owner.observeCreditList(row, 1, at);
      pending.resolve(Response.json({ quotas: { session: { used: 50, total: 100 } }, resetCredits: { availableCount: 2 } }));
      await refreshed.promise;
      if (first === "usage") owner.observeCreditList(row, 1, at);
      expect(snapshot.resetCreditCount).toBe(1);
      expect(canUseCodexCredit(row, snapshot, now)).toBe(true);
      expect(canUseCodexCredit(row, snapshot, now + 1000)).toBe(false);
      owner.observeCreditList(row, 0, null);
      expect(canUseCodexCredit(row, snapshot, now)).toBe(false);
    } finally {
      owner.close();
    }
  });

  it("blocks spending and ping immediately on an authenticated hold without elevating an ambiguous refusal", async () => {
    const conn = account("rejected");
    const signal = new AbortController().signal;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(Response.json({ code: "upstream_account_restricted" }, { status: 403 }))
      .mockResolvedValueOnce(Response.json({ error: "unknown refusal" }, { status: 403 })));
    const held = await readQuota(conn, true, signal);
    expect(getQuotaOverview([conn], { rejected: held }, now)[0]).toMatchObject({ restricted: 1, active: 0 });
    expect(canEnableQuotaPing(conn, held)).toBe(false);
    expect(canUseCodexCredit(conn, held)).toBe(false);
    expect((await readQuota(conn, true, signal)).hold).toBeUndefined();
  });

  it("preserves completed readings across an enable switch, refetches overdue Claude after standby, and fences a delayed opt-in", async () => {
    const original = account("claude", "claude");
    let row = original;
    let usage = 42;
    let snapshot;
    let settled;
    vi.stubGlobal("fetch", async path => path.includes("/providers/") ? Response.json({ connections: [row] })
      : Response.json({ quotas: { "session (5h)": { used: usage, total: 100 } } }));
    const owner = createQuotaPage({ provider: "all", accountStatus: "all", page: 1, pageSize: 20,
      acceptPage: rows => rows, publish(state) { snapshot = state; if (!state.refreshing) settled.resolve(); } });
    async function refresh(mode) {
      settled = Promise.withResolvers();
      await owner.refresh(mode);
      await settled.promise;
      return snapshot.quotaData.claude;
    }
    try {
      const initial = await refresh("initial");
      expect(owner.canEnablePing(original)).toBe(true);
      usage = 100;
      row = { ...original, isActive: false, updatedAt: future };
      expect((await refresh("reconcile")).observedAt).toBe(initial.observedAt);
      expect(owner.canEnablePing(original)).toBe(false);
      row = { ...original, updatedAt: "2026-12-01T00:02:00Z" };
      expect((await refresh("reconcile")).quotas[0].used).toBe(42);
      vi.setSystemTime(now + 11 * 60_000);
      expect((await refresh("poll")).quotas[0].used).toBe(100);
      row = { ...row, pausedUntil: future };
      await refresh("reconcile");
      expect(owner.canEnablePing(row)).toBe(false);
    } finally {
      owner.close();
    }
  });
});
