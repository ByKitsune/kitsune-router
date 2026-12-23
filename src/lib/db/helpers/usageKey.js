import { createHash } from "node:crypto";

export function maskApiKey(key) {
  if (!key || typeof key !== "string") return null;
  if (key.length === 1 || key === "***") return "***";
  return (key.length <= 8 ? key.charAt(0) : key.slice(0, 8)) + "***";
}

// Resolve the credential once, not at projection or report time. Rotation of
// the same key ID retains its history. A deleted/unregistered key must never
// merge with another one just because both masks start with the machine ID.
export function resolveUsageKey(db, key) {
  if (key == null || key === "") return { apiKeyId: null, apiKeyDigest: null, apiKeyMasked: null };
  if (typeof key !== "string") throw new TypeError("Invalid usage key");
  const apiKeyId = db.get("SELECT id FROM apiKeys WHERE key = ?", [key])?.id || null;
  return {
    apiKeyId,
    apiKeyDigest: apiKeyId ? null : createHash("sha256").update(key).digest("hex").slice(0, 32),
    apiKeyMasked: maskApiKey(key),
  };
}

export function usageKeyBucket(entry, model, provider) {
  // The unkeyed bucket is shared with the offline native projector. Keyed
  // identities must not collide with that sentinel, a digest or an imported
  // ID/model containing a delimiter.
  if (!entry.apiKeyId && !entry.apiKeyDigest) return `local-no-key|${model}|${provider || "unknown"}`;
  return JSON.stringify([entry.apiKeyId || null, entry.apiKeyDigest || null, model ?? "", provider || "unknown"]);
}
