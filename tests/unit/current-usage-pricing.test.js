import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasValidCliToken, isAuthenticated } from "@/dashboardGuard";

vi.mock("@/dashboardGuard", () => ({ hasValidCliToken: vi.fn(), isAuthenticated: vi.fn() }));

const model = "comparison-fixture";
const first = new Date("2030-06-01T12:00:00Z");
const second = new Date("2030-06-03T12:00:00Z");
const tokens = { prompt_tokens: 1_000_000, completion_tokens: 1_000_000 };
let directory;

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "kitsune-current-usage-"));
  vi.stubEnv("DATA_DIR", directory);
});

afterEach(async () => {
  const { closeDb } = await import("@/lib/db/driver.js");
  const { setModelsDevPricingObservationSource } = await import("open-sse/providers/metadata/modelsDevPricing.js");
  setModelsDevPricingObservationSource(null);
  await closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe("historical usage at current prices", () => {
  it("updates old request estimates from new public observations and operator overrides while preserving recorded cost", async () => {
    const { installSqlitePricingObservationStore } = await import("@/lib/db/repos/catalogPricingRepo.js");
    const { getUsageHistory, saveRequestUsage } = await import("@/lib/db/repos/usageRepo.js");
    const { getCurrentUsagePricing } = await import("@/lib/db/repos/currentUsagePricingRepo.js");
    const { updatePricing } = await import("@/lib/db/repos/pricingRepo.js");
    const store = installSqlitePricingObservationStore();
    const publish = (input, date, hash) => store.publish({ openrouter: { models: {
      [model]: { id: model, cost: { input, output: input * 2 }, modalities: { input: ["text"], output: ["text"] } },
    } } }, { url: "https://models.dev/api.json", verifiedAtUtc: date.toISOString(), sha256: hash.repeat(64) });

    await publish(1, first, "a");
    await saveRequestUsage({ provider: "openrouter", model, tokens: { ...tokens, cost: 1.25 }, timestamp: first.toISOString() });
    expect(await getCurrentUsagePricing("all", { now: first })).toMatchObject({ pricedAt: first.toISOString(), totalRequests: 1, totalCost: 3 });

    await publish(4, second, "b");
    expect(await getCurrentUsagePricing("7d", { now: second })).toMatchObject({ historyOnly: true, totalCost: 12,
      models: [{ provider: "openrouter", model, totalCost: 12 }] });
    expect(await getCurrentUsagePricing("24h", { now: second })).toMatchObject({ totalRequests: 0, totalCost: 0 });
    await updatePricing({ openrouter: { [model]: { input: 10 } } });
    expect(await getCurrentUsagePricing("all", { now: second })).toMatchObject({ totalCost: 18 });

    const [recorded] = await getUsageHistory();
    expect(recorded).toMatchObject({ cost: 3, tokens: { cost: 1.25 } });
  });

  it("uses delivered tiers and reports coverage for unknown, malformed and free usage", async () => {
    const { getAdapter } = await import("@/lib/db/driver.js");
    const { getCurrentUsagePricing } = await import("@/lib/db/repos/currentUsagePricingRepo.js");
    const { updatePricing } = await import("@/lib/db/repos/pricingRepo.js");
    await updatePricing({ openai: { [model]: { input: 2, output: 5, service_tiers: { priority: { input: 4, output: 10 } } } } });
    const db = await getAdapter();
    function insert(provider, usage) {
      db.run("INSERT INTO usageHistory(timestamp, provider, model, tokens, cost) VALUES (?, ?, ?, ?, ?)",
        [first.toISOString(), provider, model, JSON.stringify(usage), 1]);
    }
    db.transaction(() => {
      for (let index = 0; index < 520; index++) insert("openai", { ...tokens, actualServiceTier: "priority" });
      insert("openai", { ...tokens, requestedServiceTier: "priority" });
      insert("openai", { completion_tokens: 15 });
      insert("codex", tokens);
      insert("custom", { prompt_tokens: 0, completion_tokens: 0 });
    });
    const result = await getCurrentUsagePricing("all", { now: second });
    expect(result).toMatchObject({ totalRequests: 524, totalCost: null, costCoverage: { totalCost: { knownCost: 14 * 520, unknownRequests: 3 } } });
    expect(result.models.find(entry => entry.provider === "codex")).toMatchObject({ totalCost: null, costCoverage: { totalCost: { knownCost: null } } });
    expect(result.models.find(entry => entry.provider === "custom")).toMatchObject({ totalCost: 0 });
    expect(db.get("SELECT SUM(cost) AS amount FROM usageHistory").amount).toBe(524);
  });

  it("requires a fresh observation for legacy catalog-only rates", async () => {
    const { installSqlitePricingObservationStore } = await import("@/lib/db/repos/catalogPricingRepo.js");
    const { createCurrentUsagePricingResolver, getPricingForModel } = await import("@/lib/db/repos/pricingRepo.js");
    const id = "deepseek-ai/DeepSeek-V3.2";
    const store = installSqlitePricingObservationStore();
    await store.publish({ siliconflow: { models: {
      [id]: { id, cost: { input: 2, output: 3 }, modalities: { input: ["text"], output: ["text"] } },
    } } }, { url: "https://models.dev/api.json", verifiedAtUtc: first.toISOString(), sha256: "e".repeat(64) });

    const fresh = await createCurrentUsagePricingResolver(first.toISOString());
    expect(fresh("siliconflow", id)).toMatchObject({ input: 2, output: 3 });
    const expired = await createCurrentUsagePricingResolver(second.toISOString());
    expect(expired("siliconflow", id)).toBeNull();
    expect(await getPricingForModel("siliconflow", id, { timestamp: second.toISOString() })).toMatchObject({ input: 0.27, output: 0.42 });
  });

  it("keeps direct API comparisons out of the valuation for subscription routes", async () => {
    const { createCurrentUsagePricingResolver, getPricingForModel, updatePricing } = await import("@/lib/db/repos/pricingRepo.js");
    const resolver = await createCurrentUsagePricingResolver(first.toISOString());
    for (const [provider, id] of [["codex", "gpt-6-astra"], ["claude", "claude-sonnet-5-5"], ["grok-cli", "grok-4.7"]]) {
      expect(await getPricingForModel(provider, id, { timestamp: first.toISOString() })).toMatchObject({ input: expect.any(Number) });
      expect(resolver(provider, id)).toBeNull();
    }
    await updatePricing({ codex: { "gpt-6-astra": { input: 1, output: 2 } } });
    const withOverride = await createCurrentUsagePricingResolver(first.toISOString());
    expect(withOverride("codex", "gpt-6-astra")).toMatchObject({ input: 1, output: 2 });
    expect(withOverride("codex", "gpt-6-astra").cached).toBeUndefined();
  });

  it("shares one settings read across a subscription burst without sharing dated rates or mutable quotes", async () => {
    const { getPricingForModel } = await import("@/lib/db/repos/pricingRepo.js");
    const { updateSettings } = await import("@/lib/db/repos/settingsRepo.js");
    const { getDbCacheMetrics } = await import("@/lib/db/helpers/scopedCache.js");
    await updateSettings({ subscriptionApiEstimates: true });
    const reads = () => {
      const { hits = 0, misses = 0, coalesced = 0 } = getDbCacheMetrics().settings || {};
      return hits + misses + coalesced;
    };
    const before = reads();
    const routes = [
      ["cx", "gpt-6.2-sol-ultrafast", "2027-03-01T07:59:59Z"],
      ["codex", "gpt-6.2-sol-ultrafast", "2027-03-01T08:00:00Z"],
      ["cc", "claude-sonnet-5-5", "2026-10-06T23:59:59Z"],
      ["claude", "claude-sonnet-5-5", "2026-10-07T00:00:00Z"],
    ];
    const quotes = await Promise.all(Array.from({ length: 48 }, (_, index) => {
      const [provider, id, timestamp] = routes[index % routes.length];
      return getPricingForModel(provider, id, { recordProvenance: true, timestamp });
    }));
    expect(reads() - before).toBe(1);
    for (let index = 0; index < quotes.length; index += routes.length) {
      expect(quotes[index].service_tiers.ultrafast.input).toBe(6);
      expect(quotes[index + 1].service_tiers.ultrafast.input).toBe(12);
      expect(quotes[index + 2].cached).toBe(0.2);
      expect(quotes[index + 3].cached).toBe(0.1);
    }
    quotes[0].service_tiers.ultrafast.input = 99;
    expect(quotes[4].service_tiers.ultrafast.input).toBe(6);
    await updateSettings({ subscriptionApiEstimates: false });
    expect(await getPricingForModel("cc", routes[2][1], { recordProvenance: true, timestamp: routes[2][2] })).toBeNull();
  });

  it("discards a shared opt-in when the operator disables comparisons before quotes resolve", async () => {
    const { getPricingForModel } = await import("@/lib/db/repos/pricingRepo.js");
    const settings = await import("@/lib/db/repos/settingsRepo.js");
    await settings.updateSettings({ subscriptionApiEstimates: true });
    const read = settings.getSettings;
    const stale = vi.spyOn(settings, "getSettings").mockImplementationOnce(async () => {
      const prior = await read();
      await settings.updateSettings({ subscriptionApiEstimates: false });
      return prior;
    });
    try {
      const options = { recordProvenance: true, timestamp: "2026-12-22T18:00:00Z" };
      const [codex, claude, native] = await Promise.all([
        getPricingForModel("codex", "gpt-6.3-astra", options),
        getPricingForModel("claude", "claude-sonnet-5-6", options),
        getPricingForModel("anthropic", "claude-sonnet-5-6", options),
      ]);
      expect(codex).toBeNull();
      expect(claude).toBeNull();
      expect(native).toMatchObject({ input: 2, output: 10 });
    } finally {
      stale.mockRestore();
    }
  });

  it("keeps a delivered-tier override out of the API and purchased-credit comparisons", async () => {
    const { getAdapter } = await import("@/lib/db/driver.js");
    const { getCurrentUsagePricing } = await import("@/lib/db/repos/currentUsagePricingRepo.js");
    const { updatePricing } = await import("@/lib/db/repos/pricingRepo.js");
    const { updateSettings } = await import("@/lib/db/repos/settingsRepo.js");
    const now = new Date("2026-12-22T18:00:00Z");
    const id = "gpt-6.3-astra-fast";
    await updateSettings({ subscriptionApiEstimates: true });
    await updatePricing({ codex: { [id]: { service_tiers: { fast: { tier: { output: 0 } } } } } });
    const db = await getAdapter();
    const insert = (provider, model, tier) => db.run("INSERT INTO usageHistory(timestamp, provider, model, tokens) VALUES (?, ?, ?, ?)",
      [now.toISOString(), provider, model, JSON.stringify({ ...tokens, reasoning_tokens: 1_000_000, ...tier })]);
    insert("cx", id, { actualServiceTier: "priority" });
    insert("cx", id, { actualServiceTier: "default" });
    insert("cx", id, { requestedServiceTier: "fast" });
    insert("claude", "claude-sonnet-5-6", { actualServiceTier: "default" });

    // The delivered Fast row has $32 of input and no operator output charge,
    // while the public card still includes $120 for its reasoning tokens.
    expect(await getCurrentUsagePricing("all", { now })).toMatchObject({
      totalRequests: 4, totalCost: null, costCoverage: { totalCost: { knownCost: 120, unknownRequests: 1 } },
      apiEquivalent: { requests: 4, priced: 3, subtotal: 240 },
      purchasedCredits: { requests: 3, priced: 2, subtotal: 3600 },
    });
  });

  it("protects the comparison endpoint and rejects unknown periods", async () => {
    const { GET } = await import("../../src/app/api/usage/current-pricing/route.js");
    const request = new Request("http://localhost/api/usage/current-pricing?period=bad");
    isAuthenticated.mockResolvedValue(false);
    hasValidCliToken.mockResolvedValue(false);
    expect((await GET(request)).status).toBe(401);
    isAuthenticated.mockResolvedValue(true);
    expect((await GET(request)).status).toBe(400);
    const response = await GET(new Request("http://localhost/api/usage/current-pricing?period=all"));
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toMatchObject({ period: "all", totalRequests: 0, totalCost: 0 });
  });
});
