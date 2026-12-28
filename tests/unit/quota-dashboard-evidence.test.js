import { describe, expect, it } from "vitest";
import {
  getBulkQuotaTargets, getRemainingPercentage, parseQuotaData, sortVisibleConnections,
  filterQuotasByVisibility, getHiddenQuotaRows, setQuotaRowHidden,
  getQuotaOverview, moveQuotaProvider,
} from "@/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";

const now = Date.parse("2026-12-01T00:00:00Z");
const future = "2026-12-01T01:00:00Z";
const past = "2026-11-30T23:00:00Z";
const connection = (id, isActive = true) => ({ id, name: id, provider: "codex", isActive });
const entry = quotas => ({ quotas, observedAt: now - 1 });
const window = (remaining, extra = {}) => ({ remaining, quotaType: "session", ...extra });

describe("quota account evidence", () => {
  it("keeps missing values below all measured accounts in either direction and resolves missing ties by label", () => {
    const accounts = ["Zed", "Zero", "Full", "Alpha", "Unknown", "Low"].map(id => connection(id));
    const quotaData = {
      Zero: entry([window(0)]), Full: entry([window(100)]), Low: entry([window(0.01)]),
      Alpha: entry([window(null)]), Zed: entry([window(NaN)]), Unknown: entry([window(40, { resetAt: past })]),
    };
    const ordered = mode => sortVisibleConnections(accounts, quotaData, false, "codex", mode, now).map(conn => conn.id);
    expect(ordered("remaining-asc")).toEqual(["Zero", "Low", "Full", "Alpha", "Unknown", "Zed"]);
    expect(ordered("remaining-desc")).toEqual(["Full", "Low", "Zero", "Alpha", "Unknown", "Zed"]);
  });

  it("sorts real future reset times first and preserves undated account order", () => {
    const accounts = ["Unknown", "Later", "No allowance", "Soon", "Expired"].map(id => connection(id));
    const quotaData = {
      Later: entry([window(20, { resetAt: "2026-12-02T00:00:00Z" })]),
      Soon: entry([window(0, { resetAt: future })]),
      "No allowance": entry([{ isCreditBalance: true, balance: 10, resetAt: future }]),
      Expired: entry([window(0, { resetAt: past })]),
    };
    expect(sortVisibleConnections(accounts, quotaData, true, "all", "default", now).map(conn => conn.id))
      .toEqual(["Soon", "Later", "Unknown", "No allowance", "Expired"]);
  });

  it("cannot bulk-toggle a missing, unmeasured, stale, scoped, paused or still refreshing account", () => {
    const candidates = {
      empty: entry([window(0)]), low: entry([window(5)]), eligible: entry([window(5.01)]),
      paused: entry([window(0)]), noData: entry([]), error: { ...entry([window(0)]), error: "expired" },
      credit: entry([{ balance: 10, isCreditBalance: true }]), unknown: entry([window(null)]),
      expired: entry([window(0, { resetAt: past })]), invalidDate: entry([window(90, { resetAt: "bad" })]),
      scoped: entry([window(0, { quotaType: "review_session" })]), loading: { ...entry([window(90)]), loading: true },
      unlimited: entry([window(100, { unlimited: true })]), zeroCap: entry([{ used: 0, total: 0 }]),
      old: { ...entry([window(10)]), observedAt: now - 400000 },
    };
    const accounts = Object.keys(candidates).map(id => ({
      ...connection(id, ["empty", "low", "scoped", "expired", "error", "paused"].includes(id)),
      pausedUntil: id === "paused" ? future : null,
    }));
    expect(getBulkQuotaTargets(accounts, candidates, now)).toEqual({ enable: ["eligible"], disable: ["empty", "low"] });
  });

  it("does not count a stale positive quota as permission to activate, ping or spend", () => {
    const accounts = [
      { ...connection("hold", false), testStatus: "restricted" },
      { ...connection("reauth", false), testStatus: "needs_reauth" },
      { ...connection("legacy"), providerAccessFailure: "credential_revoked" },
      { ...connection("allowed", false), testStatus: "active" },
    ];
    const data = Object.fromEntries(accounts.map(row => [row.id, entry([window(80)])]));
    expect(getBulkQuotaTargets(accounts, data, now)).toEqual({ enable: ["allowed"], disable: [] });
    expect(getQuotaOverview(accounts, data, now)).toMatchObject([{
      active: 0, off: 1, measured: 0, restricted: 1, needs_reauth: 2,
    }]);
  });

  it("moves provider groups independently of routing priority and preserves off-page preferences", () => {
    const accounts = [
      { provider: "kiro", id: "a", priority: 1 }, { provider: "codex", id: "b", priority: 1 },
      { provider: "kiro", id: "c", priority: 2 },
    ];
    const order = moveQuotaProvider(["kiro", "zed", "codex"], ["kiro", "codex"], 1, -1);
    expect(order).toEqual(["codex", "zed", "kiro"]);
    expect(sortVisibleConnections(accounts, {}, false, "all", "default", now, order).map(conn => conn.id)).toEqual(["b", "a", "c"]);
    expect(accounts.map(conn => conn.id)).toEqual(["a", "b", "c"]);
  });

  it("sums only complete matching Kiro counters across active, unpaused visible accounts", () => {
    const accounts = [
      { provider: "kiro", id: "a", email: "a@example.invalid" }, { provider: "kiro", id: "b" },
      { provider: "kiro", id: "paused", pausedUntil: future }, { provider: "kiro", id: "off", isActive: false },
    ];
    const data = {
      a: entry([{ name: "credits", used: 5, total: 10 }, { name: "trial", used: 0, total: 20, recurring: false }]),
      b: entry([{ name: "credits", used: 10, total: 50 }, { name: "other", used: 10, total: 40 }]),
    };
    expect(getQuotaOverview(accounts, data, now)).toEqual([{
      provider: "kiro", active: 2, measured: 2, paused: 1, off: 1,
      totals: [{ name: "credits", count: 2, remaining: 45, total: 60 }],
    }]);
    expect(getQuotaOverview(accounts, { a: data.a }, now)[0].totals).toEqual([]);
    const visibility = { kiro: { connections: { b: { hidden: ["credits"] } } } };
    expect(getQuotaOverview(accounts, data, now, visibility)[0].totals).toEqual([]);
    accounts[1].email = accounts[0].email;
    expect(getQuotaOverview(accounts, data, now)[0].totals).toEqual([]);
  });

  it("distinguishes a true zero from missing/invalid usage, a zero cap, unlimited and a balance", () => {
    const rows = parseQuotaData("github", { quotas: {
      empty: { total: 100, used: 100 }, untouched: { total: 100, used: 0 }, unknown: { total: 100 },
      zeroCap: { total: 0, used: 0, unlimited: false }, unlimited: { total: 0, used: 12, unlimited: true },
      malformed: null, invalid: { total: 10, used: false },
    } });
    expect(rows.map(row => [row.name, getRemainingPercentage(row)])).toEqual([
      ["empty", 0], ["untouched", 100], ["unknown", null], ["zeroCap", null], ["unlimited", null], ["invalid", null],
    ]);
    expect(rows.find(row => row.name === "unlimited").unlimited).toBe(true);
  });

  it("shows Vercel actual dollar values, not percentages against an assumed monthly budget", () => {
    const rows = parseQuotaData("vercel-ai-gateway", { quotas: {
      "Used (USD)": { used: 0.012, total: 0, unlimited: true },
      "Remaining (USD)": { used: 7.5, total: 5, remainingPercentage: 150 },
    } });
    expect(rows).toMatchObject([{ isSpend: true, used: 0.012, unit: "USD" }, { isCreditBalance: true, balance: 7.5, unit: "USD" }]);
    expect(rows.map(getRemainingPercentage)).toEqual([null, null]);
  });

  it("does not turn absolute credits into percentages or treat a bonus expiry as a refill", () => {
    const rows = parseQuotaData("qoder", { quotas: {
      user: { remaining: 200, used: 50, total: 250 }, organization: { used: 0, total: 0 },
    } });
    expect(rows.map(getRemainingPercentage)).toEqual([80]);
    const trial = parseQuotaData("kiro", { quotas: { credit_freetrial: { used: 10, total: 10, resetAt: future } } });
    expect(trial[0].recurring).toBe(false);
    expect(getBulkQuotaTargets([{ id: "a", provider: "kiro" }], { a: entry(trial) }, now).disable).toEqual([]);
  });

  it("keeps live Kiro trials out of bulk shutdown without treating a grant as activation authority (#1328)", () => {
    const credit = { total: 50, used: 50, resetAt: future };
    const grant = { total: 500, used: 499.99, resetAt: future };
    const cases = {
      live: grant, off: grant, spent: { ...grant, used: 500 }, stale: { ...grant, resetAt: past },
      undated: { ...grant, resetAt: null }, missing: { ...grant, used: null }, other: grant,
    };
    const accounts = Object.keys(cases).map(id => ({ id, provider: "kiro", isActive: id !== "off" }));
    const readings = Object.fromEntries(Object.entries(cases).map(([id, trial]) =>
      [id, entry(parseQuotaData("kiro", { quotas: { credit, credit_freetrial: trial, ...(id === "other" && { requests: credit }) } }))]));
    expect(getBulkQuotaTargets(accounts, readings, now)).toEqual({
      enable: [], disable: ["spent", "stale", "undated", "missing", "other"],
    });
  });

  it("retains measured windows even when the account also carries an advisory", () => {
    const rows = parseQuotaData("claude", { message: "Notice", quotas: { "session (5h)": { used: 5, total: 100 } } });
    expect(rows.map(getRemainingPercentage)).toEqual([95]);
    expect(parseQuotaData("claude", { message: "No quota data" })).toEqual([]);
  });
});

describe("per-account quota visibility", () => {
  it("inherits legacy preferences, then hides and restores independently, including explicit empty overrides", () => {
    const provider = "codebuddy-intl";
    const rows = [{ name: "Bonus Pack 1" }, { name: "Bonus Pack 2" }];
    const alice = { provider, id: "a" };
    const bob = { provider, id: "b" };
    const original = { [provider]: { hidden: [rows[0].name] }, codex: { hidden: ["Weekly"] } };
    const hide = setQuotaRowHidden(original, alice, rows[1], true);
    expect(getHiddenQuotaRows(provider, rows, hide, alice.id)).toEqual(rows);
    expect(filterQuotasByVisibility(provider, rows, hide, bob.id)).toEqual([rows[1]]);
    const show = setQuotaRowHidden(hide, bob, rows[0], false);
    expect(filterQuotasByVisibility(provider, rows, show, bob.id)).toEqual(rows);
    expect(getHiddenQuotaRows(provider, rows, show, alice.id)).toEqual(rows);
    expect(show.codex).toEqual(original.codex);
    expect(original[provider]).toEqual({ hidden: [rows[0].name] });
  });
});
