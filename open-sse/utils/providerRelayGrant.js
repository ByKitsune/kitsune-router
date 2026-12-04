import { createECDH, createHash, createPrivateKey, sign } from "node:crypto";
import { getManagedRelayBearer, MANAGED_RELAY, ManagedRelayConfigurationError } from "../config/managedRelay.js";
import { getProviderRelayOrigins } from "../config/providerRelayOrigins.js";

// Use P-256 keys usable by standard WebCrypto on each supported edge runtime.
// The stored 32-byte scalar is private. Hosted code needs only these public coordinates.
function publicJwk(key) {
  const point = key.getPublicKey(undefined, "uncompressed");
  return {
    kty: "EC", crv: "P-256",
    x: point.subarray(1, 33).toString("base64url"),
    y: point.subarray(33).toString("base64url"),
  };
}

export function createProviderRelayIdentity() {
  const key = createECDH("prime256v1");
  key.generateKeys();
  // Old gateway processes accept only an unprefixed hex bearer. They must
  // reject this field on rollback rather than forward a private scalar.
  const token = "p256:" + key.getPrivateKey("hex").padStart(64, "0");
  const bearer = getManagedRelayBearer(token, "providers");
  const digest = createHash("sha256").update(bearer).digest("hex");
  return { token, digest, publicKey: publicJwk(key) };
}

export function createProviderRelayGrant(relay, origin, path, method) {
  // Extra origins are explicitly installed on this worker. Only exact origins
  // from the current application registry can receive a dynamic grant.
  if (relay.allowedOrigins?.includes(origin)) return null;
  if (!getProviderRelayOrigins().includes(origin)) throw new ManagedRelayConfigurationError("destination-not-allowed");
  const scalar = Buffer.from(relay.providerSeed, "hex");
  const key = createECDH("prime256v1");
  key.setPrivateKey(scalar);
  const privateKey = createPrivateKey({ format: "jwk", key: { ...publicJwk(key), d: scalar.toString("base64url") } });
  const expires = Math.floor(Date.now() / 1000) + MANAGED_RELAY.grantLifetimeSeconds;
  const content = Buffer.from(JSON.stringify([expires, method.toUpperCase(), origin, path]));
  const signature = sign("sha256", content, { key: privateKey, dsaEncoding: "ieee-p1363" });
  return expires + "." + signature.toString("hex");
}
