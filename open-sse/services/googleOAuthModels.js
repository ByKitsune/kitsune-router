import { requiresOfficialAgent } from "./antigravityAccess.js";
import { createHash } from "node:crypto";
import { PROVIDERS } from "../config/providers.js";
import { GEMINI_AUTH_USER_AGENT, GEMINI_CLI_API_CLIENT, ANTIGRAVITY_CLI_USER_AGENT, ANTIGRAVITY_CLI_VERSION } from "../config/clientVersions.js";
import { MODEL_CATALOG_CACHE_TTL_MS, MODEL_CATALOG_TIMEOUT_MS, MODEL_CATALOG_MAX_CACHE_ENTRIES, MODEL_CATALOG_MAX_CACHE_BYTES, MODEL_CATALOG_MAX_BYTES } from "../config/modelCatalog.js";
import { proxyAwareFetch } from "../utils/proxyFetch.js";
import { inferModelKind, modelKind } from "../providers/models/schema.js";
import { DEFAULT_CAPABILITIES } from "../providers/capabilities.js";
import { googleOAuthProfile } from "../config/googleOAuth.js";
import { unmarkedManagedRelayDenials } from "../config/managedRelay.js";
import { catalogAllowed, catalogDenial, catalogIdentity, inspectCatalogResponse } from "./catalogAccess.js";
import { ANTIGRAVITY_RETIRED_FLASH_IDS } from "../config/antigravity.js";
import { getModelsByProviderId } from "../config/providerModels.js";
import { googleDescriptorVisible, googleField, normalizeCloudCodeProjectId } from "./googleEligibility.js";
import {
  googleFailure, googleMetadataResponse, googleMetadataScope, googleRestriction,
  readGoogleMetadata, restrictGoogleCredential,
} from "./googleMetadata.js";
import { createRefreshOperation, waitForRefresh } from "./tokenRefresh/dedup.js";
import { getDbImportGeneration } from "../../src/lib/db/helpers/importGeneration.js";

const cache = new Map();
const inflight = new Map();
let cacheBytes = 0;
let generation = 0;
let importedGeneration = getDbImportGeneration();

const limit = value => (typeof value === "number" || typeof value === "string" && value.trim() !== "")
  && Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : undefined;

function catalogRows(data) {
  if (Array.isArray(data?.models)) return data.models.map(info => [info?.id || info?.model || info?.name, info]);
  return data?.models && typeof data.models === "object" ? Object.entries(data.models) : null;
}

const validDescriptor = ([id, info]) => typeof id === "string" && !!id.trim()
  && info && typeof info === "object" && !Array.isArray(info);

// Both endpoints return account-specific CloudCode models, not public GenAI
// models. Never transplant API-key names, infer plan access or expose quota data.
export function parseGoogleOAuthModels(provider, data) {
  return parseCatalogRows(provider, catalogRows(data) || []);
}

function parseCatalogRows(provider, rows) {
  const registered = new Map(getModelsByProviderId(provider).map(row => [row.id, row]));
  const models = new Map();
  for (const [id, info] of rows) {
    if (!validDescriptor([id, info]) || !googleDescriptorVisible(info)) continue;
    if (provider === "antigravity" && ANTIGRAVITY_RETIRED_FLASH_IDS.has(id)) continue;
    const capabilities = {};
    for (const [field, value] of Object.entries(info.capabilities || {})) {
      if (typeof value === "boolean" && typeof DEFAULT_CAPABILITIES[field] === "boolean") capabilities[field] = value;
    }
    for (const [field, value] of Object.entries({
      contextWindow: info.contextWindow ?? info.capabilities?.contextWindow,
      maxInput: info.maxInputTokens ?? info.inputTokenLimit ?? info.capabilities?.maxInput,
      maxOutput: info.maxOutputTokens ?? info.outputTokenLimit ?? info.capabilities?.maxOutput,
    })) {
      const parsed = limit(value);
      if (parsed !== undefined) capabilities[field] = parsed;
    }
    const declaredKind = ["llm", "image", "video", "embedding", "tts", "stt", "search"].includes(info.kind || info.type)
      ? info.kind || info.type : undefined;
    const known = registered.get(id);
    const kind = known ? modelKind(known) : declaredKind || inferModelKind({ id }) || "llm";
    const name = typeof info.displayName === "string" ? info.displayName : typeof info.name === "string" ? info.name : id;
    const row = { id, name, kind, ...(Object.keys(capabilities).length ? { capabilities } : {}) };
    if (typeof info.description === "string") row.description = info.description;
    models.set(id, row);
  }
  return [...models.values()];
}

