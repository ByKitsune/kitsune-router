import {
  getRefreshLeadMs,
  isUnrecoverableRefreshError,
  refreshTokenByProvider,
  TOKEN_EXPIRY_BUFFER_MS,
} from "./tokenRefresh.js";
import { PROVIDER_OAUTH } from "../providers/index.js";
import { createRefreshOperation, getGrantTime, getRefreshProxyKey, MAX_DEDUP_CACHE_SIZE, waitForRefresh } from "./tokenRefresh/dedup.js";
import { permitsRefresh, refreshedExpiry, refreshPolicy, validToken } from "./tokenRefresh/grant.js";
import { parseExpiresIn, parseTimeMs } from "./tokenRefresh/time.js";
import { requiresOfficialAgent } from "./antigravityAccess.js";
import { setBounded } from "../utils/boundedCache.js";
import { kiroGrantBinding } from "./tokenRefresh/kiroBinding.js";
import { createHash } from "node:crypto";

export { parseTimeMs };

// The age ceiling is independent of the short access-token expiry lead.
export const CODEX_MAX_REFRESH_AGE_MS = PROVIDER_OAUTH["codex"]?.maxRefreshAgeMs;

const refreshLocks = new Map();
const grantOwners = new WeakMap();
const cappedRenewals = new Map();
const anonymousCredentialIds = new WeakMap();
let nextAnonymousCredentialId = 0;

export function getCredentialExpiryMs(credentials) {
  const absolute = parseTimeMs(credentials?.expiresAt) ?? parseTimeMs(credentials?.tokenExpiresAt);
  if (absolute !== null) return absolute;
  // A relative lifetime alone must not slide forward on every lookup.
  const issued = getCredentialLastRefreshMs(credentials);
  if (issued === null) return null;
  const lifetime = parseExpiresIn(credentials?.expiresIn, issued);
  return lifetime === null ? null : issued + Math.round(lifetime * 1000);
}

export function getCredentialLastRefreshMs(credentials) {
  return parseTimeMs(credentials?.lastRefreshAt) ?? parseTimeMs(credentials?.lastRefresh) ?? parseTimeMs(credentials?.last_refresh)
    ?? parseTimeMs(credentials?.providerSpecificData?.lastRefreshAt) ?? parseTimeMs(credentials?.providerSpecificData?.last_refresh);
}

export function isCodexRefreshStale(credentials, nowMs = Date.now(), maxAgeMs = CODEX_MAX_REFRESH_AGE_MS) {
  const lastRefreshMs = getCredentialLastRefreshMs(credentials);
  return lastRefreshMs === null || nowMs - lastRefreshMs >= maxAgeMs;
}

export function shouldRefreshCredentials(provider, credentials, nowMs = Date.now(), minimumLeadMs = 0) {
  if (!permitsRefresh(credentials, nowMs) || requiresOfficialAgent(provider)) return false;
  if ((provider === "codex" || provider === "claude") && !validToken(credentials.refreshToken)) return false;

  const expiresAtMs = getCredentialExpiryMs(credentials);
  if (expiresAtMs !== null) {
    let lead = Math.max(minimumLeadMs, getRefreshLeadMs(provider));
    // A provider can issue a grant shorter than its ordinary early-renewal
    // window. Do not rotate that fresh token again on every request or tick.
    const issued = getCredentialLastRefreshMs(credentials);
    if (issued !== null && issued <= nowMs && expiresAtMs > issued) {
      lead = Math.min(lead, (expiresAtMs - issued) / 2);
    }
    if (expiresAtMs <= nowMs || expiresAtMs - nowMs < lead) return !renewalDeferred(provider, credentials, nowMs);
  }

  // Proactive stale refresh for providers declaring oauth.maxRefreshAgeMs (e.g. codex)
  const maxAgeMs = PROVIDER_OAUTH[provider]?.maxRefreshAgeMs;
  return !!maxAgeMs && validToken(credentials.refreshToken) && isCodexRefreshStale(credentials, nowMs, maxAgeMs)
    && !renewalDeferred(provider, credentials, nowMs);
}

// A provider can rotate both strings without moving an absolute session cap.
// Suppress only proactive work on this exact grant. Never fabricate a longer
// expiry, suppress a forced challenge, or carry the pause to a different login.
function renewalKey(provider, credentials) {
  return createHash("sha256").update(JSON.stringify([
    provider, credentials.connectionId || credentials.id, credentials.accessToken, credentials.refreshToken,
    credentials.credentialEpoch ?? credentials._connection?.credentialEpoch,
  ])).digest("hex");
}

