import {
  getRefreshLeadMs,
  isUnrecoverableRefreshError,
  refreshTokenByProvider,
} from "./tokenRefresh.js";
import { PROVIDER_OAUTH } from "../providers/index.js";
import { createRefreshOperation, getGrantTime, getRefreshProxyKey, MAX_DEDUP_CACHE_SIZE, waitForRefresh } from "./tokenRefresh/dedup.js";
import { parseExpiresIn, parseTimeMs, permitsRefresh, refreshedExpiry, refreshPolicy, validToken } from "./tokenRefresh/grant.js";
import { requiresOfficialAgent } from "./antigravityAccess.js";
import { savedClaudeAccessRestriction } from "./claudeAccountPolicy.js";
import { kiroGrantBinding } from "./tokenRefresh/kiroBinding.js";
import { createHash } from "node:crypto";

export { parseTimeMs };

// The age ceiling is independent of the short access-token expiry lead.
export const CODEX_MAX_REFRESH_AGE_MS = PROVIDER_OAUTH["codex"]?.maxRefreshAgeMs;

const refreshLocks = new Map();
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
  return parseTimeMs(credentials?.lastRefreshAt) ?? parseTimeMs(credentials?.lastRefresh)
    ?? parseTimeMs(credentials?.providerSpecificData?.lastRefreshAt);
}

export function isCodexRefreshStale(credentials, nowMs = Date.now(), maxAgeMs = CODEX_MAX_REFRESH_AGE_MS) {
  const lastRefreshMs = getCredentialLastRefreshMs(credentials);
  return lastRefreshMs === null || nowMs - lastRefreshMs >= maxAgeMs;
}

export function shouldRefreshCredentials(provider, credentials, nowMs = Date.now(), minimumLeadMs = 0) {
  if (!permitsRefresh(credentials) || requiresOfficialAgent(provider) || savedClaudeAccessRestriction(credentials)) return false;

  const expiresAtMs = getCredentialExpiryMs(credentials);
  if (expiresAtMs !== null) {
    let lead = Math.max(minimumLeadMs, getRefreshLeadMs(provider));
    // A provider can issue a grant shorter than its ordinary early-renewal
    // window. Do not rotate that fresh token again on every request or tick.
    const issued = getCredentialLastRefreshMs(credentials);
    if (issued !== null && issued <= nowMs && expiresAtMs > issued && expiresAtMs - issued <= lead) {
      lead = (expiresAtMs - issued) / 2;
    }
    if (expiresAtMs - nowMs < lead) return true;
  }

  // Proactive stale refresh for providers declaring oauth.maxRefreshAgeMs (e.g. codex)
  const maxAgeMs = PROVIDER_OAUTH[provider]?.maxRefreshAgeMs;
  if (maxAgeMs && validToken(credentials.refreshToken) && isCodexRefreshStale(credentials, nowMs, maxAgeMs)) {
    return true;
  }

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

  const next = {};
  const nowIso = new Date(nowMs).toISOString();

  if (refreshedCredentials.accessToken) next.accessToken = refreshedCredentials.accessToken;
  if (refreshedCredentials.apiKey) next.apiKey = refreshedCredentials.apiKey;
  if (refreshedCredentials.token) next.token = refreshedCredentials.token;

  const refreshToken = refreshedCredentials.refreshToken ?? currentCredentials?.refreshToken;
  if (refreshToken) next.refreshToken = refreshToken;

  const idToken = refreshedCredentials.idToken ?? currentCredentials?.idToken;
  if (idToken) next.idToken = idToken;

  if (next.accessToken || refreshedCredentials.expiresIn != null || refreshedCredentials.expiresAt != null) {
    Object.assign(next, refreshedExpiry(refreshedCredentials, nowMs));
    if (currentCredentials?.tokenExpiresAt != null) next.tokenExpiresAt = null;
  }

  if (refreshedCredentials.projectId) next.projectId = refreshedCredentials.projectId;

  if (refreshedCredentials.providerSpecificData) {
    next.providerSpecificData = mergeProviderSpecificData(
      currentCredentials?.providerSpecificData,
      refreshedCredentials.providerSpecificData
    );
  }

  if (refreshedCredentials.copilotToken) next.copilotToken = refreshedCredentials.copilotToken;
  if (refreshedCredentials.copilotTokenExpiresAt) {
    next.copilotTokenExpiresAt = refreshedCredentials.copilotTokenExpiresAt;
  }

  // trackRefreshAt providers (e.g. codex) always stamp lastRefreshAt for staleness tracking
  if (
    PROVIDER_OAUTH[provider]?.trackRefreshAt ||
    next.accessToken ||
    next.apiKey ||
    next.token ||
    next.refreshToken ||
    next.copilotToken
  ) {
    const refreshedAt = parseTimeMs(refreshedCredentials.lastRefreshAt);
    next.lastRefreshAt = refreshedAt === null ? nowIso : new Date(refreshedAt).toISOString();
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
  if (!permitsRefresh(credentials) || requiresOfficialAgent(provider) || savedClaudeAccessRestriction(credentials)) return null;

  // Share the provider grant, not the first subscriber's ID token or settings.
  const policy = refreshPolicy(credentials, proxyOptions);
  const grant = await withCredentialRefreshLock(provider, credentials,
    refreshSignal => refreshTokenByProvider(provider, credentials, log, policy, refreshSignal), policy, signal);
  return mergeRefreshedCredentials(provider, credentials, grant);
}
