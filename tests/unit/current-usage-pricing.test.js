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