function renewalDeferred(provider, credentials, nowMs) {
  if (!cappedRenewals.size) return false;
  const key = renewalKey(provider, credentials);
  const until = cappedRenewals.get(key);
  if (until > nowMs) return true;
  if (until != null) cappedRenewals.delete(key);
  return false;
}

export function mergeProviderSpecificData(existing, next) {
  if (!next || typeof next !== "object") return existing;
  return {
    ...(existing || {}),
    ...next,
  };
}

export function mergeRefreshedCredentials(provider, currentCredentials, refreshedCredentials, nowMs = getGrantTime(refreshedCredentials)) {
  if (!refreshedCredentials) return null;
  if (isUnrecoverableRefreshError(refreshedCredentials)) return refreshedCredentials;

  if (refreshedCredentials.error || refreshedCredentials.providerAccessFailure || refreshedCredentials.claudeAccessFailure
    || (refreshedCredentials.refreshToken != null && !validToken(refreshedCredentials.refreshToken))) return null;

  const next = {};
  const sameAccess = refreshedCredentials.accessToken === currentCredentials?.accessToken;
  const rotated = refreshedCredentials.refreshToken && refreshedCredentials.refreshToken !== currentCredentials?.refreshToken;
  if (validToken(refreshedCredentials.accessToken) && (!sameAccess || rotated)) {
    next.accessToken = refreshedCredentials.accessToken;
    const refreshToken = refreshedCredentials.refreshToken ?? currentCredentials?.refreshToken;
    if (validToken(refreshToken)) next.refreshToken = refreshToken;
    const idToken = refreshedCredentials.idToken ?? currentCredentials?.idToken;
    if (validToken(idToken)) next.idToken = idToken;
    const issued = parseTimeMs(refreshedCredentials.lastRefreshAt) ?? nowMs;
    next.lastRefreshAt = new Date(issued).toISOString();
    Object.assign(next, refreshedExpiry(refreshedCredentials, issued, sameAccess ? getCredentialExpiryMs(currentCredentials) : null));
    if (currentCredentials?.tokenExpiresAt != null) next.tokenExpiresAt = null;
  }
  if (validToken(refreshedCredentials.apiKey)) next.apiKey = refreshedCredentials.apiKey;
  if (validToken(refreshedCredentials.token)) next.token = refreshedCredentials.token;
  if (validToken(refreshedCredentials.copilotToken)) next.copilotToken = refreshedCredentials.copilotToken;
  // A service-token exchange can echo the unchanged GitHub grant. It must
  // not mark OAuth refreshed, clear its deadline, or revive a denied token.
  if (!next.accessToken && !next.apiKey && !next.token && !next.copilotToken) return null;

  if (refreshedCredentials.projectId) next.projectId = refreshedCredentials.projectId;

  if (refreshedCredentials.providerSpecificData) {
    next.providerSpecificData = mergeProviderSpecificData(
      currentCredentials?.providerSpecificData,
      refreshedCredentials.providerSpecificData
    );
  }

  if (next.copilotToken && refreshedCredentials.copilotTokenExpiresAt) {
    next.copilotTokenExpiresAt = refreshedCredentials.copilotTokenExpiresAt;
  }
  if (provider === "claude" && next.providerSpecificData?.refreshTokenExpiresAt) {
    const previous = parseTimeMs(currentCredentials?.providerSpecificData?.refreshTokenExpiresAt);
    const deadline = parseTimeMs(next.providerSpecificData.refreshTokenExpiresAt);
    if (previous !== null && (deadline === null || previous < deadline)) {
      next.providerSpecificData.refreshTokenExpiresAt = currentCredentials.providerSpecificData.refreshTokenExpiresAt;
    }
  }

  return next;
}

