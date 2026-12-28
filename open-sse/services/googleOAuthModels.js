import { requiresOfficialAgent } from "./antigravityAccess.js";
import { createHash } from "node:crypto";
import { PROVIDERS } from "../config/providers.js";
import { GEMINI_AUTH_USER_AGENT, GEMINI_CLI_API_CLIENT, ANTIGRAVITY_CLI_USER_AGENT, ANTIGRAVITY_CLI_VERSION } from "../config/clientVersions.js";
import { MODEL_CATALOG_CACHE_TTL_MS, MODEL_CATALOG_TIMEOUT_MS, MODEL_CATALOG_MAX_CACHE_ENTRIES, MODEL_CATALOG_MAX_CACHE_BYTES, MODEL_CATALOG_MAX_BYTES } from "../config/modelCatalog.js";
import { proxyAwareFetch } from "../utils/proxyFetch.js";
import { discardAccountResponse, isAccountRoutingFailure } from "../utils/accountTransport.js";
import { inferModelKind, modelKind } from "../providers/models/schema.js";
import { DEFAULT_CAPABILITIES } from "../providers/capabilities.js";
import { googleOAuthProfile } from "../config/googleOAuth.js";
import { unmarkedManagedRelayDenials } from "../config/managedRelay.js";
import { catalogAllowed, catalogDenial, catalogIdentity, inspectCatalogResponse } from "./catalogAccess.js";
import { ANTIGRAVITY_RETIRED_FLASH_IDS } from "../config/antigravity.js";
import { getModelsByProviderId } from "../config/providerModels.js";
import { googleDescriptorVisible, googleField, googleModelRows, googleProjectBinding } from "./googleEligibility.js";
import {
  googleGrantFailure, googleMetadataScope, googleRestriction, googleTransportFailure,
  readGoogleMetadata, restrictGoogleCredential, waitForGoogleMetadata,
} from "./googleMetadata.js";
import { createRefreshOperation, waitForRefresh } from "./tokenRefresh/dedup.js";
import { getDbImportGeneration } from "../../src/lib/db/helpers/importGeneration.js";

const cache = new Map();
const inflight = new Map();
const retryAfter = new Map();
let cacheBytes = 0;
let generation = 0;
let importedGeneration = getDbImportGeneration();

