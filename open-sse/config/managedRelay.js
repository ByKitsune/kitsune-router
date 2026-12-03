import { createHash } from "node:crypto";
import { isRelayOrigin } from "./relayOrigin.js";

export const MANAGED_RELAY = Object.freeze({
  authHeader: "x-kitsune-router-relay-token",
  healthHeader: "x-kitsune-router-relay-health",
  failureHeader: "x-kitsune-router-relay-error",
  grantHeader: "x-kitsune-router-relay-grant",
  providersDescriptorPrefix: "#kitsune-relay-v2=",
  grantLifetimeSeconds: 60,
  targetHeader: "x-relay-target",
  pathHeader: "x-relay-path",
  descriptorPrefix: "#kitsune-relay-v1=",
  requestMaxBytes: 32 * 1024 * 1024,
  timeoutMs: 300_000,
});

const rejectionMessages = Object.freeze({
  "relay-authentication": "Managed relay authentication failed. Check that the proxy pool uses the credentials for this relay deployment.",
  "destination-not-allowed": "Managed relay denied the provider origin. Check Allowed HTTPS Origins for this relay deployment.",
});

export class ManagedRelayConfigurationError extends Error {
  constructor(reason) {
    const publicMessage = Object.hasOwn(rejectionMessages, reason)
      ? rejectionMessages[reason] : "Managed relay configuration failed.";
    super(`[ProxyFetch] ${publicMessage}`);
    this.publicMessage = publicMessage;
  }
}

// Private transport provenance for diagnostics. No response header or body is changed.
export const unmarkedManagedRelayDenials = new WeakSet();

const tokenPattern = /^[\da-f]{64}$/;
const providerTokenPattern = /^p256:[\da-f]{64}$/;

export function getManagedRelayBearer(token, originMode) {
  const providers = originMode === "providers";
  if (typeof token !== "string" || !(providers ? providerTokenPattern : tokenPattern).test(token)) throw invalidDescriptor();
  return providers ? createHash("sha256").update("kitsune-relay-v2/bearer:").update(token).digest("hex") : token;
}

function validOrigin(origin) {
  return typeof origin === "string" && origin.length <= 253 && isRelayOrigin(origin) && new URL(origin).origin === origin;
}

function validOrigins(value) {
  return Array.isArray(value) && value.length <= 32 && value.every(validOrigin);
}

function invalidDescriptor() {
  return new TypeError("Invalid managed relay configuration");
}

// A private fragment keeps the policy and credentials bound to the same
// routing snapshot. Only the fragment-free URL reaches the HTTPS transport.
export function withManagedRelayToken(url, token, { originMode, allowedOrigins } = {}) {
  const relay = new URL(url);
  const providers = originMode === "providers";
  if (relay.protocol !== "https:" || relay.username || relay.password || typeof token !== "string"
      || !(providers ? providerTokenPattern : tokenPattern).test(token)
      || (originMode != null && !providers && originMode !== "manual")) throw invalidDescriptor();
  let origins = "";
  if (allowedOrigins !== undefined) {
    if (!Array.isArray(allowedOrigins) || allowedOrigins.length > 32) throw invalidDescriptor();
    // The old worker matched exact strings and could store unusable entries
    // such as wildcards. Retain its still-valid exact destinations only. An
    // empty list stays deny-all. V2 records and incoming descriptors are strict.
    const usable = providers ? allowedOrigins : allowedOrigins.filter(validOrigin);
    if (!validOrigins(usable)) throw invalidDescriptor();
    origins = "." + Buffer.from(JSON.stringify(usable)).toString("base64url");
  }
  const prefix = providers ? MANAGED_RELAY.providersDescriptorPrefix : MANAGED_RELAY.descriptorPrefix;
  relay.hash = prefix + token + origins;
  return relay.href;
}

export function unwrapManagedRelay(url) {
  const relay = new URL(url);
  const fragment = relay.hash;
  if (!fragment.startsWith("#kitsune-relay-")) return { url, token: null };
  const providers = fragment.startsWith(MANAGED_RELAY.providersDescriptorPrefix);
  const prefix = providers ? MANAGED_RELAY.providersDescriptorPrefix : MANAGED_RELAY.descriptorPrefix;
  if (!fragment.startsWith(prefix) || fragment.length > 16_384 || relay.protocol !== "https:" || relay.username || relay.password) {
    throw invalidDescriptor();
  }
  const [secret, origins, ...unexpected] = fragment.slice(prefix.length).split(".");
  if (!(providers ? providerTokenPattern : tokenPattern).test(secret) || unexpected.length) throw invalidDescriptor();
  relay.hash = "";
  const result = { url: relay.href, token: providers ? getManagedRelayBearer(secret, "providers") : secret };
  if (providers) result.providerSeed = secret.slice("p256:".length);
  if (origins !== undefined) {
    if (!/^[a-zA-Z0-9_-]+$/.test(origins)) throw invalidDescriptor();
    let decoded;
    try {
      decoded = JSON.parse(Buffer.from(origins, "base64url").toString("utf8"));
    } catch { throw invalidDescriptor(); }
    if (!validOrigins(decoded)) throw invalidDescriptor();
    result.allowedOrigins = decoded;
  }
  return result;
}
