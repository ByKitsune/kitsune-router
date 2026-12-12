import path from "node:path";
import { DATA_DIR } from "../../dataDir.mjs";
import { readLegacyPricingRecords } from "../../modelCatalog/pricingObservationFiles.js";
import { getMetaSync, setMetaSync } from "./metaStore.js";

export const legacyPricingDirectory = path.join(DATA_DIR, "model-pricing-observations");
const IMPORTED = "catalogPricingObservationsImported";
const importedAdapters = new WeakSet();

export function insertObservation(db, { observedAt, digest, payload }) {
  db.run(`INSERT INTO catalogPricingObservations(observedAt, digest, payload) VALUES(?, ?, ?)
    ON CONFLICT(observedAt, digest) DO UPDATE SET payload = excluded.payload
    WHERE catalogPricingObservations.payload IS NULL AND excluded.payload IS NOT NULL`, [observedAt, digest, payload]);
}

export function hasImportedLegacy(db) {
  if (importedAdapters.has(db)) return true;
  if (getMetaSync(db, IMPORTED) !== "1") return false;
  importedAdapters.add(db);
  return true;
}

// Called after the backed-up schema upgrade. Leave the original files intact
// and stamp completion in the same transaction as their migrated rows.
export function migrateLegacyCatalogPricing(db) {
  if (hasImportedLegacy(db)) return;
  let unavailable = 0;
  db.transaction(() => {
    if (getMetaSync(db, IMPORTED) === "1") return;
    for (const record of readLegacyPricingRecords(legacyPricingDirectory)) {
      insertObservation(db, record);
      if (record.payload == null) unavailable++;
    }
    setMetaSync(db, IMPORTED, "1");
  });
  db.flushDurable?.();
  importedAdapters.add(db);
  if (unavailable) console.warn(`[modelCatalog] ${unavailable} legacy pricing observations could not be verified. Their timestamps remain unavailable.`);
}
