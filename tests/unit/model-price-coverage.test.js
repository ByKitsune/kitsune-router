import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyModelPricing } from "../../scripts/model-pricing-coverage.mjs";
import { loadPublisherPricingReferences } from "../../scripts/model-pricing-publishers.mjs";
import { providerEntries } from "../../scripts/registry-inventory-entries.mjs";

const publisherFact = (kind = "metered", currency = "USD") => ({
  sources: ["https://inference.example.test/pricing"], billing: { kind, currency },
});
let directory;
afterEach(() => { if (directory) rmSync(directory, { recursive: true, force: true }); directory = undefined; });

describe("registry-wide pricing coverage", () => {
  it("separates verified required components from a numeric reference", () => {
    const chat = { serviceKind: "llm", reviewed: publisherFact() };
    expect(classifyModelPricing({ ...chat, price: { input: 0, output: 2 } })).toMatchObject({ coverage: "complete-verified" });
    expect(classifyModelPricing({ ...chat, price: { input: 0, output: null } })).toMatchObject({ coverage: "partial-verified" });
    expect(classifyModelPricing({ ...chat, price: { input: 0, output: 2 }, reviewed: publisherFact("metered", "CNY") })).toMatchObject({
      coverage: "reference-only", coverageReason: "different-currency-quote",
    });
    expect(classifyModelPricing({ serviceKind: "embedding", reviewed: publisherFact(), price: { input: 0.05, output: null } })).toMatchObject({
      coverage: "complete-verified", requiredRates: ["input"], evidence: ["https://inference.example.test/pricing"],
    });
  });

  it("keeps plan credits, native image units and text estimates distinct", () => {
    const price = { input: 1, output: 3 };
    expect(classifyModelPricing({ serviceKind: "llm", price, reviewed: publisherFact("subscription-credits") }).coverage).toBe("subscription-or-account");
    expect(classifyModelPricing({ serviceKind: "image", price, reviewed: publisherFact() })).toMatchObject({ coverage: "non-token-or-specialized", requiredRates: [] });
    expect(classifyModelPricing({ serviceKind: "llm", price: { ...price, provenance: { kind: "models-dev-catalog-estimate" } } })).toMatchObject({
      coverage: "reference-only", coverageReason: "dated-exact-product-catalog-estimate",
    });
    expect(classifyModelPricing({ serviceKind: "llm", price, reviewed: publisherFact("enterprise-quote") })).toMatchObject({ coverage: "unknown" });
    expect(classifyModelPricing({ serviceKind: "llm", publisher: { url: "https://example.test/catalog" } })).toMatchObject({
      coverage: "reference-only", evidence: ["https://example.test/catalog"],
    });
  });

  it("merges repeated provider-model-service declarations and retains nested adapters", () => {
    const rows = [...providerEntries({ id: "pricing-fixture",
      models: [{ id: "embedding-shared", kind: "embedding", name: "Primary" }, { id: "fixture-chat" }],
      embeddingConfig: { models: [{ id: "embedding-shared", name: "Nested" }, { id: "embedding-nested" }] },
      fetchConfig: { baseUrl: "https://example.test/fetch" },
    })];
    expect(rows.map(row => [row.model.id, row.kind, row.role])).toEqual([
      ["embedding-shared", "embedding", "model"], ["fixture-chat", "llm", "model"],
      ["embedding-nested", "embedding", "model"], ["fetch", "webFetch", "service"],
    ]);
    expect(rows[0]).toMatchObject({ model: { name: "Primary" }, sources: ["models", "embeddingConfig.models"] });
  });

  it("rejects publisher snapshots with mismatched pinned bytes", () => {
    directory = mkdtempSync(join(tmpdir(), "pricing-publisher-fixture-"));
    writeFileSync(join(directory, "openrouter.capture"), JSON.stringify({ data: [] }));
    expect(() => loadPublisherPricingReferences(directory, "2026-12-12T06:46:00Z")).toThrow(/pinned bytes for openrouter/);
  });
});
