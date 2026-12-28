import { setTimeout as delay } from "node:timers/promises";
import { getDbImportGeneration } from "../../src/lib/db/helpers/importGeneration.js";
import {
  CLOUD_CODE_API, LOAD_CODE_ASSIST_HEADERS, ANTIGRAVITY_LOAD_CODE_ASSIST_HEADERS,
  LOAD_CODE_ASSIST_METADATA, GEMINI_CLI_CLIENT_METADATA,
} from "../config/appConstants.js";
import { GOOGLE_MODEL_DENIAL_BACKOFF, UPSTREAM_ACCOUNT_POLICY_DENIED } from "../config/errorConfig.js";
import { MODEL_CATALOG_CACHE_TTL_MS, MODEL_CATALOG_ERROR_COOLDOWN_MS } from "../config/modelCatalog.js";
import { isAccountRoutingFailure } from "../utils/accountTransport.js";
import { requiresOfficialAgent } from "./antigravityAccess.js";
import {
  assessGoogleEligibility, googleLoadedProject, googleOnboardingTier, googleProjectBinding, isGoogleAccountPolicyReason, normalizeCloudCodeProjectId,
} from "./googleEligibility.js";
import {
  googleFailure, googleGrantFailure, googleMetadataScope, googleRestriction, googleTransportFailure, invalidateGoogleMetadata,
  requestGoogleMetadata, restrictGoogleCredential, shareGoogleLookup,
} from "./googleMetadata.js";
import { clearGoogleOAuthModelsCache, resolveGoogleOAuthModels } from "./googleOAuthModels.js";

// A project binding may be reused longer than access evidence. It cannot
// prove entitlement, authorize enrollment or substitute for a failed refresh.
const PROJECT_TTL_MS = 60 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 10 * 60 * 1000;
const MAX_ENTRIES = 1024;
const snapshots = new Map();
const modelHolds = new Map();
const accessProofs = new WeakMap();
let nextRevision = 0;
let cleanupTimer;

function dropSnapshot(key) {
  const entry = snapshots.get(key);
  snapshots.delete(key);
  entry?.controller.abort();
}

export function cleanupNow() {
  const now = Date.now();
  const generation = getDbImportGeneration();
  for (const [key, entry] of snapshots) {
    if (entry.generation !== generation || (entry.expires <= now && entry.projectExpires <= now && !(entry.catalogUntil > now))) dropSnapshot(key);
  }
  for (const [key, hold] of modelHolds) {
    if (hold.generation !== generation || hold.until <= now) modelHolds.delete(key);
  }
}

export function startCacheCleanup() {
  if (cleanupTimer) return;
  cleanupTimer = setInterval(cleanupNow, CLEANUP_INTERVAL_MS);
  cleanupTimer.unref?.();
}

export function stopCacheCleanup() {
  clearInterval(cleanupTimer);
  cleanupTimer = null;
}

startCacheCleanup();

function invalidate(connectionId, reconnect) {
  if (!connectionId) return;
  invalidateGoogleMetadata(connectionId, { reconnect });
  clearGoogleOAuthModelsCache(connectionId);
  for (const [key, entry] of snapshots) if (entry.connectionId === connectionId) dropSnapshot(key);
  if (reconnect) {
    for (const [key, hold] of modelHolds) if (hold.connectionId === connectionId) modelHolds.delete(key);
  }
}

export function removeConnection(connectionId) {
  invalidate(connectionId, true);
}

// A routine refresh that returns the very same proof must not launder a
// policy rejection. An actually rotated token already has a different key.
export function invalidateProjectId(connectionId) {
  invalidate(connectionId, false);
}

function current(scope, snapshot) {
  return snapshot && snapshots.get(scope.key) === snapshot && scope.generation === getDbImportGeneration()
    && !requiresOfficialAgent(scope.provider) && !googleRestriction(scope);
}

function unavailable(scope) {
  const restriction = googleRestriction(scope);
  return restriction ? { ...restriction } : googleFailure();
}

function requestProfile(provider, accessToken) {
  const ag = provider === "antigravity";
  return {
    headers: { ...(ag ? ANTIGRAVITY_LOAD_CODE_ASSIST_HEADERS : LOAD_CODE_ASSIST_HEADERS), Authorization: `Bearer ${accessToken}` },
    metadata: ag ? LOAD_CODE_ASSIST_METADATA : GEMINI_CLI_CLIENT_METADATA,
  };
}

