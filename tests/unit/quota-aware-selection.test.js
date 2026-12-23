import { describe, expect, it } from "vitest";
import {
  isQuotaExhausted,
  hasExhaustedBlockingQuota,
  normalizeQuotasToSnapshot,
  sortConnectionsByRemaining,
  createQuotaSnapshotCache,
} from "../../src/sse/services/quotaAwareSelection.js";

describe("isQuotaExhausted", () => {
  it("treats remaining <= 0 as exhausted", () => {
    expect(isQuotaExhausted({ remaining: 0, total: 100 })).toBe(true);
  });
  it("treats unlimited as not exhausted", () => {
    expect(isQuotaExhausted({ unlimited: true, remaining: 0 })).toBe(false);
  });
  it("uses used/total when remaining absent", () => {
    expect(isQuotaExhausted({ used: 100, total: 100 })).toBe(true);
    expect(isQuotaExhausted({ used: 50, total: 100 })).toBe(false);
  });
});

describe("hasExhaustedBlockingQuota", () => {
  it("ignores the session key but blocks on weekly", () => {
    const quotas = {
      "session (5h)": { remaining: 0, total: 100 },
      "weekly (7d)": { remaining: 0, total: 100 },
    };
    expect(hasExhaustedBlockingQuota(quotas, "session (5h)")).toBe(true);
  });
  it("does not block when only session is exhausted", () => {
    const quotas = {
      "session (5h)": { remaining: 0, total: 100 },
      "weekly (7d)": { remaining: 40, total: 100 },
    };
    expect(hasExhaustedBlockingQuota(quotas, "session (5h)")).toBe(false);
  });
});

describe("normalizeQuotasToSnapshot", () => {
  it("prefers Claude session (5h) for remainingFraction", () => {
    const snap = normalizeQuotasToSnapshot("claude", {
      quotas: {
        "session (5h)": { remaining: 25, total: 100, remainingPercentage: 25 },
        "weekly (7d)": { remaining: 90, total: 100, remainingPercentage: 90 },
      },
    });
    expect(snap.remainingFraction).toBeCloseTo(0.25, 5);
    expect(snap.blockingExhausted).toBe(false);
  });
  it("marks blockingExhausted when weekly is empty", () => {
    const snap = normalizeQuotasToSnapshot("claude", {
      quotas: {
        "session (5h)": { remaining: 50, total: 100, remainingPercentage: 50 },
        "weekly (7d)": { remaining: 0, total: 100, remainingPercentage: 0, resetAt: "2026-09-03T12:00:00.000Z" },
      },
    });
    expect(snap.blockingExhausted).toBe(true);
    expect(snap.blockingResetAt).toBe("2026-09-03T12:00:00.000Z");
  });
  it("prefers Codex session key", () => {
    const snap = normalizeQuotasToSnapshot("codex", {
      quotas: {
        session: { remaining: 10, total: 100 },
        weekly: { remaining: 80, total: 100 },
      },
    });
    expect(snap.remainingFraction).toBeCloseTo(0.1, 5);
  });

  it("only applies Claude model-scoped quota to the matching route", () => {
    const usage = { quotas: {
      "weekly (7d)": { remaining: 50, total: 100 },
      "weekly fable (7d)": { remaining: 0, resetAt: "2026-12-15T00:00:00Z" },
      "weekly claude sonnet 4.6 (7d)": { remaining: 0, resetAt: "2026-12-10T00:00:00Z" },
    } };
    expect(normalizeQuotasToSnapshot("claude", usage, "claude-opus-5-5").blockingExhausted).toBe(false);
    expect(normalizeQuotasToSnapshot("claude", usage, "claude-fable-5[1m]")).toMatchObject({
      blockingExhausted: true, blockingResetAt: "2026-12-15T00:00:00Z",
    });
    expect(normalizeQuotasToSnapshot("claude", usage, "claude-sonnet-4-6(max)")).toMatchObject({
      blockingExhausted: true, blockingResetAt: "2026-12-10T00:00:00Z",
    });
  });

  it("keeps Codex Spark and Review quotas out of ordinary selection and stops blocking at reset", () => {
    const usage = { quotas: {
      session: { remaining: 80, total: 100 },
      weekly: { remaining: 80, total: 100 },
      review_session: { remaining: 20, total: 100 },
      review_weekly: { remaining: 0, resetAt: "2026-12-15T00:00:00Z" },
      spark_weekly: { remaining: 0, resetAt: "2026-12-14T00:00:00Z" },
    } };
    expect(normalizeQuotasToSnapshot("codex", usage, "gpt-6-sol")).toMatchObject({ blockingExhausted: false, remainingFraction: 0.8 });
    expect(normalizeQuotasToSnapshot("codex", usage, "gpt-6-sol-review(max)")).toMatchObject({
      remainingFraction: 0.2, blockingExhausted: true, blockingResetAt: "2026-12-15T00:00:00Z",
    });
    expect(normalizeQuotasToSnapshot("codex", usage, "gpt-5.3-codex-spark").blockingResetAt).toBe("2026-12-14T00:00:00Z");
    expect(normalizeQuotasToSnapshot("codex", usage, "gpt-5.3-codex-spark", Date.parse("2026-12-14T00:00:00Z")).blockingExhausted).toBe(false);
  });

  it("blocks on exhausted GLM/Ollama session windows until reset (decolua/9router#6105)", () => {
    const glmUsage = { quotas: {
      "Session (5h)": { remainingPercentage: 0, resetAt: "2026-12-13T05:00:00.000Z" },
      "Weekly (7d)": { remainingPercentage: 40, resetAt: "2026-12-18T00:00:00.000Z" },
    } };
    expect(normalizeQuotasToSnapshot("glm", glmUsage, null, Date.parse("2026-12-13T00:00:00Z"))).toMatchObject({
      blockingExhausted: true, blockingResetAt: "2026-12-13T05:00:00.000Z",
    });
    // At/after the reset instant the connection is selectable again.
    expect(normalizeQuotasToSnapshot("glm", glmUsage, null, Date.parse("2026-12-13T05:00:00.000Z")).blockingExhausted).toBe(false);

    const ollamaUsage = { quotas: {
      "Session (5h)": { remainingPercentage: 0, resetAt: "2026-12-13T02:00:00.000Z" },
      "Weekly (7d)": { remainingPercentage: 10 },
    } };
    expect(normalizeQuotasToSnapshot("ollama", ollamaUsage, null, Date.parse("2026-12-13T00:00:00Z"))).toMatchObject({
      blockingExhausted: true, blockingResetAt: "2026-12-13T02:00:00.000Z",
    });
  });
});

