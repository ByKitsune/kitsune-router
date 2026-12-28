import { createHash } from "node:crypto";
import { getDbImportGeneration } from "../../src/lib/db/helpers/importGeneration.js";
import { GOOGLE_RPC_HTTP, GOOGLE_RPC_STATUSES, MAX_RATE_LIMIT_COOLDOWN_MS } from "../config/errorConfig.js";
import { MODEL_CATALOG_MAX_CACHE_ENTRIES } from "../config/modelCatalog.js";
import { FETCH_CONNECT_TIMEOUT_MS, UPSTREAM_QUOTA_TIMEOUT_MS, UPSTREAM_QUOTA_MAX_RESPONSE_BYTES } from "../config/runtimeConfig.js";
import { hasExplicitVeto, retryVetoed } from "../config/accountTransport.js";
import { googleOAuthProfile } from "../config/googleOAuth.js";
import { unmarkedManagedRelayDenials } from "../config/managedRelay.js";
import { discardAccountResponse } from "../utils/accountTransport.js";
import { catalogRouteOptions, hasCatalogContinuation, waitForCatalogRead } from "../utils/modelCatalog.js";
import { extractResetsAtMs, MAX_UPSTREAM_ERROR_BYTES, parseGoogleRetryDeadline } from "../utils/error.js";
import { proxyAwareFetch } from "../utils/proxyFetch.js";
import { requiresOfficialAgent } from "./antigravityAccess.js";
import { googlePermissionReason, googlePolicyDenial, googleRpcError, googleScopeFailure, incompleteGoogleMetadata } from "./googleEligibility.js";
import { getCredentialExpiryMs } from "./oauthCredentialManager.js";
import { createRefreshOperation, getRefreshProxyKey } from "./tokenRefresh/dedup.js";
import { readQuotaJson } from "./usage/shared.js";

// Network operations may share work, not the caller's cancellation signal or
// later mutations of its account transport. No raw proof belongs in cache keys.
const pending = new Map();
const restrictions = new Map();
let generation = getDbImportGeneration();

export function invalidateGoogleMetadata(connectionId, { reconnect = true } = {}) {
  if (reconnect) {
    for (const [key, entry] of restrictions) {
      if (connectionId == null || entry.connectionId === connectionId) restrictions.delete(key);
    }
  }
  for (const [key, operation] of pending) {
    if (connectionId != null && operation.connectionId !== connectionId) continue;
    pending.delete(key);
    operation.controller.abort();
  }
}

export function googleMetadataScope(connectionId, accessToken, provider, proxyOptions, { usage = false } = {}) {
  if (!["gemini-cli", "antigravity"].includes(provider) || requiresOfficialAgent(provider)
    || typeof accessToken !== "string" || !/^[!-~]+$/.test(accessToken)
    || (!(usage && connectionId == null) && (typeof connectionId !== "string" || !connectionId.trim()))) return null;
  if (generation !== getDbImportGeneration()) {
    generation = getDbImportGeneration();
    invalidateGoogleMetadata();
  }
  const proxy = !proxyOptions || Object.isFrozen(proxyOptions) ? proxyOptions : Object.freeze({ ...proxyOptions });
  const credential = createHash("sha256").update(JSON.stringify([generation, provider, connectionId, accessToken])).digest("hex");
  // Resolve aliases with the same precedence as the actual proxy transport.
  const key = `${credential}:${getRefreshProxyKey(catalogRouteOptions(proxy))}`;
  return { connectionId, provider, proxy, credential, key, generation };
}

export function googleRestriction(scope) {
  return restrictions.get(scope.credential)?.failure;
}

// A verified policy denial applies to the credential, not just one egress.
// An HTTP status, missing project or inconclusive probe is never such proof.
export function restrictGoogleCredential(scope, failure) {
  if (scope.generation !== getDbImportGeneration()) return;
  if (!restrictions.has(scope.credential)) {
    if (restrictions.size >= 1024) restrictions.delete(restrictions.keys().next().value);
    restrictions.set(scope.credential, { connectionId: scope.connectionId, failure });
  }
  for (const [key, operation] of pending) {
    if (operation.credential !== scope.credential) continue;
    pending.delete(key);
    operation.controller.abort();
  }
}