// The read-only RPC is shared by dispatch and refresh. Only the original
// explicit enrollment waiter may consume a fresh offer, in a separate flight.
async function subscription(scope, accessToken, signal, { projectOnly, enroll } = {}) {
  if (googleRestriction(scope)) return null;
  const saved = snapshots.get(scope.key);
  const now = Date.now();
  if (saved && ((projectOnly && saved.projectExpires > now)
    || (saved.expires > now && !(enroll && saved.offered)))) return { snapshot: saved };

  return shareGoogleLookup(scope, "subscription", signal, async shared => {
    const { provider, connectionId, generation, key } = scope;
    const { headers, metadata } = requestProfile(provider, accessToken);
    let data, failure;
    try {
      ({ data, failure } = await requestGoogleMetadata(scope, CLOUD_CODE_API[provider].loadCodeAssist, headers, { metadata }, shared));
    } catch (error) {
      shared.throwIfAborted();
      if (isAccountRoutingFailure(error)) throw error;
      failure = googleTransportFailure(error);
    }
    shared.throwIfAborted();
    if (generation !== getDbImportGeneration() || googleRestriction(scope)) return null;
    if (failure?.accountPolicyDenied) {
      restrictGoogleCredential(scope, failure);
      return null;
    }
    const access = failure ?? assessGoogleEligibility({ provider, subscriptionInfo: data });
    const projectId = data && googleLoadedProject(provider, data);
    const offer = !projectId && data ? googleOnboardingTier(provider, data) : null;
    const time = Date.now();
    const snapshot = {
      connectionId, generation, access, projectId, offered: !!offer,
      expires: access.resetsAtMs || time + (access.eligible ? MODEL_CATALOG_CACHE_TTL_MS : MODEL_CATALOG_ERROR_COOLDOWN_MS),
      projectExpires: projectId ? time + PROJECT_TTL_MS : 0,
      controller: new AbortController(), revision: ++nextRevision,
    };
    if (snapshots.has(key)) dropSnapshot(key);
    if (snapshots.size >= MAX_ENTRIES) dropSnapshot(snapshots.keys().next().value);
    snapshots.set(key, snapshot);
    return { snapshot, offer };
  });
}

function modelKey(scope, projectId, wireModel) {
  // A different proxy cannot undo the same account's model-specific 403.
  return JSON.stringify([scope.credential, projectId, wireModel]);
}

function activeHold(key, now = Date.now()) {
  const hold = modelHolds.get(key);
  if (hold?.resetsAtMs > now) return { ...googleFailure("model_backoff", 403, "upstream_403"), resetsAtMs: hold.resetsAtMs };
  return null;
}

// Proofs stay local: never put cache handles, egress or credential material in
// a serializable preflight result. A late success cannot erase a newer denial.
export function clearGoogleModelBackoff(access) {
  const proof = accessProofs.get(access);
  if (proof?.prior && modelHolds.get(proof.modelKey) === proof.prior) modelHolds.delete(proof.modelKey);
}

/** A trusted, committed account restriction may omit the dispatch context.
 * Request-time denials must carry the exact access returned by preflight. */
export function blockGoogleAccess(connectionId, accessToken, provider, proxyOptions = null, dispatch) {
  const scope = googleMetadataScope(connectionId, accessToken, provider, proxyOptions);
  if (!scope) return null;
  if (googleRestriction(scope)) return unavailable(scope);
  const proof = accessProofs.get(dispatch?.access);
  const committed = dispatch?.committed === true && !dispatch.access;
  if (dispatch && !committed && (!proof || !current(scope, proof.snapshot) || proof.wireModel !== dispatch.wireModel
    || (dispatch.projectId != null && normalizeCloudCodeProjectId(dispatch.projectId) !== proof.snapshot.projectId))) return null;
  const policyReason = (committed || dispatch?.code === UPSTREAM_ACCOUNT_POLICY_DENIED) && isGoogleAccountPolicyReason(dispatch.policyReason)
    ? dispatch.policyReason : null;
  if (committed && !policyReason) return null;
  if (!dispatch || policyReason) {
    const failure = googleFailure(policyReason === "VALIDATION_REQUIRED" ? "validation_required" : "restricted",
      403, policyReason || UPSTREAM_ACCOUNT_POLICY_DENIED);
    if (policyReason) {
      failure.accountPolicyDenied = true;
      failure.policyReason = policyReason;
    }
    restrictGoogleCredential(scope, failure);
    return { ...failure };
  }
  const key = proof.modelKey;
  const now = Date.now();
  const held = activeHold(key, now);
  if (held) return held;
  const prior = modelHolds.get(key);
  if (prior !== proof.prior) return null;
  const { initialMs, windowMs } = GOOGLE_MODEL_DENIAL_BACKOFF;
  const continuing = prior && prior.until > now;
  const until = continuing ? prior.until : now + windowMs;
  const duration = continuing ? prior.duration * 2 : initialMs;
  if (!prior && modelHolds.size >= MAX_ENTRIES) modelHolds.delete(modelHolds.keys().next().value);
  modelHolds.set(key, { connectionId, generation: scope.generation, until, duration, resetsAtMs: Math.min(now + duration, until) });
  return activeHold(key, now);
}

