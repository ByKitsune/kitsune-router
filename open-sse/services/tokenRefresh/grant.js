import { decodeJwt } from "jose";
import { getAccountRoutingPolicy, hasAccountProxyPolicy } from "../../utils/accountTransport.js";
import { CLAUDE_ACCESS, claudeAccessDetails } from "../claudeAccountPolicy.js";
import { MAX_DATE_MS, parseExpiresIn, parseOAuthTimeMs, parseTimeMs } from "./time.js";

export function validToken(value) {
  return typeof value === "string" && /^[\x21-\x7e]+$/.test(value);
}

// These native grant profiles rotate refresh proofs. Do not apply their
// accepted-POST replay fence to a renewable Google grant or a service token.
export function singleUseRefresh(provider) {
  return provider === "codex" || provider === "claude" || provider === "xai";
}

export function permitsRefresh(credentials, nowMs = Date.now()) {
  if (!credentials || credentials.providerAccessFailure
    || (credentials.claudeAccessFailure !== CLAUDE_ACCESS.refused && claudeAccessDetails(credentials.claudeAccessFailure))
    || credentials.isActive === false || credentials.testStatus === "needs_reauth"
    || credentials.testStatus === "restricted" || /^(?:api_?key|access_token)$/i.test(credentials.authType)) return false;
  // A refresh proof has its own lifetime. Its expiry neither invalidates an
  // unexpired bearer nor establishes an account restriction.
  const end = parseTimeMs(credentials.providerSpecificData?.refreshTokenExpiresAt);
  return end === null || end > nowMs;
}

// An explicitly resolved route belongs to this attempt. Direct engine callers
// may instead carry the selection on their credentials; an unresolved pool ID
// must still reach proxyAwareFetch so it cannot silently become direct traffic.
export function refreshPolicy(credentials, proxyOptions) {
  const data = credentials?.providerSpecificData;
  if (!data) return proxyOptions ?? null;
  const selected = getAccountRoutingPolicy(credentials);
  if (!hasAccountProxyPolicy(selected)) return proxyOptions ?? null;
  if (proxyOptions == null) return selected;
  const resolved = getAccountRoutingPolicy(null, proxyOptions);
  if (!hasAccountProxyPolicy(resolved) || (selected.strictProxy && !resolved.strictProxy)
    || (selected.proxyPoolId && resolved.proxyPoolId && selected.proxyPoolId !== resolved.proxyPoolId)) {
    throw new Error("[ProxyFetch] Credential refresh policy changed; direct egress is disabled");
  }
  return proxyOptions;
}

// The access JWT's exp is a conservative scheduling bound only. Never use
// decoded claims to establish identity, entitlement, or a successful renewal.
export function codexAccessExpiryMs(accessToken) {
  if (typeof accessToken !== "string" || !accessToken.includes(".")) return null;
  try {
    const { exp } = decodeJwt(accessToken);
    return Number.isFinite(exp) && exp > 0 && exp <= MAX_DATE_MS / 1000 ? Math.trunc(exp * 1000) : null;
  } catch {
    return null; // Opaque bearers need not be JWTs.
  }
}

export function refreshedExpiry(grant, nowMs = Date.now(), upperBoundMs = null) {
  const seconds = parseExpiresIn(grant.expiresIn, nowMs);
  const end = Math.min(parseOAuthTimeMs(grant.expiresAt) ?? Infinity, upperBoundMs ?? Infinity,
    seconds === null ? Infinity : nowMs + Math.round(seconds * 1000));
  if (!Number.isFinite(end)) return { expiresAt: null, expiresIn: null };
  return { expiresAt: new Date(end).toISOString(), expiresIn: end > nowMs ? (end - nowMs) / 1000 : null };
}

export function refreshTokenDeadline(tokens, issuedMs) {
  return refreshedExpiry({
    expiresIn: tokens.refresh_token_expires_in, expiresAt: tokens.refresh_token_expires_at,
  }, issuedMs).expiresAt;
}