export async function shareGoogleLookup(scope, action, signal, run, { isolateResult = false } = {}) {
  signal?.throwIfAborted();
  const current = () => scope.generation === getDbImportGeneration() && !requiresOfficialAgent(scope.provider) && !googleRestriction(scope);
  if (!current()) return null;
  const key = `${scope.key}:${action}`;
  let operation = pending.get(key);
  const joining = operation && !operation.controller.signal.aborted;
  if (!joining) {
    if (!operation && pending.size >= MODEL_CATALOG_MAX_CACHE_ENTRIES) return null;
    operation = createRefreshOperation(shared => current() ? run(shared) : null);
    operation.connectionId = scope.connectionId;
    operation.credential = scope.credential;
    pending.set(key, operation);
    const clear = () => { if (pending.get(key) === operation) pending.delete(key); };
    operation.promise.then(clear, clear);
  }
  if (operation.readers?.size >= MODEL_CATALOG_MAX_CACHE_ENTRIES) return null;
  try {
    const result = await waitForCatalogRead(operation, signal);
    signal?.throwIfAborted();
    if (!current() || operation.controller.signal.aborted) return null;
    return joining && isolateResult ? structuredClone(result) : result;
  } catch (error) {
    signal?.throwIfAborted();
    if (operation.controller.signal.aborted || !current()) return null;
    throw error;
  }
}

export function googleFailure(state = "unavailable", httpStatus = 503, reason = state) {
  return { eligible: false, state, reason, httpStatus, shouldFallback: false };
}

// This is a negative gate, never authority to renew a token, infer permission
// or mark an account as suspended. No provider text leaves this boundary.
export function googleGrantFailure(account, { allowExpired = false, provider, connectionId, accessToken } = {}) {
  if (!account) return null;
  const id = account.connectionId ?? account.id;
  if ((provider && account.provider && googleOAuthProfile(account.provider) !== provider)
    || (id != null && connectionId != null && id !== connectionId)
    || (accessToken && Object.hasOwn(account, "accessToken") && account.accessToken !== accessToken)) return googleFailure("credential_mismatch");
  if (account.isActive === false || account.providerAccessFailure || account.testStatus === "restricted"
    || account.testStatus === "needs_reauth") return googleFailure("access_denied", 403);
  const reason = googleScopeFailure(account.scope);
  if (reason) return googleFailure("access_denied", 403, reason);
  if (!allowExpired && (getCredentialExpiryMs(account) ?? Infinity) <= Date.now()) {
    return { ...googleFailure("access_denied", 401, "credential_expired"), noReplay: true };
  }
  return null;
}

