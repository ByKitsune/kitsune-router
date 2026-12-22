import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hasValidCliToken, isAuthenticated } from "@/dashboardGuard";

vi.mock("@/dashboardGuard", () => ({ hasValidCliToken: vi.fn(), isAuthenticated: vi.fn() }));

const now = new Date("2026-12-22T20:00:00.000Z");
const timestamp = "2026-12-22T18:00:00.000Z";
const codex = { provider: "codex", model: "gpt-6.3-astra" };
const tokens = { prompt_tokens: 1000, completion_tokens: 500, cached_tokens: 100, reasoning_tokens: 20 };
let dir, db, driver, usage, pricing;

beforeEach(async () => {
  vi.resetModules();
  dir = mkdtempSync(join(tmpdir(), "kitsune-usage-reprice-"));
  vi.stubEnv("DATA_DIR", dir);
  driver = await import("@/lib/db/driver.js");
  db = await driver.getAdapter();
  usage = await import("@/lib/db/repos/usageRepo.js");
  pricing = await import("@/lib/db/repos/pricingRepo.js");
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  await driver?.closeDb();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function record(eventId, input = {}) {
  return usage.saveRequestUsage({
    ...codex, tokens, timestamp, connectionId: "acct", apiKey: "synthetic-secret",
    endpoint: "/v1/chat/completions", eventId, ...input,
  });
}
function snapshot() {
  return {
    rows: db.all("SELECT * FROM usageHistory ORDER BY id"),
    days: db.all("SELECT * FROM usageDaily ORDER BY dateKey"),
    counter: db.get("SELECT value FROM _meta WHERE key = 'totalRequestsLifetime'")?.value,
    revision: db.get("SELECT value FROM _meta WHERE key = 'usagePricingRevision'")?.value,
  };
}
function reprice(options = {}) {
  return usage.repriceUsage({ now, includeApiReferences: true, ...options });
}

describe("authenticated current pricing API against SQLite", () => {
  let route;
  const url = "http://localhost/api/usage/current-pricing";
  function call(method, body, headers = {}) {
    const request = method === "GET"
      ? new Request(`${url}?period=all`)
      : new Request(url, { method, headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
    return route[method](request);
  }

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    hasValidCliToken.mockResolvedValue(false);
    isAuthenticated.mockResolvedValue(true);
    route = await import("../../src/app/api/usage/current-pricing/route.js");
  });

  it("separates credit and API comparisons, persists the future recording preference and leaves old data untouched", async () => {
    await record("before");
    const initial = snapshot();
    const response = await call("GET");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const first = await response.json();
    expect(first).toMatchObject({ subscriptionApiEstimates: false, totalRequests: 1, totalCost: null,
      apiEquivalent: { requests: 1, priced: 1 }, purchasedCredits: { requests: 1, priced: 1 } });
    expect(first.apiEquivalent.subtotal).toBeCloseTo(0.02724, 12);
    expect(first.purchasedCredits.subtotal).toBeCloseTo(0.681, 12);
    expect(JSON.stringify(first)).not.toContain("synthetic-secret");
    expect(await (await call("PATCH", { subscriptionApiEstimates: true })).json()).toEqual({ subscriptionApiEstimates: true });
    expect(snapshot()).toEqual(initial);
    await driver.closeDb();
    db = await driver.getAdapter();
    await record("after");
    const active = await (await call("GET")).json();
    expect(active).toMatchObject({ subscriptionApiEstimates: true, totalRequests: 2 });
    expect(active.totalCost).toBeCloseTo(0.05448, 12);
    expect(snapshot().rows[0].cost).toBeNull();
    expect(snapshot().rows[1].cost).toBeCloseTo(0.02724, 12);
    expect((await call("PATCH", { subscriptionApiEstimates: false })).status).toBe(200);
    expect((await (await call("GET")).json()).subscriptionApiEstimates).toBe(false);
  });

  it("previews without writes and applies the confirmed time window with a CLI token", async () => {
    isAuthenticated.mockResolvedValue(false);
    hasValidCliToken.mockResolvedValue(true);
    await record("within");
    const before = snapshot();
    const options = { period: "24h", includeApiReferences: true };
    const preview = await (await call("POST", options)).json();
    expect(preview).toMatchObject({ ...options, mode: "missing", dryRun: true, eligible: 1, updated: 0, pricedAt: now.toISOString() });
    expect(snapshot()).toEqual(before);
    const later = new Date(now.getTime() + 60_000);
    vi.setSystemTime(later);
    await record("later", { timestamp: later.toISOString() });
    const body = { ...options, dryRun: false, confirm: true, pricedAt: preview.pricedAt };
    const result = await (await call("POST", body)).json();
    expect(result).toEqual({ ...preview, dryRun: false, updated: 1 });
    const rows = snapshot().rows;
    expect(rows[0].cost).toBeCloseTo(0.02724, 12);
    expect(rows[1].cost).toBeNull();
    expect(await (await call("POST", body)).json()).toMatchObject({ checked: 0, updated: 0 });
    vi.setSystemTime(new Date(now.getTime() + 900_001));
    expect((await call("POST", body)).status).toBe(409);
  });

  it("rejects untrusted requests, malformed options and unconfirmed applications before writing", async () => {
    await record("intact");
    const before = snapshot();
    isAuthenticated.mockResolvedValue(false);
    for (const method of ["GET", "POST", "PATCH"]) expect((await call(method, {})).status).toBe(401);
    isAuthenticated.mockResolvedValue(true);
    for (const method of ["POST", "PATCH"]) {
      expect((await call(method, {}, { "sec-fetch-site": "cross-site" })).status).toBe(403);
      expect((await call(method, {}, { origin: "https://example.invalid" })).status).toBe(403);
      expect((await call(method, {}, { "content-type": "text/plain" })).status).toBe(415);
      expect((await call(method, [])).status).toBe(400);
    }
    for (const body of [{}, { subscriptionApiEstimates: "true" }, { subscriptionApiEstimates: true, requireLogin: false }]) {
      expect((await call("PATCH", body)).status).toBe(400);
    }
    for (const body of [
      { period: "year" }, { mode: "replace" }, { includeApiReferences: 1 }, { dryRun: "false" },
      { dryRun: false }, { dryRun: false, confirm: true }, { dryRun: false, confirm: true, pricedAt: "bad" },
      { dryRun: false, pricedAt: now.toISOString() }, { confirm: true }, { pricedAt: now.toISOString() }, { model: "x" },
    ]) {
      expect((await call("POST", { period: "all", ...body })).status).toBe(400);
    }
    expect((await call("POST", { period: "all", dryRun: false, confirm: true,
      pricedAt: new Date(now.getTime() + 1000).toISOString() })).status).toBe(409);
    expect(snapshot()).toEqual(before);
    expect((await (await call("GET")).json()).subscriptionApiEstimates).toBe(false);
  });
});

describe("bounded current-rate usage revaluation", () => {
  it("recovers retained historical tariff intervals without applying the newest rate retroactively", async () => {
    const dated = await pricing.createHistoricalPricingResolver();
    const claude = "claude-sonnet-5-5";
    const before = "2026-10-06T23:59:59.999Z";
    const after = "2026-10-07T00:00:00Z";
    expect(dated("anthropic", claude, before)).toMatchObject({ input: 2, output: 10, cached: 0.2, provenance: {
      kind: "published-provider-tariff", effectiveFrom: "2026-09-28T00:00:00Z", effectiveUntil: after,
    } });
    expect(dated("anthropic", claude, after)).toMatchObject({ cached: 0.1, provenance: { effectiveFrom: after } });
    expect(dated("anthropic", claude, "2026-09-27T23:59:59.999Z")).toBeNull();
    expect(dated("opencode-zen", "gemini-4-argon", "2026-12-01T00:00:00Z")).toMatchObject({
      input: 2, output: 10, cached: 0.1, provenance: {
        effectiveFrom: "2026-11-17T21:38:09.625Z", effectiveUntil: "2026-12-03T15:54:43.831Z",
      },
    });
    expect(dated("claude", claude, before)).toBeNull();
    const compare = await pricing.createHistoricalPricingResolver({ includeApiReferences: true });
    expect(compare("claude", claude, before)).toMatchObject({ cached: 0.2, provenance: { kind: "claude-api-equivalent" } });
    expect(compare("claude", claude, after)).toMatchObject({ cached: 0.1, provenance: { kind: "claude-api-equivalent" } });
  });

  it("uses a gateway's own published USD tariff for new usage, dated recovery and current estimates", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
    const route = { provider: "openrouter", model: "anthropic/claude-sonnet-5.6" };
    const resolveCurrent = await pricing.createCurrentUsagePricingResolver(timestamp);
    const resolveDated = await pricing.createHistoricalPricingResolver();
    const quote = resolveCurrent(route.provider, route.model);
    expect(quote).toMatchObject({ input: 2, output: 10, cached: 0.1,
      provenance: { ...route, product: "openrouter", currency: "USD", kind: "published-provider-tariff",
        sha256: expect.stringMatching(/^[a-f0-9]{64}$/), url: "https://openrouter.ai/api/v1/models" } });
    const { effectiveFrom } = quote.provenance;
    expect(resolveDated(route.provider, route.model, effectiveFrom)).toEqual(quote);
    const earlier = new Date(Date.parse(effectiveFrom) - 1);
    expect(resolveDated(route.provider, route.model, earlier)?.provenance?.sha256).not.toBe(quote.provenance.sha256);
    await record("published", route);
    const missing = vi.spyOn(pricing, "getPricingForModel").mockResolvedValue(null);
    try {
      await record("recover", route);
      await record("non-usd", { ...route, tokens: { ...tokens, currency: "credits" } });
    } finally { missing.mockRestore(); }
    expect(await usage.recoverUnpricedUsage()).toMatchObject({ recovered: 1 });
    const [live, recovered, credits] = snapshot().rows;
    expect(live.cost).toBeCloseTo(0.00681, 12);
    expect(recovered.cost).toBe(live.cost);
    expect(JSON.parse(live.meta).quote.pricing).toEqual(quote);
    expect(JSON.parse(recovered.meta).recoveredQuote.pricing).toEqual(quote);
    expect(credits.cost).toBeNull();
    await pricing.updatePricing({ openrouter: { [route.model]: { input: 1 } } });
    expect(await usage.repriceUsage({ now, mode: "refresh", dryRun: false })).toMatchObject({
      updated: 2, refreshed: 2, apiReferences: 0, skippedByReason: { protected: 1 },
    });
    for (const period of ["24h", "7d", "all"]) {
      const stats = await usage.getUsageStats(period);
      expect(stats.totalRequests).toBe(3);
      expect(stats.totalCost).toBeNull();
      expect(stats.costCoverage.totalCost.knownCost).toBeCloseTo(2 * 0.00591, 12);
      expect(stats.costCoverage.totalCost.unknownRequests).toBe(1);
    }
  });

  it("previews and fills missing Codex and Claude estimates without replacing recorded quotes or reporting credits as dollars", async () => {
    await record("cx", { provider: "cx", model: "cx/gpt-6.3-astra(high)" });
    await record("cc", { provider: "cc", model: "claude-sonnet-5-6", tokens: { ...tokens, cached_tokens: 0 } });
    await record("uncertain", { tokens: { ...tokens, requestedServiceTier: "fast", serviceTierCostStatus: "unconfirmed" } });
    await record("no-quote", { model: "gpt-5.3-codex-spark" });
    const before = snapshot();
    expect(await usage.recoverUnpricedUsage()).toMatchObject({ checked: 4, recovered: 0 });
    expect(await usage.repriceUsage({ now })).toMatchObject({ eligible: 0, skipped: 4, updated: 0 });
    const preview = await reprice();
    expect(preview).toMatchObject({ dryRun: true, period: "all", currency: "USD", mode: "missing",
      checked: 4, eligible: 2, updated: 0, apiReferences: 2, recovered: 2, refreshed: 0,
      skipped: 2, skippedByReason: { unavailable: 2 } });
    expect(preview.estimatedCost).toBeCloseTo(0.02724 + 0.007, 12);
    expect(JSON.stringify(preview)).not.toContain("synthetic-secret");
    expect(snapshot()).toEqual(before);
    expect(await reprice({ dryRun: false })).toEqual({ ...preview, dryRun: false, updated: 2 });
    const after = snapshot();
    expect(after.counter).toBe("4");
    for (const [i, row] of after.rows.entries()) {
      const original = before.rows[i];
      expect(row).toEqual({ ...original, cost: row.cost, meta: row.meta });
      expect(JSON.parse(row.meta).quote).toEqual(JSON.parse(original.meta).quote);
    }
    const [cx, cc] = after.rows;
    expect(cx.cost).toBeCloseTo(0.02724, 12);
    expect(cc.cost).toBeCloseTo(0.007, 12);
    expect(JSON.parse(cx.meta).revaluedQuote).toMatchObject({ currency: "USD", basis: "current-estimate",
      timestamp: now.toISOString(), pricing: { provenance: { kind: "codex-api-equivalent", product: "openai" } } });
    expect(JSON.parse(cc.meta).revaluedQuote.pricing.provenance.kind).toBe("claude-api-equivalent");
    const day = JSON.parse(after.days[0].data);
    expect(day).toMatchObject({ cost: null, requests: 4, costCoverage: { totalCost: { unknownRequests: 2 } } });
    expect(day.costCoverage.totalCost.knownCost).toBeCloseTo(preview.estimatedCost, 12);
    for (const axis of ["byProvider", "byModel", "byAccount", "byApiKey", "byEndpoint"]) {
      const entries = Object.values(day[axis]);
      expect(entries.reduce((sum, row) => sum + row.costCoverage.totalCost.knownCost, 0)).toBeCloseTo(preview.estimatedCost, 12);
      expect(entries.reduce((sum, row) => sum + row.costCoverage.totalCost.unknownRequests, 0)).toBe(2);
    }
    await driver.closeDb();
    db = await driver.getAdapter();
    expect(await reprice({ dryRun: false, mode: "refresh" })).toMatchObject({ updated: 0, skippedByReason: { unchanged: 2 } });
    expect(snapshot()).toEqual(after);
  });

  it("honors delivered speed, preserves uncertain usage and applies eligible new estimates only to the selected period", async () => {
    for (const [id, actual] of [["standard", "default"], ["fast", "fast"], ["future-tier", "unknown"]]) {
      await record(id, { model: "gpt-6.3-astra-fast", tokens: { ...tokens, actualServiceTier: actual } });
    }
    await record("old", { timestamp: "2026-10-01T18:00:00Z" });
    await record("partial", { tokens: { ...tokens, token_counts_partial: true } });
    await record("invalid", { tokens: { ...tokens, usage_invalid: true } });
    const result = await reprice({ period: "24h", dryRun: false });
    expect(result).toMatchObject({ updated: 2, recovered: 2, skipped: 3, checked: 5,
      skippedByReason: { invalidUsage: 2, unavailable: 1 } });
    const [standard, fast, ...other] = snapshot().rows;
    expect(standard.cost).toBeCloseTo(0.02724, 12);
    expect(fast.cost).toBeCloseTo(0.05448, 12);
    expect(other.every(row => row.cost === null)).toBe(true);
  });

  it("refreshes stale estimates in place while retaining manual rates, legacy costs, reported amounts and identifiers", async () => {
    const quote = { input: 1, output: 2, cached: 0, provenance: { kind: "built-in-estimate" } };
    const old = vi.spyOn(pricing, "getPricingForModel").mockResolvedValue(quote);
    try {
      await record("old");
      await record("reported", { tokens: { ...tokens, cost: 0 } });
      old.mockResolvedValue({ ...quote, provenance: { kind: "operator-override", overriddenFields: ["input"] } });
      await record("operator");
      old.mockResolvedValue({ ...quote, provenance: { kind: "published-provider-tariff", currency: "credits" } });
      await record("credits");
      old.mockResolvedValue({ input: 1, output: 2, cached: 0 });
      await record("legacy");
    } finally { old.mockRestore(); }
    const initial = snapshot();
    expect(await reprice({ dryRun: false })).toMatchObject({ checked: 0, updated: 0 });
    const result = await reprice({ mode: "refresh", dryRun: false });
    expect(result).toMatchObject({ checked: 5, updated: 1, refreshed: 1, recovered: 0, skippedByReason: { protected: 4 } });
    expect(result.previousKnownCost).toBeCloseTo(0.0019, 12);
    const final = snapshot();
    expect(final.rows.slice(1)).toEqual(initial.rows.slice(1));
    const day = JSON.parse(final.days[0].data);
    expect(day.cost).toBeCloseTo(0.02724 + 4 * 0.0019, 12);
    expect(day.costCoverage.totalCost.unknownRequests).toBe(0);
    expect(day.costCoverage.totalCost.knownCost).toBe(day.cost);
    for (const axis of ["byProvider", "byModel", "byAccount", "byApiKey", "byEndpoint"]) {
      expect(Object.values(day[axis])[0].cost).toBe(day.cost);
    }
    expect(await reprice({ mode: "refresh", dryRun: false })).toMatchObject({ updated: 0 });
    expect(snapshot()).toEqual(final);
  });

  it("does not leak a partial adjustment into a second request when a daily axis is missing", async () => {
    await record("unsafe", { endpoint: "/v1/responses" });
    await record("safe");
    const day = JSON.parse(snapshot().days[0].data);
    delete day.byEndpoint["/v1/responses|gpt-6.3-astra|codex"];
    db.run("UPDATE usageDaily SET data = ?", [JSON.stringify(day)]);
    expect(await reprice({ dryRun: false })).toMatchObject({ updated: 1, recovered: 1, skippedByReason: { unsafeAggregate: 1 } });
    const output = snapshot();
    expect(output.rows[0].cost).toBeNull();
    expect(JSON.parse(output.days[0].data).costCoverage.totalCost).toMatchObject({ unknownRequests: 1, knownCost: output.rows[1].cost });
  });

  it("rolls back both sides on SQLite errors and serializes overlapping applications", async () => {
    await record("atomic");
    const before = snapshot();
    db.exec("CREATE TRIGGER fail_update BEFORE UPDATE ON usageDaily BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END");
    await expect(reprice({ dryRun: false })).rejects.toThrow("synthetic write failure");
    expect(snapshot()).toEqual(before);
    db.exec("DROP TRIGGER fail_update");
    const results = await Promise.all([reprice({ dryRun: false }), reprice({ dryRun: false })]);
    expect(results.map(row => row.updated)).toEqual([1, 0]);
    expect(snapshot().revision).toBe("1");
  });

  it("can resume after cancellation across equal timestamps without rewriting committed pages", async () => {
    db.transaction(() => {
      for (let n = 0; n < 260; n++) {
        db.run("INSERT INTO usageHistory(timestamp, provider, model, cost, tokens) VALUES(?,?,?,NULL,?)",
          [timestamp, codex.provider, codex.model, JSON.stringify(tokens)]);
      }
    });
    const abort = new AbortController();
    const transaction = db.transaction.bind(db);
    const spy = vi.spyOn(db, "transaction").mockImplementation(fn => {
      const result = transaction(fn);
      abort.abort();
      return result;
    });
    await expect(reprice({ dryRun: false, signal: abort.signal })).rejects.toThrow();
    spy.mockRestore();
    expect(db.get("SELECT COUNT(cost) AS n FROM usageHistory").n).toBe(128);
    expect(await reprice({ dryRun: false })).toMatchObject({ checked: 132, updated: 132 });
    expect(db.get("SELECT COUNT(cost) AS n FROM usageHistory").n).toBe(260);
    await expect(reprice({ mode: "replace" })).rejects.toThrow();
    await expect(reprice({ period: "year" })).rejects.toThrow();
    await expect(reprice({ dryRun: "false" })).rejects.toThrow();
  });

  it("does not inherit an older Claude Code API reference without opt-in", async () => {
    const { updateSettings } = await import("@/lib/db/repos/settingsRepo.js");
    const cc = { provider: "claude", model: "claude-sonnet-5-6" };
    await record("cc-off", cc);
    await updateSettings({ subscriptionApiEstimates: true });
    await record("cc-on", cc);
    await record("api", { ...cc, provider: "anthropic" });
    const [off, on, direct] = snapshot().rows;
    expect(off.cost).toBeNull();
    expect(on.cost).toBeCloseTo(0.00681, 12);
    expect(JSON.parse(on.meta).quote.pricing.provenance.kind).toBe("claude-api-equivalent");
    expect(direct.cost).toBe(on.cost);
  });

  it("uses the future-recording preference only for subscriptions and preserves explicit overrides", async () => {
    const { updateSettings } = await import("@/lib/db/repos/settingsRepo.js");
    const native = await pricing.getPricingForModel("openai", codex.model, { timestamp, recordProvenance: true });
    await record("off");
    await updateSettings({ subscriptionApiEstimates: true });
    await record("on");
    await pricing.updatePricing({ codex: { [codex.model]: { input: 7 } } });
    await record("manual");
    await pricing.resetPricing("codex");
    await updateSettings({ subscriptionApiEstimates: false });
    await record("off-again");
    const rows = snapshot().rows;
    expect(rows[0].cost).toBeNull();
    expect(rows[1].cost).toBeCloseTo(0.02724, 12);
    expect(JSON.parse(rows[1].meta).quote.pricing.provenance.kind).toBe("codex-api-equivalent");
    expect(rows[2].cost).toBeCloseTo(0.02634, 12);
    expect(JSON.parse(rows[2].meta).quote.pricing.provenance.kind).toBe("operator-override");
    expect(JSON.parse(rows[2].meta).quote.pricing.provenance.reference.kind).toBe("codex-api-equivalent");
    expect(rows[3].cost).toBeNull();
    expect(await pricing.getPricingForModel("openai", codex.model, { timestamp, recordProvenance: true })).toEqual(native);
    expect(await reprice({ mode: "refresh", dryRun: false })).toMatchObject({ updated: 2, skippedByReason: { protected: 1 } });
  });
});