describe("sortConnectionsByRemaining", () => {
  it("orders higher remainingFraction first", () => {
    const sorted = sortConnectionsByRemaining([
      { id: "low", backoffLevel: 0, lastUsedAt: "2026-09-01T00:00:00.000Z", _quotaSnapshot: { remainingFraction: 0.1 } },
      { id: "high", backoffLevel: 0, lastUsedAt: "2026-09-01T00:00:00.000Z", _quotaSnapshot: { remainingFraction: 0.9 } },
    ]);
    expect(sorted.map((c) => c.id)).toEqual(["high", "low"]);
  });
  it("tie-breaks lower backoff then older lastUsedAt", () => {
    const sorted = sortConnectionsByRemaining([
      { id: "b", backoffLevel: 2, lastUsedAt: "2026-09-01T02:00:00.000Z", _quotaSnapshot: { remainingFraction: 0.5 } },
      { id: "a", backoffLevel: 0, lastUsedAt: "2026-09-01T01:00:00.000Z", _quotaSnapshot: { remainingFraction: 0.5 } },
    ]);
    expect(sorted[0].id).toBe("a");
  });
  it("sorts unknown snapshots after known positive remaining", () => {
    const sorted = sortConnectionsByRemaining([
      { id: "unknown", backoffLevel: 0, _quotaSnapshot: { remainingFraction: null, unknown: true } },
      { id: "known", backoffLevel: 0, _quotaSnapshot: { remainingFraction: 0.2 } },
    ]);
    expect(sorted.map((c) => c.id)).toEqual(["known", "unknown"]);
  });
});

describe("createQuotaSnapshotCache", () => {
  it("singleflights concurrent fetches", async () => {
    let calls = 0;
    const cache = createQuotaSnapshotCache({ ttlMs: 60_000, now: () => 1_000_000 });
    const fetcher = async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return { remainingFraction: 0.5, fetchedAt: 1_000_000 };
    };
    const [a, b] = await Promise.all([
      cache.getOrFetch("c1", fetcher),
      cache.getOrFetch("c1", fetcher),
    ]);
    expect(calls).toBe(1);
    expect(a.remainingFraction).toBe(0.5);
    expect(b.remainingFraction).toBe(0.5);
  });

  it("never reuses a zero-TTL observation when the clock moves backwards", async () => {
    let now = 100;
    const cache = createQuotaSnapshotCache({ ttlMs: 0, now: () => now });
    await cache.getOrFetch("c1", async () => ({ remainingFraction: 0.9 }));
    now = 90;
    await expect(cache.getOrFetch("c1", async () => { throw new Error("offline"); }))
      .resolves.toMatchObject({ unknown: true, remainingFraction: null });
    expect(cache.get("c1")).toBeNull();
  });

  it("checks the stale allowance at failure, not before waiting for the refresh", async () => {
    let now = 100;
    const cache = createQuotaSnapshotCache({ ttlMs: 1, staleOkMs: 10, now: () => now });
    await cache.getOrFetch("c1", async () => ({ remainingFraction: 0.9 }));
    now++;
    const refresh = Promise.withResolvers();
    const result = cache.getOrFetch("c1", () => refresh.promise);
    now = 110;
    refresh.reject(new Error("offline"));
    await expect(result).resolves.toMatchObject({ unknown: true, remainingFraction: null });
  });

  it("returns last good snapshot within staleOkMs after fetcher throws", async () => {
    let now = 1_000_000;
    const cache = createQuotaSnapshotCache({
      ttlMs: 1,
      staleOkMs: 60_000,
      now: () => now,
    });
    await cache.getOrFetch("c1", async () => ({ remainingFraction: 0.7, fetchedAt: now }));
    now = 1_000_050; // past ttl
    const snap = await cache.getOrFetch("c1", async () => {
      throw new Error("usage down");
    });
    expect(snap.remainingFraction).toBe(0.7);
    expect(snap.stale).toBe(true);
  });
});