export function googleTransportFailure(error) {
  const code = error?.cause?.code ?? error?.code;
  if (error?.name === "TimeoutError" || ["media_body_timeout", "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "ETIMEDOUT"].includes(code)) {
    return googleFailure("unavailable", 504, "lookup_timeout");
  }
  if (["ENOTFOUND", "EAI_AGAIN", "EAI_FAIL", "EAI_NONAME", "ENODATA"].includes(code)) {
    return googleFailure("unavailable", 503, "lookup_dns");
  }
  return googleFailure();
}

function metadataFailure(provider, response, data) {
  const rpc = googleRpcError(data);
  const policy = googlePolicyDenial(provider, response.ok ? 200 : response.status, data);
  if (policy) return { ...policy, policyReason: policy.reason, accountPolicyDenied: true };
  if (response.ok && !rpc && data?.error == null && data?.response?.error == null && data?.response?.data?.error == null) return null;
  let status = response.status;
  if (response.ok) {
    // An error next to successful metadata is not a coherent RPC failure.
    // A complete, specifically typed policy refusal already took precedence.
    if (data?.models != null || data?.buckets != null || data?.groups != null) return googleFailure();
    const named = GOOGLE_RPC_HTTP.get(rpc?.status);
    const code = Number.isInteger(rpc?.code) ? rpc.code : null;
    const numeric = code >= 400 && code < 600 ? code : GOOGLE_RPC_HTTP.get(GOOGLE_RPC_STATUSES[code]);
    if (named && numeric && named !== numeric) return googleFailure();
    status = named ?? numeric;
  }
  const now = Date.now();
  const retry = parseGoogleRetryDeadline(status, rpc, now);
  if (status === 401) return googleFailure("access_denied", status);
  if (status === 403 && !retry?.googleQuota) return googleFailure("access_denied", status, googlePermissionReason(rpc) ?? "access_denied");
  if (retry?.googleQuota) status = 429;
  if (![408, 429, 503, 504].includes(status)) return googleFailure();
  const failure = googleFailure(status === 429 ? "rate_limited" : "unavailable", status);
  const deadline = Math.max(extractResetsAtMs(response, null, now) || 0, retry?.resetsAtMs || 0);
  if (deadline > now) failure.resetsAtMs = Math.min(deadline, now + MAX_RATE_LIMIT_COOLDOWN_MS);
  return failure;
}

// Error JSON can be an array of RPC frames. Only an intact bounded body may
// establish policy; a broken diagnostic cannot erase a real HTTP 401/403.
export async function readGoogleMetadata(provider, response, signal, maxBytes = UPSTREAM_QUOTA_MAX_RESPONSE_BYTES) {
  if (response.redirected || unmarkedManagedRelayDenials.has(response) || hasCatalogContinuation(response.headers)) {
    discardAccountResponse(response);
    return { failure: googleFailure("unavailable", 503, "invalid_response") };
  }
  let data;
  try {
    data = await readQuotaJson(response, signal, response.ok ? maxBytes : MAX_UPSTREAM_ERROR_BYTES, { allowArray: true });
  } catch (error) {
    if (response.ok) {
      signal.throwIfAborted();
      return { failure: error?.code === "media_body_timeout"
        ? googleFailure("unavailable", 504, "lookup_timeout") : googleFailure("unavailable", 503, "invalid_response") };
    }
  }
  signal.throwIfAborted();
  const frames = Array.isArray(data?.data) ? data.data : data;
  if (incompleteGoogleMetadata(data) || (Array.isArray(frames) && frames.some(incompleteGoogleMetadata))) {
    return { failure: googleFailure("unavailable", 503, "invalid_response") };
  }
  const failure = metadataFailure(provider, response, data);
  if (failure) {
    if (retryVetoed(response) || hasExplicitVeto(data) || (Array.isArray(frames) && frames.some(hasExplicitVeto))) failure.noReplay = true;
    return { failure, status: response.status };
  }
  if (!data || Array.isArray(data)) return { failure: googleFailure() };
  return { data, status: response.status };
}

// Some relay/transport implementations can deliver headers after cancellation.
// Do not keep the flight occupied or hand that body to a replacement caller.
export function waitForGoogleMetadata(pending, signal, discard) {
  if (!signal) return pending;
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    Promise.resolve(pending).then(response => {
      signal.removeEventListener("abort", abort);
      if (signal.aborted) discard?.(response);
      else resolve(response);
    }, error => {
      signal.removeEventListener("abort", abort);
      reject(error);
    });
  });
}

export async function requestGoogleMetadata(scope, url, headers, body, signal, { onboarding = false, deadline = Infinity } = {}) {
  signal.throwIfAborted();
  if (scope.generation !== getDbImportGeneration() || requiresOfficialAgent(scope.provider) || googleRestriction(scope)) {
    return { failure: googleFailure() };
  }
  const timeout = Math.min(FETCH_CONNECT_TIMEOUT_MS, UPSTREAM_QUOTA_TIMEOUT_MS, deadline - performance.now());
  if (timeout <= 0) return { failure: googleFailure("unavailable", 504, "lookup_timeout") };
  const controller = new AbortController();
  const requestSignal = AbortSignal.any([signal, controller.signal]);
  const timer = setTimeout(() => controller.abort(new DOMException("Google metadata deadline exceeded", "TimeoutError")), timeout);
  timer.unref?.();
  try {
    const response = await waitForGoogleMetadata(proxyAwareFetch(url, {
      method: body === undefined ? "GET" : "POST", redirect: "error", cache: "no-store", headers,
      ...(body !== undefined && { body: JSON.stringify(body) }), signal: requestSignal,
    }, scope.proxy), requestSignal, discardAccountResponse);
    if (scope.generation !== getDbImportGeneration()) {
      discardAccountResponse(response);
      return { failure: googleFailure() };
    }
    const result = await readGoogleMetadata(scope.provider, response, requestSignal);
    signal.throwIfAborted();
    if (!result.failure && !onboarding && response.status !== 200) return { failure: googleFailure() };
    if (onboarding && !result.failure && (retryVetoed(response) || hasExplicitVeto(result.data))) result.noPoll = true;
    return result;
  } finally {
    clearTimeout(timer);
  }
}