function profile(provider) {
  if (provider === "gemini-cli") return {
    url: `${PROVIDERS[provider].baseUrl}:fetchAvailableModels`,
    headers: { "User-Agent": GEMINI_AUTH_USER_AGENT, "X-Goog-Api-Client": GEMINI_CLI_API_CLIENT },
  };
  if (provider === "antigravity") return {
    url: PROVIDERS[provider].usage.quotaApiUrl,
    headers: { "User-Agent": ANTIGRAVITY_CLI_USER_AGENT, "X-Client-Name": "antigravity", "X-Client-Version": ANTIGRAVITY_CLI_VERSION },
  };
  return null;
}

function project(connection) {
  const direct = googleField(connection, "projectId", "project_id");
  const nested = googleField(connection.providerSpecificData, "projectId", "project_id");
  if (direct == null && nested == null) return null; // A listing can be unbound.
  const projectId = normalizeCloudCodeProjectId(direct ?? nested);
  if (!projectId || (nested != null && normalizeCloudCodeProjectId(nested) !== projectId)) return undefined;
  return projectId;
}

function catalogFailure(failure, dispatch) {
  if (dispatch) return { complete: false, denied: failure.httpStatus, failure: { ...failure } };
  return failure.accountPolicyDenied
    ? { complete: false, denied: 403, accountPolicyDenied: true, policyReason: failure.policyReason } : null;
}

function removeCached(key) {
  const existing = cache.get(key);
  if (existing) cacheBytes -= existing.bytes;
  cache.delete(key);
}

function remember(key, models, connectionId) {
  const bytes = Buffer.byteLength(JSON.stringify(models));
  if (bytes > MODEL_CATALOG_MAX_CACHE_BYTES) return;
  removeCached(key);
  while (cache.size && (cache.size >= MODEL_CATALOG_MAX_CACHE_ENTRIES || cacheBytes + bytes > MODEL_CATALOG_MAX_CACHE_BYTES)) {
    removeCached(cache.keys().next().value);
  }
  cache.set(key, { connectionId, models, bytes, expiresAt: Date.now() + MODEL_CATALOG_CACHE_TTL_MS });
  cacheBytes += bytes;
}

export function clearGoogleOAuthModelsCache(connectionId) {
  for (const [key, operation] of inflight) {
    if (connectionId != null && operation.connectionId !== connectionId) continue;
    inflight.delete(key);
    operation.controller.abort();
  }
  if (connectionId != null) {
    for (const [key, entry] of cache) if (entry.connectionId === connectionId) removeCached(key);
    return;
  }
  cache.clear();
  cacheBytes = 0;
  generation++;
  importedGeneration = getDbImportGeneration();
}

