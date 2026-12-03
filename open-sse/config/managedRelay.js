export const MANAGED_RELAY = Object.freeze({
  authHeader: "x-kitsune-router-relay-token",
  healthHeader: "x-kitsune-router-relay-health",
  failureHeader: "x-kitsune-router-relay-error",
  targetHeader: "x-relay-target",
  pathHeader: "x-relay-path",
  descriptorPrefix: "#kitsune-relay-v1=",
  requestMaxBytes: 32 * 1024 * 1024,
  timeoutMs: 300_000,
});

const tokenPattern = /^[\da-f]{64}$/;

// Existing routing snapshots copy the relay URL as one value. Keep its auth
// bound to that snapshot, and strip the private fragment before any fetch.
export function withManagedRelayToken(url, token) {
  const relay = new URL(url);
  if (relay.protocol !== "https:" || relay.username || relay.password || !tokenPattern.test(token)) {
    throw new TypeError("Invalid managed relay configuration");
  }
  relay.hash = MANAGED_RELAY.descriptorPrefix + token;
  return relay.href;
}

export function unwrapManagedRelay(url) {
  const relay = new URL(url);
  if (!relay.hash.startsWith(MANAGED_RELAY.descriptorPrefix)) return { url, token: null };
  const token = relay.hash.slice(MANAGED_RELAY.descriptorPrefix.length);
  if (relay.protocol !== "https:" || relay.username || relay.password || !tokenPattern.test(token)) {
    throw new TypeError("Invalid managed relay configuration");
  }
  relay.hash = "";
  return { url: relay.href, token };
}