function getRefreshLockKey(provider, credentials) {
  const stableId = credentials?.connectionId || credentials?.id;
  // A connection ID can survive an operator replacement or a full reload.
  // Neither that ID alone nor cosmetic account fields identify a live grant.
  const proof = credentials?.refreshToken || credentials?.accessToken || credentials?.apiKey || credentials?.token;
  if (typeof proof === "string" && proof) {
    return JSON.stringify([provider, "proof", stableId || null, createHash("sha256").update(proof).digest("hex")]);
  }
  if (stableId) return JSON.stringify([provider, "connection", stableId]);
  if (credentials && typeof credentials === "object") {
    if (!anonymousCredentialIds.has(credentials)) anonymousCredentialIds.set(credentials, ++nextAnonymousCredentialId);
    return JSON.stringify([provider, "anonymous", anonymousCredentialIds.get(credentials)]);
  }
  return JSON.stringify([provider, "anonymous", ++nextAnonymousCredentialId]);
}

export async function withCredentialRefreshLock(provider, credentials, refreshFn, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  const key = getRefreshLockKey(provider, credentials);
  const policy = getRefreshProxyKey(refreshPolicy(credentials, proxyOptions));
  const existing = refreshLocks.get(key);
  const registration = provider === "kiro" ? kiroGrantBinding(credentials?.providerSpecificData) : null;
  if (existing && existing.registration !== registration) {
    throw Object.assign(new Error("Credential registration changed during renewal"), { code: "STALE_CONNECTION_WRITE" });
  }
  // A second route can neither inherit the first route's bearer nor issue
  // another simultaneous grant against the same potentially single-use proof.
  if (existing && existing.policy !== policy) {
    throw new Error("[ProxyFetch] Credential renewal already in progress on a different route");
  }
  if (existing && !existing.controller.signal.aborted) return waitForRefresh(existing, signal);
  if (!existing && refreshLocks.size >= MAX_DEDUP_CACHE_SIZE) {
    throw Object.assign(new Error("Credential refresh capacity exhausted; retry after an active refresh completes"), {
      code: "CREDENTIAL_REFRESH_CAPACITY_EXCEEDED",
    });
  }

  const operation = createRefreshOperation(refreshFn, { retainGrant: true });
  operation.policy = policy;
  operation.registration = registration;
  const cleanup = () => {
    if (refreshLocks.get(key) === operation) refreshLocks.delete(key);
  };
  operation.promise.then(cleanup, cleanup);

  refreshLocks.set(key, operation);
  return waitForRefresh(operation, signal);
}

export async function refreshProviderCredentials(provider, credentials, log, proxyOptions = null, signal = null) {
  signal?.throwIfAborted();
  if (!permitsRefresh(credentials) || requiresOfficialAgent(provider)) return null;

  // Share the provider grant, not the first subscriber's ID token or settings.
  const policy = refreshPolicy(credentials, proxyOptions);
  const grant = await withCredentialRefreshLock(provider, credentials,
    refreshSignal => refreshTokenByProvider(provider, credentials, log, policy, refreshSignal), policy, signal);
  if (!grant) return null;

  // The proof cache may outlive an import or a disable/re-enable cycle. An
  // already-acquired grant cannot be published into a new registration.
  const fence = credentials._writeFence ?? credentials._healthWriteFence;
  if (fence) {
    const registration = JSON.stringify([credentials.connectionId || credentials.id, fence.importRevision, fence.connection.credentialEpoch]);
    const owner = grantOwners.get(grant);
    if (owner && owner !== registration) {
      throw Object.assign(new Error("Credential registration changed during renewal"), { code: "STALE_CONNECTION_WRITE" });
    }
    grantOwners.set(grant, registration);
  }

  const issued = getGrantTime(grant);
  const result = mergeRefreshedCredentials(provider, credentials, grant, issued);
  if (!grant.accessToken) return result;
  const previous = getCredentialExpiryMs(credentials);
  const deadline = result ? getCredentialExpiryMs(result) : previous;
  const expiredOnArrival = deadline !== null && deadline <= issued;
  if (!result || expiredOnArrival || (deadline !== null && deadline === previous)) {
    // An already-expired response must not start a tight loop, but is never
    // valid for dispatch. Live tokens are always eligible at their actual end.
    const maxDelay = result && !expiredOnArrival ? PROVIDER_OAUTH[provider]?.maxRefreshAgeMs : null;
    const until = Math.min(expiredOnArrival ? Infinity : deadline ?? Infinity, issued + (maxDelay ?? TOKEN_EXPIRY_BUFFER_MS));
    const current = result ? { ...credentials, ...result } : credentials;
    setBounded(cappedRenewals, renewalKey(provider, current), until, MAX_DEDUP_CACHE_SIZE);
  }
  return result;
}
