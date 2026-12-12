import { getAdapter, getAdapterSync } from "../driver.js";
import { hasImportedLegacy, insertObservation, legacyPricingDirectory } from "../helpers/catalogPricingImport.js";
import { parsePricingTimestamp } from "../../../../open-sse/config/timeOfUsePricing.js";
import {
  createModelsDevPricingObservation, setModelsDevPricingObservationSource, validateModelsDevPricingObservation,
} from "../../../../open-sse/providers/metadata/modelsDevPricing.js";
import { createPricingObservationStore } from "../../modelCatalog/pricingObservations.js";
import { decodeStoredPricingObservation, MAX_OBSERVATION_BYTES, observationDigest } from "../../modelCatalog/pricingObservationFiles.js";

const decoded = new WeakMap();

function readPricingObservations(db, { timestamp } = {}) {
  const at = timestamp == null ? 8640000000000000 : parsePricingTimestamp(timestamp)?.getTime();
  if (!Number.isFinite(at)) throw new Error("Invalid observation lookup timestamp");
  const rows = db.all(`SELECT observedAt, digest, payload IS NOT NULL AS readable
    FROM catalogPricingObservations WHERE observedAt = (
      SELECT MAX(observedAt) FROM catalogPricingObservations WHERE observedAt <= ?
    ) ORDER BY digest LIMIT 2`, [at]);
  if (rows.length > 1) throw new Error("Conflicting pricing observations at the same instant");
  const row = rows[0];
  if (!row) return [];
  if (!row.readable) throw new Error("Pricing observation is unavailable");
  const cached = decoded.get(db);
  if (cached?.observedAt === row.observedAt && cached.digest === row.digest) return cached.observations;
  const stored = db.get("SELECT payload FROM catalogPricingObservations WHERE observedAt = ? AND digest = ?", [row.observedAt, row.digest]);
  const observations = [decodeStoredPricingObservation(stored?.payload, row.observedAt, row.digest)];
  decoded.set(db, { ...row, observations });
  return observations;
}

// Catalog publication owns SQLite. The legacy reader still serves during
// startup and if an unreadable legacy directory delayed the import.
export function installSqlitePricingObservationStore() {
  const legacy = createPricingObservationStore(legacyPricingDirectory);
  const readLegacy = options => legacy.read({ ...options, latestOnly: true });
  setModelsDevPricingObservationSource(options => {
    let db;
    try { db = getAdapterSync(); } catch { return readLegacy(options); }
    const observations = readPricingObservations(db, options);
    return hasImportedLegacy(db) ? observations : [...observations, ...readLegacy(options)];
  });
  return {
    async publish(catalog, source, signal) {
      const observation = validateModelsDevPricingObservation(createModelsDevPricingObservation(catalog, source));
      const payload = JSON.stringify(observation);
      if (Buffer.byteLength(payload) > MAX_OBSERVATION_BYTES) throw new Error("Pricing observation is too large");
      const db = await getAdapter();
      signal?.throwIfAborted();
      insertObservation(db, { observedAt: Date.parse(observation.source.verifiedAtUtc), digest: observationDigest(payload), payload });
      db.flushDurable?.();
      return observation;
    },
  };
}