/** Verify the account, configured tier and exact wire ID. No onboarding,
 * prompting, refresh grant or account fallback is authorized by this call. */
export async function verifyGoogleAccess({ connectionId, accessToken, projectId, provider, proxyOptions, signal, model, wireModel = model, policy = {}, googleAccount }) {
  signal?.throwIfAborted();
  if (requiresOfficialAgent(provider)) return googleFailure("official_agent_required", 403);
  const scope = googleMetadataScope(connectionId, accessToken, provider, proxyOptions);
  if (!scope || typeof wireModel !== "string" || !wireModel || wireModel.trim() !== wireModel) return googleFailure();
  if (googleRestriction(scope)) return unavailable(scope);
  const grant = { provider, connectionId, accessToken };
  const grantFailure = googleGrantFailure(googleAccount, grant);
  if (grantFailure) return grantFailure;
  const savedProject = googleProjectBinding(googleAccount);
  const expectedProject = normalizeCloudCodeProjectId(projectId ?? savedProject);
  if (savedProject === undefined || (projectId != null && !expectedProject)
    || (savedProject && savedProject !== expectedProject)) return googleFailure("project_mismatch");
  const saved = snapshots.get(scope.key);
  const known = expectedProject || saved?.projectId;
  const held = known && activeHold(modelKey(scope, known, wireModel));
  if (held) return held;
  // A verified Retry-After may outlive the positive tier snapshot. It does
  // not authorize stale access or a new catalog probe during that interval.
  if (saved?.catalogUntil > Date.now() && saved.projectId === known) return { ...saved.catalogFailure };
  const loaded = await subscription(scope, accessToken, signal);
  signal?.throwIfAborted();
  const snapshot = loaded?.snapshot;
  if (!current(scope, snapshot) || snapshot.expires <= Date.now()) return unavailable(scope);
  const access = snapshot.access;
  if (!access.eligible) return { ...access };
  const beforeCatalog = googleGrantFailure(googleAccount, grant);
  if (beforeCatalog) return beforeCatalog;
  if (!snapshot.projectId || (expectedProject && expectedProject !== snapshot.projectId)) return googleFailure("project_mismatch");

  // Policy is request-local even when fetches are coalesced.
  const expected = policy?.requiredTierId;
  const allowed = policy?.allowedTiers;
  const requirements = policy?.tierRequirements ?? {};
  const modelDenied = [model, wireModel].some(id => {
    if (!Object.hasOwn(requirements, id)) return false;
    const ids = requirements[id];
    return !(Array.isArray(ids) ? ids : [ids]).includes(access.tierId);
  });
  if ((expected != null && expected !== access.tierId)
    || (allowed != null && (!Array.isArray(allowed) || !allowed.includes(access.tierId))) || modelDenied) {
    return googleFailure("tier_mismatch", 403);
  }
  const key = modelKey(scope, snapshot.projectId, wireModel);
  const hold = activeHold(key);
  if (hold) return hold;
  if (snapshot.catalogUntil > Date.now()) return { ...snapshot.catalogFailure };
  const accessSignal = snapshot.controller.signal;
  let catalog;
  try {
    catalog = await shareGoogleLookup(scope, `catalog:${snapshot.revision}`, signal, shared =>
      resolveGoogleOAuthModels(provider, {
        id: connectionId, accessToken, projectId: snapshot.projectId, provider,
      }, {
        signal: AbortSignal.any([shared, accessSignal]), proxyOptions: scope.proxy,
        forDispatch: true, accessGeneration: snapshot.revision,
      }));
  } catch (error) {
    signal?.throwIfAborted();
    if (isAccountRoutingFailure(error)) throw error;
    return unavailable(scope);
  }
  signal?.throwIfAborted();
  if (!current(scope, snapshot) || snapshot.expires <= Date.now()) return unavailable(scope);
  if (catalog?.denied) {
    const failure = catalog.failure || googleFailure("access_denied", catalog.denied);
    if (failure.accountPolicyDenied) restrictGoogleCredential(scope, failure);
    else {
      snapshot.catalogFailure = failure;
      snapshot.catalogUntil = failure.resetsAtMs || Date.now() + MODEL_CATALOG_ERROR_COOLDOWN_MS;
    }
    return { ...failure };
  }
  if (!catalog?.complete) return googleFailure();
  const afterCatalog = googleGrantFailure(googleAccount, grant);
  if (afterCatalog) return afterCatalog;
  if (!catalog.models.some(row => row.id === wireModel)) return googleFailure("model_unavailable", 403);
  const lateHold = activeHold(key);
  if (lateHold) return lateHold;
  const result = { ...access, projectId: snapshot.projectId, wireModel };
  accessProofs.set(result, { snapshot, wireModel, modelKey: key, prior: modelHolds.get(key) });
  return result;
}

