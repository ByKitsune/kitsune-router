import { randomUUID } from "node:crypto";
import { getAdapter } from "../driver.js";
import { getMeta, setMetaSync } from "../helpers/metaStore.js";

const EPOCH_KEY = "dashboardSessionEpoch";
const REVOCATION_SCOPE = "dashboardSessionRevocations";

export function getDashboardSessionEpoch() {
  return getMeta(EPOCH_KEY, "0");
}

// Call inside the transaction that changes the credentials or login policy.
export function rotateDashboardSessionEpoch(db) {
  setMetaSync(db, EPOCH_KEY, randomUUID());
  db.run("DELETE FROM kv WHERE scope = ?", [REVOCATION_SCOPE]);
}

export async function isDashboardSessionCurrent(epoch, fingerprint) {
  const db = await getAdapter();
  const current = db.get(`SELECT
    COALESCE((SELECT value FROM _meta WHERE key = ?), '0') AS epoch,
    EXISTS(SELECT 1 FROM kv WHERE scope = ? AND key = ?) AS revoked`,
  [EPOCH_KEY, REVOCATION_SCOPE, fingerprint]);
  return current.epoch === epoch && !current.revoked;
}

export async function revokeDashboardSessionFingerprint(fingerprint, expiresAt) {
  const db = await getAdapter();
  db.transaction(() => {
    db.run("DELETE FROM kv WHERE scope = ? AND CAST(value AS INTEGER) <= ?", [REVOCATION_SCOPE, Math.floor(Date.now() / 1000)]);
    db.run("INSERT OR IGNORE INTO kv(scope, key, value) VALUES(?, ?, ?)", [REVOCATION_SCOPE, fingerprint, String(expiresAt)]);
  });
}