/** Read only metadata. Public callers omit onUnauthorized and never refresh. */
export async function resolveGoogleOAuthModels(provider, connection, options = {}) {
  const callerSignal = options.signal;
  callerSignal?.throwIfAborted();
  provider = googleOAuthProfile(provider);
  if (requiresOfficialAgent(provider)) return options.forDispatch ? { denied: 403 } : null;
  const selected = profile(provider);
  if (!selected || !catalogAllowed(connection, provider) || typeof connection.accessToken !== "string" || !connection.accessToken.trim()) return null;
  if (importedGeneration !== getDbImportGeneration()) clearGoogleOAuthModelsCache();
  // Defer transport, never its credential/policy binding. Managers may rotate
  // or replace the caller's objects while a coalesced request is queued.
  const binding = { id: connection.id, accessToken: connection.accessToken, projectId: project(connection) };
  const scope = googleMetadataScope(binding.id, binding.accessToken, provider, options.proxyOptions);
  const dispatch = options.forDispatch === true;
  if (!scope || binding.projectId === undefined || (dispatch && !binding.projectId)) return null;
  const restriction = googleRestriction(scope);
  if (restriction) return catalogFailure(restriction, dispatch);
  const proxyOptions = scope.proxy;
  const onUnauthorized = dispatch ? null : options.onUnauthorized;
  const requestGeneration = generation;
  const requestImport = importedGeneration;
  const registration = catalogIdentity(connection, options.importRevision);
  const current = () => requestGeneration === generation && requestImport === getDbImportGeneration()
    && catalogAllowed(connection, provider) && catalogIdentity(connection, options.importRevision) === registration;
  const key = createHash("sha256").update(JSON.stringify([
    scope.key, registration, binding.projectId, selected, requestImport,
    typeof onUnauthorized === "function", dispatch, dispatch ? options.accessGeneration : null,
  ])).digest("hex");
  if (options.useCache !== false && !options.forceRefresh) {
    const saved = cache.get(key);
    if (saved && saved.expiresAt > Date.now()) {
      if (options.isCurrent && !await options.isCurrent(callerSignal)) return null;
      callerSignal?.throwIfAborted();
      if (!current() || cache.get(key) !== saved) return null;
      const blocked = googleRestriction(scope);
      return blocked ? catalogFailure(blocked, dispatch) : { models: structuredClone(saved.models), complete: true };
    }
    removeCached(key);
  }
  let operation = inflight.get(key);
  if (operation?.controller.signal.aborted) {
    inflight.delete(key);
    operation = null;
  }
  if (!operation) {
    if (inflight.size >= MODEL_CATALOG_MAX_CACHE_ENTRIES) return null;
    operation = createRefreshOperation(async operationSignal => {
      if (!current() || googleRestriction(scope)) return null;
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort(new Error("Model catalog deadline exceeded")), MODEL_CATALOG_TIMEOUT_MS);
      const signal = AbortSignal.any([operationSignal, deadline.signal]);
      let active = scope;
      const request = async credential => {
        if (options.isCurrent && !await options.isCurrent(signal)) return null;
        signal.throwIfAborted();
        if (!current() || googleRestriction(scope) || googleRestriction(active)) return null;
        const projectId = project(credential);
        const pending = proxyAwareFetch(selected.url, {
          method: "POST", redirect: "error", cache: "no-store", signal,
          headers: { "Content-Type": "application/json", Accept: "application/json", ...selected.headers, Authorization: `Bearer ${credential.accessToken}` },
          body: JSON.stringify(projectId ? { project: projectId } : {}),
        }, proxyOptions);
        const response = await googleMetadataResponse(pending, signal);
        if (response.redirected || unmarkedManagedRelayDenials.has(response) || !current() || googleRestriction(active)) {
          void response.body?.cancel().catch(() => {});
          return null;
        }
        return response;
      };
      try {
        let response = await request(binding);
        if (!response) return null;
        // Only explicit dashboard refresh on an HTTP authentication failure.
        // A 403 is not authorization to acquire a grant or retry the probe.
        if (response.status === 401 && typeof onUnauthorized === "function") {
          await inspectCatalogResponse(provider, response, signal);
          if (options.isCurrent && !await options.isCurrent(signal)) return null;
          signal.throwIfAborted();
          if (!current() || googleRestriction(scope)) return null;
          const next = await onUnauthorized(signal);
          signal.throwIfAborted();
          if (!catalogAllowed(next, provider) || next.id !== binding.id || project(next) !== binding.projectId
            || next.credentialEpoch !== connection.credentialEpoch || !current() || googleRestriction(scope)) return null;
          active = googleMetadataScope(next.id, next.accessToken, provider, proxyOptions);
          if (!active || googleRestriction(active)) return null;
          response = await request(next);
          if (!response) return null;
        }
        const { data, failure } = await readGoogleMetadata(provider, response, signal, MODEL_CATALOG_MAX_BYTES);
        if (options.isCurrent && !await options.isCurrent(signal)) return null;
        if (operationSignal.aborted || !current() || googleRestriction(scope) || googleRestriction(active)) return null;
        if (failure) {
          if (!dispatch && failure.accountPolicyDenied) restrictGoogleCredential(active, failure);
          return { failure };
        }
        if (response.status !== 200 || googleRestriction(active)) return null;
        const rows = catalogRows(data);
        // A failed/partial contract cannot establish that the account has no
        // models. A verified complete empty/internal-only response can.
        if (!rows || !rows.every(validDescriptor) || data.nextPageToken || data.has_more === true
          || data.error || data.response?.error || data.partial === true || data.complete === false
          || data.hasMore === true || (Array.isArray(data.models) && new Set(rows.map(([id]) => id)).size !== rows.length)) return null;
        const models = parseCatalogRows(provider, rows);
        if (!current()) return null;
        // A rotated credential is never cached under the proof it replaced.
        if (active === scope) remember(key, models, binding.id);
        return { models, complete: true };
      } catch (error) {
        if (dispatch && deadline.signal.aborted && !operationSignal.aborted) {
          return { denied: 504, failure: googleFailure("unavailable", 504, "lookup_timeout") };
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
    });
    operation.connectionId = binding.id;
    operation.readers = 0;
    inflight.set(key, operation);
  }
  // A subscriber can still be awaiting its own account read after the shared
  // transport settles. Keep it reachable by connection-specific invalidation.
  operation.readers++;
  try {
    const result = await waitForRefresh(operation, callerSignal);
    if (options.isCurrent && !await options.isCurrent(callerSignal)) return null;
    callerSignal?.throwIfAborted();
    if (operation.controller.signal.aborted || !current()) return null;
    const blocked = googleRestriction(scope);
    if (blocked || result?.failure) return catalogFailure(blocked || result.failure, dispatch);
    return result ? { models: structuredClone(result.models), complete: result.complete === true } : null;
  } catch (error) {
    callerSignal?.throwIfAborted();
    if (operation.controller.signal.aborted || !current()) return null;
    if (catalogDenial(error) || proxyOptions?.strictProxy === true) throw error;
    return null;
  } finally {
    if (!--operation.readers && inflight.get(key) === operation) inflight.delete(key);
  }
}