/** Return only a real, account-bound project. Background refresh and ordinary
 * lookups are read-only; consuming a default offer requires explicit consent. */
export async function getProjectIdForConnection(connectionId, accessToken, provider = "gemini-cli", proxyOptions = null, signal = null, allowOnboarding = false) {
  signal?.throwIfAborted();
  const scope = googleMetadataScope(connectionId, accessToken, provider, proxyOptions);
  if (!scope) return null;
  const enroll = allowOnboarding === true;
  const lookup = async shared => {
    const loaded = await subscription(scope, accessToken, shared, { projectOnly: true, enroll });
    shared?.throwIfAborted();
    const snapshot = loaded?.snapshot;
    if (!current(scope, snapshot)) return null;
    if (snapshot.projectId) return snapshot.projectId;
    if (!enroll || !loaded.offer) return null;
    const projectId = await onboardUser(scope, accessToken, loaded.offer, snapshot, shared);
    shared.throwIfAborted();
    if (!projectId || !current(scope, snapshot)) return null;
    snapshot.projectId = projectId;
    snapshot.projectExpires = Date.now() + PROJECT_TTL_MS;
    snapshot.expires = 0; // Enrollment is not a dispatch entitlement.
    return projectId;
  };
  try {
    const result = enroll ? await shareGoogleLookup(scope, "enrollment", signal, lookup) : await lookup(signal);
    signal?.throwIfAborted();
    return result;
  } catch (error) {
    signal?.throwIfAborted();
    if (isAccountRoutingFailure(error)) console.warn("[ProjectId] Account transport unavailable");
    return null;
  }
}

async function onboardUser(scope, accessToken, tierId, snapshot, signal) {
  const { provider } = scope;
  const { headers, metadata } = requestProfile(provider, accessToken);
  const body = { tierId, metadata };
  // Consume this offer once. A pending operation authorizes only same-origin
  // reads of its exact name, never replay of an enrollment POST.
  snapshot.offered = false;
  const endpoint = CLOUD_CODE_API[provider].onboardUser;
  let operation;
  for (let attempt = 0; attempt < 5; attempt++) {
    if (attempt) await delay(2000, undefined, { signal });
    if (!current(scope, snapshot)) return null;
    const url = operation ? `${endpoint.slice(0, endpoint.lastIndexOf(":"))}/${operation}` : endpoint;
    const { data, failure, noPoll } = await requestGoogleMetadata(scope, url, headers, operation ? undefined : body, signal, { onboarding: true });
    if (!current(scope, snapshot)) return null;
    if (failure) {
      if (failure.accountPolicyDenied) restrictGoogleCredential(scope, failure);
      else {
        snapshot.access = failure;
        snapshot.expires = failure.resetsAtMs || Date.now() + MODEL_CATALOG_ERROR_COOLDOWN_MS;
      }
      return null;
    }
    if (operation && data.name != null && data.name !== operation) return null;
    if (data.done === true) return googleLoadedProject(provider, data.response);
    if (noPoll || data.response != null || (data.done !== undefined && data.done !== false)
      || typeof data.name !== "string" || !/^operations\/[A-Za-z0-9_-][A-Za-z0-9._~-]{0,255}$/.test(data.name)) return null;
    operation = data.name;
  }
  return null;
}
