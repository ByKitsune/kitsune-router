import { describe, it, expect } from "vitest";
import { UPSTREAM_ACCOUNT_POLICY_DENIED } from "open-sse/config/errorConfig.js";
import { projectConnections, INITIAL_VIEW, reconcileProbes } from "@/app/(dashboard)/dashboard/providers/connectionView.js";
import { selectVisibleRange } from "@/shared/hooks/useVisibleSelection.js";

const now = Date.parse("2026-12-20T13:00:00Z");
const after = seconds => new Date(now + 1000 * seconds).toISOString();
const project = (rows, filters, probes, time = now) => projectConnections(rows, { ...INITIAL_VIEW, ...filters }, probes, time);
const ids = (...args) => project(...args).matches.map(row => row.id);

describe("provider account views", () => {
  it("preserves routing ties and extends a reversed selection in the chosen display order only", () => {
    const original = Object.freeze([
      { id: "ten", name: "Key 10", priority: 1 },
      { id: "off", name: "Key 3", isActive: false, priority: 2 },
      { id: "two", name: "key 2", priority: 2 },
      { id: "one", displayName: "Key 1", priority: 3 },
      { id: "another", name: "Other", priority: 4 },
    ].map(Object.freeze));
    expect(ids(original, { sort: "enabled" })).toEqual(["ten", "two", "one", "another", "off"]);
    expect(ids(original, { sort: "disabled" })).toEqual(["off", "ten", "two", "one", "another"]);
    const { matches } = project(original, { sort: "name", status: "enabled", query: " KEY " });
    expect(matches.map(row => row.id)).toEqual(["one", "two", "ten"]);
    const range = selectVisibleRange(matches, { ids: new Set(["ten"]), anchor: "ten" }, "one", true, true);
    expect(range.ids).toEqual(new Set(["ten", "two", "one"]));
    expect(ids(original, {})).toEqual(["ten", "off", "two", "one", "another"]);
  });

  it("updates status order at real deadlines without reviving held, paused, unverified or disabled credentials", () => {
    const rows = [
      { id: "manual", isActive: false, testStatus: "active", pausedUntil: after(1) },
      { id: "paused", testStatus: "active", pausedUntil: after(3) },
      { id: "cooldown", testStatus: "unavailable", modelLock_old: after(-1), modelLock_live: after(5) },
      { id: "blocked", testStatus: "active", rateLimitedUntil: after(6) },
      { id: "ready", testStatus: "success" },
      { id: "new", testStatus: "unknown" },
      { id: "revoked", testStatus: "needs_reauth", rateLimitedUntil: after(-1) },
      { id: "held", testStatus: "active", providerAccessFailure: "TOS_VIOLATION" },
      { id: "bad", testStatus: "unavailable", modelLock_invalid: "not a date" },
    ];
    expect(ids(rows, { status: "healthy" })).toEqual(["ready"]);
    expect(ids(rows, { status: "paused" })).toEqual(["manual", "paused"]);
    expect(ids(rows, { status: "unknown" })).toEqual(["new"]);
    expect(ids(rows, { status: "restricted" })).toEqual(["revoked", "held"]);
    expect(ids(rows, { sort: "error" })).toEqual(["cooldown", "blocked", "revoked", "held", "bad", "manual", "paused", "ready", "new"]);
    expect(project(rows, { status: "paused" }).nextExpiry).toBe(now + 1000);
    expect(ids(rows, { status: "error" }, null, now + 5000)).toEqual(["blocked", "revoked", "held", "bad"]);
    expect(ids(rows, { status: "healthy" }, null, now + 6000)).toEqual(["paused", "cooldown", "blocked", "ready"]);
    expect(ids(rows, { sort: "healthy" }, null, now + 6000)).toEqual(["paused", "cooldown", "blocked", "ready", "manual", "new", "revoked", "held", "bad"]);
    expect(rows[0].isActive).toBe(false);
  });

  it("matches only displayable diagnostics, exact Codex plans, and recorded HTTP rejection codes", () => {
    const rows = [
      { id: "bad", isActive: false, errorCode: 401, lastError: "Unauthorized: Bearer synthetic-private-opaque-value" },
      { id: "held", testStatus: "restricted", errorCode: "403", lastError: "hidden-policy-detail" },
      { id: "text", lastError: "gateway timeout at https://private-host.invalid/path" },
      { id: "other", name: "Worker 401", errorCode: 429 },
      { id: "plus", provider: "codex", authType: "oauth", providerSpecificData: { chatgptPlanType: "plus" } },
      { id: "free", provider: "codex", authType: "oauth", providerSpecificData: { chatgptPlanType: "free" } },
    ];
    expect(ids(rows, { query: "unauthor" })).toEqual(["bad"]);
    expect(ids(rows, { status: "auth" })).toEqual(["bad", "held"]);
    expect(ids(rows, { status: "auth", query: "401" })).toEqual(["bad"]);
    expect(ids(rows, { query: "Timeout" })).toEqual(["text"]);
    expect(ids(rows, { plan: "plus" })).toEqual(["plus"]);
    for (const query of ["synthetic-private", "hidden-policy", "private-host"]) expect(ids(rows, { query })).toEqual([]);
  });

  it("does not transfer a probe result across a grant change, stale read, new hold, or recycled id", () => {
    const before = ["retained", "replaced", "stale", "legacy", "holder", "changed", "gone"].map(id => ({
      id, provider: "codex", authType: "oauth", updatedAt: after(-10), ...(!["legacy", "stale"].includes(id) && { credentialEpoch: "old" }),
    }));
    const denied = { state: "failed", code: UPSTREAM_ACCOUNT_POLICY_DENIED };
    const results = { retained: denied, replaced: denied, stale: denied, legacy: { state: "failed", testedAt: after(0) },
      holder: { state: "success" }, changed: denied, gone: denied };
    const afterRead = [before[0], { ...before[1], credentialEpoch: "new" }, { ...before[2], updatedAt: after(0) },
      { ...before[3], updatedAt: after(1), lastTested: after(0) }, { ...before[4], testStatus: "restricted" },
      { ...before[5], provider: "claude" }];
    const probes = reconcileProbes(before, afterRead, results);
    expect(probes).toEqual({ retained: denied, legacy: results.legacy });
    expect(ids(afterRead, { status: "failed" }, probes)).toEqual(["retained", "legacy"]);
    expect(ids(afterRead, { status: "restricted" }, probes)).toEqual(["retained", "holder"]);
  });
});
