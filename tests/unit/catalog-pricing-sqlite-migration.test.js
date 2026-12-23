import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

let directory;
const DatabaseSync = (await import("bun:sqlite")).Database;
const model = "catalog-upgrade-fixture";
const at = day => `2030-01-${day}T00:00:00.000Z`;
const source = (day, hash = "a") => ({ url: "https://models.dev/api.json", verifiedAtUtc: at(day), sha256: hash.repeat(64) });
const catalog = input => ({ openrouter: { models: {
  [model]: { id: model, cost: { input, output: input * 2 }, modalities: { input: ["text"], output: ["text"] } },
} } });

beforeEach(() => {
  vi.resetModules();
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "kitsune-sqlite-pricing-"));
  vi.stubEnv("DATA_DIR", directory);
});

afterEach(async () => {
  const { closeDb } = await import("../../src/lib/db/driver.js");
  const { setModelsDevPricingObservationSource } = await import("../../open-sse/providers/metadata/modelsDevPricing.js");
  setModelsDevPricingObservationSource(null);
  await closeDb();
  vi.unstubAllEnvs();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe("SQLite catalog pricing upgrades", () => {
  it("backs up schema 5, imports the old observations, and preserves operator quotes and settled usage", async () => {
    const { SCHEMA_VERSION, TABLES, buildCreateTableSql } = await import("../../src/lib/db/schema.js");
    fs.mkdirSync(path.join(directory, "db"));
    const old = new DatabaseSync(path.join(directory, "db", "data.sqlite"));
    try {
      for (const [name, definition] of Object.entries(TABLES)) {
        if (name === "catalogPricingObservations") continue;
        old.exec(buildCreateTableSql(name, definition));
        for (const index of definition.indexes || []) {
          if (!index.includes("idx_uh_keyid_ts")) old.exec(index);
        }
      }
      old.exec("INSERT INTO _meta VALUES ('schemaVersion','3'),('backupSchemaVersion','5'),('appVersion','1.1.2')");
      old.prepare("INSERT INTO kv(scope,key,value) VALUES('pricing',?,?)").run("openrouter", JSON.stringify({ [model]: { input: 99 } }));
      old.prepare("INSERT INTO usageHistory(timestamp,provider,model,cost) VALUES(?,?,?,?)").run(at("01"), "openrouter", model, 0.125);
    } finally { old.close(); }
    const { createPricingObservationStore } = await import("../../src/lib/modelCatalog/pricingObservations.js");
    const legacy = createPricingObservationStore(path.join(directory, "model-pricing-observations"));
    legacy.publish(catalog(1), source("01"));
    const files = fs.readdirSync(legacy.directory);

    const { closeDb, getAdapter } = await import("../../src/lib/db/driver.js");
    const { installSqlitePricingObservationStore } = await import("../../src/lib/db/repos/catalogPricingRepo.js");
    const { getModelsDevPricingEstimate } = await import("../../open-sse/providers/metadata/modelsDevPricing.js");
    const { getPricingForModel } = await import("../../src/lib/db/repos/pricingRepo.js");
    const db = await getAdapter();
    const sqlite = installSqlitePricingObservationStore();
    const backup = fs.readdirSync(path.join(directory, "db", "backups"));
    expect(backup).toHaveLength(1);
    expect(backup[0]).toContain(`schema-5-to-${SCHEMA_VERSION}-`);
    expect(db.get("SELECT value FROM _meta WHERE key='backupSchemaVersion'").value).toBe(String(SCHEMA_VERSION));
    expect(db.get("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='index' AND name='idx_uh_keyid_ts'").n).toBe(1);
    const { latestVersion } = await import("../../src/lib/db/migrations/index.js");
    expect(db.get("SELECT value FROM _meta WHERE key='schemaVersion'").value).toBe(String(latestVersion()));
    expect(db.get("SELECT COUNT(*) as count FROM catalogPricingObservations").count).toBe(1);
    expect(fs.readdirSync(legacy.directory)).toEqual(files);

    await sqlite.publish(catalog(2), source("02", "b"));
    await sqlite.publish(catalog(2), source("02", "b"));
    expect(db.get("SELECT COUNT(*) as count FROM catalogPricingObservations").count).toBe(2);
    expect(getModelsDevPricingEstimate("openrouter", model, { timestamp: at("01") })).toMatchObject({ input: 1 });
    expect(getModelsDevPricingEstimate("openrouter", model, { timestamp: at("02") })).toMatchObject({ input: 2 });
    expect(await getPricingForModel("openrouter", model, { timestamp: at("02") })).toMatchObject({ input: 99, output: 4 });
    expect(db.get("SELECT cost FROM usageHistory").cost).toBe(0.125);

    await closeDb();
    const reopened = await getAdapter();
    expect(reopened.get("SELECT COUNT(*) as count FROM catalogPricingObservations").count).toBe(2);
    expect(getModelsDevPricingEstimate("openrouter", model, { timestamp: at("02") })).toMatchObject({ input: 2 });
  });

  it("keeps prices unknown at a damaged legacy timestamp and can publish a later verified quote", async () => {
    const { createPricingObservationStore } = await import("../../src/lib/modelCatalog/pricingObservations.js");
    const legacy = createPricingObservationStore(path.join(directory, "model-pricing-observations"));
    legacy.publish(catalog(1), source("01"));
    fs.writeFileSync(path.join(legacy.directory, `${Date.parse(at("02"))}-${"0".repeat(64)}.json`), "{}");
    const { getAdapter } = await import("../../src/lib/db/driver.js");
    const { installSqlitePricingObservationStore } = await import("../../src/lib/db/repos/catalogPricingRepo.js");
    const { getModelsDevPricingEstimate, getModelsDevPricingStatus } = await import("../../open-sse/providers/metadata/modelsDevPricing.js");
    const db = await getAdapter();
    const sqlite = installSqlitePricingObservationStore();
    expect(db.get("SELECT payload FROM catalogPricingObservations WHERE observedAt = ?", [Date.parse(at("02"))]).payload).toBeNull();
    expect(getModelsDevPricingEstimate("openrouter", model, { timestamp: at("01") })).toMatchObject({ input: 1 });
    expect(getModelsDevPricingStatus("openrouter", model, { timestamp: at("02") }).status).toBe("source-unavailable");
    await sqlite.publish(catalog(3), source("03", "c"));
    expect(getModelsDevPricingEstimate("openrouter", model, { timestamp: at("03") })).toMatchObject({ input: 3 });
  });

});