const limit = value => {
  if (typeof value === "string" && /^\d+(?:\.0+)?$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
};

// Both endpoints return account-specific CloudCode models, not public GenAI
// models. Never transplant API-key names, infer plan access or expose quota data.
export function parseGoogleOAuthModels(provider, data) {
  return parseCatalogRows(provider, data) ?? [];
}

function parseCatalogRows(provider, data) {
  const rows = googleModelRows(data);
  if (!rows) return null;
  // A capability-only response is not an empty model list. Conversely,
  // an explicit empty search list rules out search on every returned model.
  const search = googleField(data, "webSearchModelIds", "web_search_model_ids");
  if (search != null && (!Array.isArray(search) || !search.every(id => typeof id === "string" && id && id.trim() === id))) return null;
  const searchable = search == null ? null : new Set(search);
  const registered = new Map(getModelsByProviderId(provider).map(row => [row.id, row]));
  const models = [];
  for (const [id, info] of rows) {
    if (!googleDescriptorVisible(info)) continue;
    if (provider === "antigravity" && ANTIGRAVITY_RETIRED_FLASH_IDS.has(id)) continue;
    const capabilities = {};
    for (const [field, value] of Object.entries(info.capabilities || {})) {
      if (typeof value === "boolean" && typeof DEFAULT_CAPABILITIES[field] === "boolean") capabilities[field] = value;
    }
    if (searchable) capabilities.search = searchable.has(id) && capabilities.search !== false;
    for (const [field, value] of Object.entries({
      contextWindow: googleField(info, "contextWindow", "context_window") ?? info.capabilities?.contextWindow,
      maxInput: googleField(info, "maxInputTokens", "max_input_tokens") ?? googleField(info, "inputTokenLimit", "input_token_limit") ?? info.capabilities?.maxInput,
      maxOutput: googleField(info, "maxOutputTokens", "max_output_tokens") ?? googleField(info, "outputTokenLimit", "output_token_limit") ?? info.capabilities?.maxOutput,
    })) {
      const parsed = limit(value);
      if (parsed !== undefined) capabilities[field] = parsed;
    }
    const declaredKind = ["llm", "image", "video", "embedding", "tts", "stt", "search"].includes(info.kind || info.type)
      ? info.kind || info.type : undefined;
    const known = registered.get(id);
    const kind = known ? modelKind(known) : declaredKind || inferModelKind({ id }) || "llm";
    const displayName = googleField(info, "displayName", "display_name");
    const name = typeof displayName === "string" ? displayName : typeof info.name === "string" ? info.name : id;
    const row = { id, name, kind, ...(Object.keys(capabilities).length ? { capabilities } : {}) };
    if (typeof info.description === "string") row.description = info.description;
    models.push(row);
  }
  return models;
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
  for (const [key, hold] of retryAfter) {
    if (connectionId == null || hold.connectionId === connectionId) retryAfter.delete(key);
  }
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
  const binding = { id: connection.id, accessToken: connection.accessToken, projectId: googleProjectBinding(connection) };
  const scope = googleMetadataScope(binding.id, binding.accessToken, provider, options.proxyOptions);
  const dispatch = options.forDispatch === true;
  if (!scope || binding.projectId === undefined || (dispatch && !binding.projectId)) return null;
  const restriction = googleRestriction(scope);
  if (restriction) return catalogFailure(restriction, dispatch);
  const proxyOptions = scope.proxy;
  const onUnauthorized = dispatch ? null : options.onUnauthorized;
  // An explicit dashboard check may challenge the bearer to authorize its
  // existing 401 handler. Passive catalog reads never send an expired proof.
  const grantOptions = { allowExpired: typeof onUnauthorized === "function" };
  const failure = googleGrantFailure(connection, grantOptions);
  if (failure) return catalogFailure(failure, dispatch);
  const isCurrent = options.isCurrent;
  const live = signal => waitForGoogleMetadata(isCurrent(signal), signal);
  const requestGeneration = generation;
  const requestImport = importedGeneration;
  const registration = catalogIdentity(connection, options.importRevision);
  const current = () => requestGeneration === generation && requestImport === getDbImportGeneration()
    && catalogAllowed(connection, provider) && !googleGrantFailure(connection, grantOptions)
    && catalogIdentity(connection, options.importRevision) === registration;
  const key = createHash("sha256").update(JSON.stringify([
    scope.key, registration, binding.projectId, selected, requestImport,
    typeof onUnauthorized === "function", dispatch, dispatch ? options.accessGeneration : null,
  ])).digest("hex");
  if (options.useCache !== false && !options.forceRefresh) {
    const saved = cache.get(key);
    if (saved && saved.expiresAt > Date.now()) {
      if (isCurrent && !await live(callerSignal)) return null;
      callerSignal?.throwIfAborted();
      if (!current() || cache.get(key) !== saved || saved.expiresAt <= Date.now() || googleGrantFailure(connection)) return null;
      const blocked = googleRestriction(scope);
      return blocked ? catalogFailure(blocked, dispatch) : { models: structuredClone(saved.models), complete: true };
    }
    removeCached(key);
  }
  const hold = retryAfter.get(key);
  if (hold?.until > Date.now()) return null;
  if (hold) retryAfter.delete(key);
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
      const timer = setTimeout(() => deadline.abort(new DOMException("Model catalog deadline exceeded", "TimeoutError")), MODEL_CATALOG_TIMEOUT_MS);
      timer.unref?.();
      const signal = AbortSignal.any([operationSignal, deadline.signal]);
      let active = scope;
      let replacement;
      let replacementIdentity;
      const replacementCurrent = () => !replacement || (catalogAllowed(replacement, provider)
        && !googleGrantFailure(replacement) && catalogIdentity(replacement) === replacementIdentity);
      const request = async credential => {
        if (isCurrent && !await live(signal)) return null;
        signal.throwIfAborted();
        if (!current() || !replacementCurrent() || googleRestriction(scope) || googleRestriction(active)) return null;
        const projectId = binding.projectId;
        const pending = proxyAwareFetch(selected.url, {
          method: "POST", redirect: "error", cache: "no-store", signal,
          headers: { "Content-Type": "application/json", Accept: "application/json", ...selected.headers, Authorization: `Bearer ${credential.accessToken}` },
          body: JSON.stringify(projectId ? { project: projectId } : {}),
        }, proxyOptions);
        const response = await waitForGoogleMetadata(pending, signal, discardAccountResponse);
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
          if (isCurrent && !await live(signal)) return null;
          signal.throwIfAborted();
          if (!current() || googleRestriction(scope)) return null;
          const next = await waitForGoogleMetadata(onUnauthorized(signal), signal);
          signal.throwIfAborted();
          if (!catalogAllowed(next, provider) || next.id !== binding.id || googleProjectBinding(next) !== binding.projectId
            || next.accessToken === binding.accessToken || googleGrantFailure(next)
            || next.credentialEpoch !== connection.credentialEpoch || !current() || googleRestriction(scope)) return null;
          active = googleMetadataScope(next.id, next.accessToken, provider, proxyOptions);
          if (!active || googleRestriction(active)) return null;
          replacement = next;
          replacementIdentity = catalogIdentity(next);
          response = await request(next);
          if (!response) return null;
        }
        const { data, failure } = await readGoogleMetadata(provider, response, signal, MODEL_CATALOG_MAX_BYTES);
        if (isCurrent && !await live(signal)) return null;
        signal.throwIfAborted();
        if (!current() || !replacementCurrent() || googleRestriction(scope) || googleRestriction(active)) return null;
        if (failure) {
          if (!dispatch && failure.accountPolicyDenied) restrictGoogleCredential(active, failure);
          if (!dispatch && active === scope && failure.resetsAtMs > Date.now()) {
            if (retryAfter.size >= MODEL_CATALOG_MAX_CACHE_ENTRIES) retryAfter.delete(retryAfter.keys().next().value);
            retryAfter.set(key, { connectionId: binding.id, until: failure.resetsAtMs });
          }
          return { failure };
        }
        if (response.status !== 200 || (active === scope && googleGrantFailure(connection))) return null;
        const models = parseCatalogRows(provider, data);
        if (!models || !current()) return null;
        // A rotated credential is never cached under the proof it replaced.
        if (active === scope) remember(key, models, binding.id);
        return { models, complete: true };
      } catch (error) {
        if (dispatch && !operationSignal.aborted && !isAccountRoutingFailure(error)) {
          return { failure: googleTransportFailure(error) };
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
    if (isCurrent) {
      const shared = operation.controller.signal;
      const signal = callerSignal ? AbortSignal.any([callerSignal, shared]) : shared;
      signal.throwIfAborted();
      if (!await live(signal)) return null;
    }
    callerSignal?.throwIfAborted();
    if (operation.controller.signal.aborted || !current()) return null;
    const blocked = googleRestriction(scope);
    if (blocked || result?.failure) return catalogFailure(blocked || result.failure, dispatch);
    return result ? { models: structuredClone(result.models), complete: result.complete === true } : null;
  } catch (error) {
    callerSignal?.throwIfAborted();
    if (operation.controller.signal.aborted || !current()) return null;
    if (catalogDenial(error) || isAccountRoutingFailure(error) || proxyOptions?.strictProxy === true) throw error;
    return null;
  } finally {
    if (!--operation.readers && inflight.get(key) === operation) inflight.delete(key);
  }
}
