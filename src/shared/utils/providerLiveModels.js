/**
 * Generic live model catalog fetcher for API-key providers.
 *
 * Most built-in providers already declare a public /models endpoint in their
 * registry entry (modelsFetcher.url, transport.validateUrl or transport.baseUrl),
 * so instead of writing one resolver per provider we derive the URL from the
 * registry and fetch it with the connection's API key. Results are cached in
 * memory briefly so /v1/models and the dashboard don't hammer upstream.
 */

import REGISTRY from "open-sse/providers/registry/index.js";
import { publisherModelKind, publisherRetirementDate } from "open-sse/providers/models/publisherCatalog.js";
import { inferModelKind, modelKind, MODEL_DEFAULTS } from "open-sse/providers/models/schema.js";
import { EFFORT_LEVELS } from "open-sse/translator/concerns/thinking.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { getRefreshProxyKey } from "open-sse/services/tokenRefresh/dedup.js";
import { catalogModelFields, catalogRouteOptions, waitForCatalogRead } from "open-sse/utils/modelCatalog.js";
import { hasExplicitVeto, retryVetoed } from "open-sse/config/accountTransport.js";
import { setTimeout as delay } from "node:timers/promises";
import { googleOAuthProfile } from "open-sse/config/googleOAuth.js";
import { isClinePassModel } from "open-sse/services/clinepassModels.js";
import {
  catalogAllowed, catalogDenial, catalogIdentity, catalogProvider, inspectCatalogPage, inspectCatalogResponse,
} from "open-sse/services/catalogAccess.js";
import { retryAfterDateMs } from "open-sse/services/accountFallback.js";
import { createHash } from "node:crypto";
import { getDbImportGeneration } from "@/lib/db/helpers/importGeneration.js";
import { readCatalogPage } from "./catalogRequest.js";
import { KITSUNE_API_USER_AGENT, PUBLIC_API_ORIGINS } from "open-sse/config/clientVersions.js";
import {
  MODEL_CATALOG_CACHE_TTL_MS as CACHE_TTL_MS,
  MODEL_CATALOG_TIMEOUT_MS as TIMEOUT_MS,
  MODEL_CATALOG_ERROR_COOLDOWN_MS as ERROR_COOLDOWN_MS,
  MODEL_CATALOG_MAX_BYTES as MAX_CATALOG_BYTES,
  MODEL_CATALOG_MAX_PAGES as MAX_CATALOG_PAGES,
  MODEL_CATALOG_MAX_CACHE_ENTRIES as MAX_CACHE_ENTRIES,
  MODEL_CATALOG_MAX_CACHE_BYTES as MAX_CACHE_BYTES,
} from "open-sse/config/modelCatalog.js";

// Native lists may contain thousands of models. Preserve the registry's first
// match for a repeated ID, without scanning every provider and row per result.
const providers = new Map(REGISTRY.map(entry => [entry.id, entry]));
const registeredModels = new Map();
function registeredModel(providerId, id) {
  let index = registeredModels.get(providerId);
  if (!index) {
    const entry = providers.get(providerId);
    if (!entry) return;
    index = new Map();
    for (const row of entry.models || []) if (!index.has(row.id)) index.set(row.id, row);
    registeredModels.set(providerId, index);
  }
  return index.get(id);
}

// Legacy and compatible dashboard adapters pass through the native row. Only
// correct a display estimate with an explicit limit from this same listing.
export function withListedContext(providerId, model) {
  const context = listedContext(providerId, model);
  if (!context) return model;
  return {
    ...model, contextLength: context, context_length: context,
    ...(model.contextLengthEstimated === true ? { contextLengthEstimated: false } : {}),
  };
}

export function normalizeLiveModel(providerId, model, native = model) {
  if (native === model) model = withListedContext(providerId, model);
  // Native Models APIs use type:"model" / type:"base" as object discriminators,
  // not as a gateway service kind. Keeping it would hide new native IDs from
  // the LLM catalog even after a successful authenticated discovery.
  if (["model", "base", "fine-tuned"].includes(model.type)) {
    const { type: _type, ...fields } = model;
    model = fields;
  }
  const publishedKind = publisherModelKind(providerId, native);
  if (publishedKind === null) return null;
  const retirementDate = publisherRetirementDate(providerId, native);
  const registered = registeredModel(providerId, model.id);
  const kind = registered ? modelKind(registered) : (publishedKind || model.kind || model.type || inferModelKind(model));
  return { ...model, ...(kind ? { kind } : {}), ...(retirementDate ? { deprecated: true, deprecationDate: retirementDate } : {}) };
}

const KNOWN_URL_SUFFIXES = ["/chat/completions", "/completions", "/messages"];
const MAX_READS_PER_IDENTITY = 4;
const DIAL_RETRY_MS = 100;
const RETRYABLE_DIAL_ERRORS = new Set(["ECONNRESET", "EPIPE", "EAI_AGAIN", "ECONNREFUSED", "ETIMEDOUT", "UND_ERR_SOCKET", "UND_ERR_CONNECT_TIMEOUT"]);

// Dashboard refresh and public discovery can be in different Next server bundles.
const state = globalThis[Symbol.for("kitsunerouter.providerLiveModels.v1")] ||= {
  cache: new Map(), pending: new Map(), cacheBytes: 0, inFlight: 0,
  generation: 0, importGeneration: getDbImportGeneration(),
};
const { cache, pending } = state;

function credentialScope(providerId, apiKey) {
  return createHash("sha256").update(JSON.stringify([providerId, apiKey])).digest("hex") + ":";
}

// Mirror proxyFetch's aliases, including relay credentials, strictness and
// exclusions. A missing pool must never hit a direct or working-pool snapshot.
function routeScope(options) {
  return getRefreshProxyKey(catalogRouteOptions(options));
}

function invalidatePending(key) {
  const group = pending.get(key);
  if (!group) return;
  pending.delete(key);
  for (const operation of group.running) {
    operation.invalidated = true;
    operation.controller.abort();
  }
}

export function invalidateApiKeyCatalog(providerId, apiKey) {
  const scope = credentialScope(catalogProvider(providerId), apiKey);
  for (const key of cache.keys()) if (key.startsWith(scope)) removeCachedCatalog(key);
  for (const key of [...pending.keys()]) if (key.startsWith(scope)) invalidatePending(key);
}

function removeCachedCatalog(key) {
  const previous = cache.get(key);
  if (previous) state.cacheBytes -= previous.bytes;
  cache.delete(key);
}

function cacheModels(key, models, retryAt = null) {
  const bytes = Buffer.byteLength(JSON.stringify(models));
  removeCachedCatalog(key);
  if (bytes > MAX_CACHE_BYTES) return;
  const now = Date.now();
  for (const [id, previous] of cache) if (previous.expiresAt <= now && previous.retryAt <= now) removeCachedCatalog(id);
  while (cache.size && (cache.size >= MAX_CACHE_ENTRIES || state.cacheBytes + bytes > MAX_CACHE_BYTES)) {
    removeCachedCatalog(cache.keys().next().value);
  }
  // Explicit refreshes bypass cooldown. A server hint can slow passive reads
  // but cannot pin a negative result longer than a successful snapshot.
  const expiresAt = models === null
    ? Math.min(now + CACHE_TTL_MS, Math.max(now + ERROR_COOLDOWN_MS, retryAt || 0))
    : now + CACHE_TTL_MS;
  cache.set(key, { models, bytes, expiresAt, retryAt: 0 });
  state.cacheBytes += bytes;
}

function discoveryConfig(entry) {
  // Server-side auth/pagination is deliberately separate from the public
  // suggested-models control. Its URLs/headers come only from the registry.
  const configured = entry?.transport?.modelsFetcher || entry?.modelsFetcher;
  return (Array.isArray(configured) ? configured[0] : configured) || {};
}

function selectAuthProfile(fetcher, name) {
  if (name === undefined) return fetcher;
  if (typeof name !== "string" || !Object.hasOwn(fetcher.authProfiles || {}, name)) {
    throw new Error("Unknown catalog authentication profile");
  }
  const profile = fetcher.authProfiles[name];
  // A profile changes only known authentication fields. The origin, parser and
  // pagination remain registry-owned rather than supplied by a request caller.
  return {
    ...fetcher,
    authHeader: profile.authHeader ?? fetcher.authHeader,
    authPrefix: profile.authPrefix ?? fetcher.authPrefix,
    headers: { ...fetcher.headers, ...profile.headers },
  };
}

function tokenLimit(value) {
  const number = typeof value === "string" ? Number(value) : value;
  return Number.isSafeInteger(number) && number > 0 ? number : undefined;
}

function googleApiKind(model, id, registered) {
  const methods = model.supportedGenerationMethods ?? model.supported_generation_methods;
  if (!stringList(methods)) throw new Error("Invalid catalog generation methods");
  if (methods.includes("generateContent")) {
    return registered ? modelKind(registered) : inferModelKind({ ...model, id }) || "llm";
  }
  if (methods.includes("embedContent")) return "embedding";
  // predict/long-running video, batch-only and interactions are different
  // endpoints. Their presence does not make them callable as chat completions.
  return null;
}

const ANTHROPIC_FLAGS = [["image_input", "vision"], ["pdf_input", "pdf"], ["thinking", "reasoning"], ["structured_outputs", "structuredOutput"]];
const LIMIT_FIELDS = ["contextWindow", "maxInput", "maxOutput"];
const ROUTER_EFFORTS = new Set([...EFFORT_LEVELS, "none"]);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const stringList = value => Array.isArray(value) && value.every(item => typeof item === "string");

function listedContext(providerId, row) {
  // Estimated display fields are not evidence of a runtime limit.
  return (providerId === "kimi" ? tokenLimit(row.limit?.context) : undefined)
    ?? (row.contextLengthEstimated === true ? undefined : tokenLimit(row.contextLength) ?? tokenLimit(row.context_length))
    ?? tokenLimit(row.context_window) ?? tokenLimit(row.contextWindow) ?? tokenLimit(row.max_model_len)
    ?? tokenLimit(row.max_context_length) ?? tokenLimit(row.max_context_tokens) ?? tokenLimit(row.top_provider?.context_length);
}

function openRouterCapabilities(caps, row) {
  // Read only what this exact paid/free variant reports. A shared model name
  // is not permission to borrow a different route's controls or limits.
  const parameters = row.supported_parameters;
  if (stringList(parameters)) {
    if (parameters.includes("tools")) caps.tools = true;
    if (parameters.includes("structured_outputs")) caps.structuredOutput = true;
    if (parameters.includes("temperature")) caps.temperature = true;
    if (parameters.includes("reasoning")) caps.reasoning = true;
  }
  const levels = row.reasoning?.supported_efforts;
  if (!Array.isArray(levels)) return;
  const mandatory = row.reasoning.mandatory;
  const efforts = new Set();
  for (const level of levels) {
    if (ROUTER_EFFORTS.has(level) && !(mandatory === true && level === "none")) efforts.add(level);
  }
  if (!efforts.size || (efforts.size === 1 && efforts.has("none"))) return;
  caps.reasoning = true;
  caps.thinkingEffortSupported = true;
  caps.thinkingEfforts = [...efforts];
  if (typeof mandatory === "boolean") caps.thinkingCanDisable = !mandatory;
}

function modelCapabilities(providerId, type, row, registered) {
  const caps = {};
  if (type === "anthropic") {
    for (const [native, key] of ANTHROPIC_FLAGS) {
      const value = row.capabilities?.[native]?.supported;
      if (typeof value === "boolean") caps[key] = value;
    }
  }
  if (type === "mistral" && typeof row.capabilities?.function_calling === "boolean") {
    caps.tools = row.capabilities.function_calling;
  }
  if (type === "gemini" && typeof row.thinking === "boolean") caps.reasoning = row.thinking;
  if (providerId === "openrouter") openRouterCapabilities(caps, row);

  const context = listedContext(providerId, row);
  const input = tokenLimit(row.max_input_tokens) ?? tokenLimit(row.maxInput) ?? tokenLimit(row.maxInputTokens)
    ?? tokenLimit(row.per_request_limits?.prompt_tokens)
    ?? (type === "gemini" ? tokenLimit(row.inputTokenLimit) ?? tokenLimit(row.input_token_limit) : undefined);
  const output = tokenLimit(row.max_completion_tokens) ?? tokenLimit(row.max_output_tokens) ?? tokenLimit(row.maxOutput)
    ?? tokenLimit(row.maxOutputTokens) ?? tokenLimit(row.max_tokens) ?? tokenLimit(row.top_provider?.max_completion_tokens)
    ?? tokenLimit(row.per_request_limits?.completion_tokens)
    ?? (providerId === "chutes" ? tokenLimit(row.max_output_length) : undefined)
    ?? (providerId === "venice" ? tokenLimit(row.model_spec?.maxCompletionTokens) : undefined)
    ?? (type === "gemini" ? tokenLimit(row.outputTokenLimit) ?? tokenLimit(row.output_token_limit) : undefined);
  if (context) caps.contextWindow = context;
  if (input) caps.maxInput = input;
  if (output) caps.maxOutput = output;

  // Explicit unknowns and negatives are meaningful. Malformed nested limits,
  // however, must not erase valid facts from the listing itself.
  const declared = record(row.capabilities) ? row.capabilities : undefined;
  const overrides = record(row.caps) ? row.caps : undefined;
  const result = { ...caps, ...declared, ...overrides };
  for (const key of LIMIT_FIELDS) {
    if (Object.hasOwn(result, key)) {
      if (result[key] === null) continue;
      const value = tokenLimit(result[key]) ?? (declared?.[key] === null ? null : tokenLimit(declared?.[key]) ?? caps[key]);
      if (value === undefined) delete result[key];
      else result[key] = value;
    }
    // Kimi Code's limit.context is not evidence of an input or output cap.
    if (providerId === "kimi" && !registered && !Object.hasOwn(result, key)) result[key] = null;
  }
  return result;
}

function parseModel(providerId, type, row) {
  const nativeId = row?.id ?? row?.name;
  if (!record(row) || typeof nativeId !== "string") throw new Error("Invalid catalog model record");
  const id = type === "gemini" ? nativeId.replace(/^models\//, "") : nativeId;
  if (!id.trim()) throw new Error("Invalid catalog model record");
  if (providerId === "cline" && isClinePassModel(id)) return null;
  const registered = registeredModel(providerId, id);
  let kind = row.kind;
  if (type === "gemini") {
    kind = googleApiKind(row, id, registered);
    if (!kind) return null;
  } else if (type === "mistral" && row.capabilities?.completion_chat === false) {
    // Keep supported media, not FIM/classifier cards without chat support.
    const service = registered ? modelKind(registered) : inferModelKind(row);
    if (!service || service === "llm") return null;
  }

  const caps = modelCapabilities(providerId, type, row, registered);
  const name = row.display_name || row.displayName || row.model_spec?.name || row.name;
  return normalizeLiveModel(providerId, {
    id, name: typeof name === "string" && name.trim() ? name : id,
    ...(typeof kind === "string" && kind ? { kind } : {}),
    ...(row.deprecated === true ? { deprecated: true } : {}),
    ...(typeof row.type === "string" && row.type ? { type: row.type } : {}),
    ...(record(row.architecture) ? { architecture: row.architecture } : {}),
    ...catalogModelFields(row),
    ...(Object.keys(caps).length ? { capabilities: caps } : {}),
    ...(caps.contextWindow ? { context_length: caps.contextWindow } : {}),
    ...(caps.maxInput ? { max_input_tokens: caps.maxInput } : {}),
    ...(caps.maxOutput ? { max_completion_tokens: caps.maxOutput } : {}),
  }, row);
}

function addModel(models, model) {
  const key = JSON.stringify([model.id, model.kind || MODEL_DEFAULTS.kind]);
  const previous = models.get(key);
  if (previous) {
    // Cursor pages may overlap. Keep the first row's order and explicit facts
    // while filling omissions from the same model and service, not a sibling.
    const merged = { ...model, ...previous };
    if (previous.name === previous.id) merged.name = model.name;
    if (previous.capabilities && model.capabilities) merged.capabilities = { ...model.capabilities, ...previous.capabilities };
    if (previous.architecture && model.architecture) merged.architecture = { ...model.architecture, ...previous.architecture };
    models.set(key, merged);
  } else models.set(key, model);
}

/**
 * Derive the /models URL for a provider from its registry entry, or null when
 * no reliable URL can be found (callers then keep their static fallback).
 */
export function deriveModelsUrl(providerId) {
  // Code Assist is account/project-bound. It never uses generic API-key discovery.
  if (googleOAuthProfile(providerId)) return null;
  const entry = providers.get(providerId);
  if (!entry || entry.noAuth || entry.transport?.noAuth) return null;

  const fetcher = discoveryConfig(entry);
  if (fetcher?.url) return fetcher.url;

  const validateUrl = entry.transport?.validateUrl;
  if (validateUrl && /\/models(\?|$)/.test(validateUrl)) return validateUrl.split("?")[0];

  const baseUrl = entry.transport?.baseUrl;
  if (!baseUrl || /[{}]/.test(baseUrl)) return null;
  for (const suffix of KNOWN_URL_SUFFIXES) {
    if (baseUrl.endsWith(suffix)) return `${baseUrl.slice(0, -suffix.length)}/models`;
  }
  return null;
}

function retryableDial(error) {
  return !Number.isInteger(error?.status) && !hasExplicitVeto(error) && !hasExplicitVeto(error?.cause)
    && RETRYABLE_DIAL_ERRORS.has(error?.code ?? error?.cause?.code);
}

function transientFailure(error) {
  return error?.status === 408 || error?.status === 429 || error?.status >= 500 || retryableDial(error)
    || error?.name === "AbortError" || error?.name === "TimeoutError" || error?.name === "TypeError";
}

function startCatalog(key, lane, providerId, apiKey, url, { proxyOptions, authProfile, routeId, current, isCurrent, allowRecovery }) {
  let group = pending.get(key);
  if (!group) {
    group = { running: new Set(), started: 0, published: 0 };
    pending.set(key, group);
  }
  // Start the GET immediately. As with OAuth refresh, subscribers own their
  // waits; only the last departing subscriber cancels the transport.
  const operation = {
    controller: new AbortController(), order: ++group.started,
  };
  if (lane) group[lane] = operation;
  group.running.add(operation);
  state.inFlight++;
  const imported = state.importGeneration;
  const signal = operation.controller.signal;
  const coolDown = retryAt => {
    if (lane !== "ordinary" || operation.order <= group.published || imported !== getDbImportGeneration()) return;
    if (!current() || routeId !== routeScope(proxyOptions)) return;
    const previous = cache.get(key);
    const now = Date.now();
    if (previous?.models && previous.expiresAt > now) {
      if (allowRecovery && previous.models.length && previous.expiresAt - now <= ERROR_COOLDOWN_MS) {
        previous.retryAt = Math.min(now + CACHE_TTL_MS, Math.max(now + ERROR_COOLDOWN_MS, retryAt || 0));
        operation.lastGood = previous;
      }
    } else cacheModels(key, null, retryAt);
  };
  const onTimeout = () => {
    if (signal.aborted) return;
    coolDown();
    operation.controller.abort(new DOMException("Model catalog request timed out", "TimeoutError"));
  };
  operation.promise = requestCatalog(providerId, apiKey, url, { proxyOptions, authProfile, signal, imported, onTimeout, routeId, current, isCurrent })
    .then(models => {
      if (!models || signal.aborted || imported !== getDbImportGeneration() || !current()) return null;
      if (operation.order < group.published) {
        // A late read can itself be consumed by a shared listing builder. Never
        // hand it an obsolete snapshot, even if the winning entry was evicted.
        const newer = cache.get(key);
        return newer?.expiresAt > Date.now() ? newer.models : null;
      }
      cacheModels(key, models);
      operation.retained = cache.has(key);
      group.published = operation.order;
      return models;
    }, error => {
      if (signal.aborted || imported !== getDbImportGeneration() || !current()) return null;
      const denial = catalogDenial(error);
      if (denial && !denial.requestScoped) {
        removeCachedCatalog(key);
        for (const other of group.running) {
          if (other === operation) continue;
          other.invalidated = true;
          other.controller.abort();
        }
      }
      if (operation.order > group.published && (error?.status === 401 || error?.status === 403)) removeCachedCatalog(key);
      if (transientFailure(error) && !hasExplicitVeto(error)) coolDown(error.retryAt);
      throw error;
    }).finally(() => {
      state.inFlight--;
      group.running.delete(operation);
      if (lane && group[lane] === operation) group[lane] = null;
      if (!group.running.size && pending.get(key) === group) pending.delete(key);
    });
  return operation;
}

/**
 * Fetch the live model catalog for an API-key provider.
 * @returns {Promise<Array<{id: string, name?: string}>|null>} null on failure; strict transport errors propagate
 */
export async function fetchProviderLiveModels(providerId, apiKey, {
  useCache = true, proxyOptions = null, authProfile, allowEmptyCatalog = false, throwHttpErrors = false, signal: callerSignal,
  connection, isCurrent, importRevision,
} = {}) {
  callerSignal?.throwIfAborted();
  if (typeof apiKey !== "string" || !apiKey.trim() || googleOAuthProfile(providerId)) return null;
  providerId = catalogProvider(providerId);
  const binding = connection && catalogIdentity(connection, importRevision);
  const current = () => !connection || (catalogAllowed(connection, providerId)
    && (authProfile === "oauth" ? !connection.apiKey && connection.accessToken === apiKey
      : (connection.apiKey || (providerId === "kimi" && connection.accessToken)) === apiKey)
    && catalogIdentity(connection, importRevision) === binding);
  if (!current()) return null;
  if (state.importGeneration !== getDbImportGeneration()) clearProviderLiveModelsCache();
  const { generation, importGeneration } = state;
  const url = deriveModelsUrl(providerId);
  if (!url || (authProfile !== undefined && typeof authProfile !== "string")) return null;

  const routeId = routeScope(proxyOptions);
  const key = credentialScope(providerId, apiKey) + JSON.stringify([authProfile, binding, routeId]);
  const strict = proxyOptions?.strictProxy === true;
  // Manual refreshes always dispatch separately. Interactive reads can share
  // with one another without inheriting discovery's transient-failure policy.
  const lane = useCache ? (callerSignal || throwHttpErrors ? "interactive" : "ordinary") : null;
  const allowRecovery = lane === "ordinary" && !!connection && !!isCurrent && !strict;
  // Renew an active, fenced listing one cooldown before expiry. A transient
  // failure may reuse the remaining lifetime, never extend it: an expired list
  // would be mistaken for authoritative evidence against a newly released ID.
  const available = cached => {
    const now = Date.now();
    if (lane === "ordinary" && cached.retryAt > now) return true;
    return cached.expiresAt > now && (cached.models ? !allowRecovery || !cached.models.length
      || cached.expiresAt - now > ERROR_COOLDOWN_MS : lane === "ordinary");
  };
  let operation;
  if (lane) {
    const cached = cache.get(key);
    if (cached && available(cached)) {
      if (isCurrent && !await isCurrent(callerSignal)) return null;
      callerSignal?.throwIfAborted();
      if (cache.get(key) !== cached || importGeneration !== getDbImportGeneration()
        || routeId !== routeScope(proxyOptions) || !current()) return null;
      cache.delete(key);
      cache.set(key, cached);
      if (cached.expiresAt <= Date.now() || !cached.models || (!cached.models.length && !allowEmptyCatalog)) return null;
      return structuredClone(cached.models);
    }
    const group = pending.get(key);
    const active = group?.[lane];
    if (active && !active.controller.signal.aborted && active.order > group.published) operation = active;
  }

  // Count real transports, including forced, proxied and invalidated reads,
  // until settlement. Never evict an active identity to start untracked I/O.
  if (!operation && (state.inFlight >= MAX_CACHE_ENTRIES || pending.get(key)?.running.size >= MAX_READS_PER_IDENTITY)) {
    if (throwHttpErrors || strict) {
      throw Object.assign(new Error("Model catalog request capacity exceeded"), { status: 503 });
    }
    return null;
  }
  operation ||= startCatalog(key, lane, providerId, apiKey, url, { proxyOptions, authProfile, routeId, current, isCurrent, allowRecovery });
  const transportSignal = operation.controller.signal;
  try {
    const models = await waitForCatalogRead(operation, callerSignal);
    if (isCurrent && !await isCurrent(callerSignal)) return null;
    callerSignal?.throwIfAborted();
    if (generation !== state.generation || importGeneration !== getDbImportGeneration() || transportSignal.aborted || !current()) return null;
    if (isCurrent && operation.retained) {
      const installed = cache.get(key);
      if (installed?.models !== models || installed.expiresAt <= Date.now()) return null;
    }
    if (!models || (!models.length && !allowEmptyCatalog)) return null;
    return structuredClone(models);
  } catch (error) {
    callerSignal?.throwIfAborted();
    if (operation.invalidated || generation !== state.generation || importGeneration !== getDbImportGeneration() || !current()) return null;
    if (connection && catalogDenial(error)) throw error;
    const previous = operation.lastGood;
    if (allowRecovery && previous && await isCurrent(callerSignal) && current()
      && routeId === routeScope(proxyOptions) && importGeneration === getDbImportGeneration()
      && cache.get(key) === previous && previous.expiresAt > Date.now()) return structuredClone(previous.models);
    const httpError = Number.isInteger(error?.status);
    if ((httpError && throwHttpErrors) || (!httpError && strict)) throw error;
    return null;
  }
}

async function requestCatalog(providerId, apiKey, url, { proxyOptions, authProfile, signal, imported, onTimeout, routeId, current, isCurrent }) {
  let tid;
  try {
    const fetcher = selectAuthProfile(discoveryConfig(providers.get(providerId)), authProfile);
    // Later pages must use the same account route as the first dispatch.
    const route = fetcher.pagination && proxyOptions ? { ...proxyOptions } : proxyOptions;
    tid = setTimeout(onTimeout, TIMEOUT_MS);
    const authHeader = fetcher.authHeader || "Authorization";
    const authPrefix = fetcher.authPrefix ?? (authHeader.toLowerCase() === "authorization" ? "Bearer " : "");
    let pageUrl = new URL(url);
    const publicCatalog = authProfile === undefined && pageUrl.origin === PUBLIC_API_ORIGINS[providerId];
    const headers = {
      "Content-Type": "application/json",
      ...fetcher.headers,
      ...(publicCatalog ? { "User-Agent": KITSUNE_API_USER_AGENT } : {}),
      [authHeader]: `${authPrefix}${apiKey}`,
    };
    if (fetcher.pagination === "anthropic") pageUrl.searchParams.set("limit", "1000");
    if (fetcher.pagination === "google") pageUrl.searchParams.set("pageSize", "1000");
    const models = new Map();
    const cursors = new Set();
    const budget = { remaining: MAX_CATALOG_BYTES };
    const publisher = providerId === "claude" && authProfile !== "oauth" ? "anthropic" : providerId;
    let retried = false;
    for (;;) {
      if (isCurrent && !await isCurrent(signal)) return null;
      signal.throwIfAborted();
      if (!current() || imported !== getDbImportGeneration() || routeId !== routeScope(route)) return null;
      if (cursors.size >= MAX_CATALOG_PAGES) throw new Error("Catalog pagination exceeds page limit");
      let res;
      try {
        res = await proxyAwareFetch(pageUrl.toString(), {
          headers, cache: "no-store", signal,
          // Native x-api-key headers are not automatically stripped by fetch on
          // every redirect. A fixed catalog contract must not redirect its proof.
          redirect: "error",
        }, route);
      } catch (error) {
        // One transient dial retry across the entire read. Re-enter the same
        // page through its grant, route, cancellation and deadline checks.
        if (retried || signal.aborted || !retryableDial(error)) throw error;
        retried = true;
        await delay(DIAL_RETRY_MS, undefined, { signal });
        continue;
      }
      if (imported !== getDbImportGeneration() || !current()) {
        void res.body?.cancel().catch(() => {});
        return null;
      }
      await inspectCatalogResponse(publisher, res, signal);
      if (!res.ok) {
        const error = new Error(`Model catalog request failed (${res.status})`);
        error.status = res.status;
        if (retryVetoed(res)) error.retryable = false;
        if (error.status === 429 || error.status === 503) error.retryAt = retryAfterDateMs(res.headers.get("retry-after"));
        throw error;
      }
      const data = await readCatalogPage(res, signal, budget, fetcher.pagination, page => inspectCatalogPage(publisher, page));
      if (isCurrent && !await isCurrent(signal)) return null;
      signal.throwIfAborted();
      if (!current() || imported !== getDbImportGeneration() || routeId !== routeScope(route)) return null;
      // OpenAI-style { data: [...] }, { models: [...] }, or a bare array.
      const rows = Array.isArray(data) ? data : (data?.data ?? data?.models);
      if (!Array.isArray(rows)) throw new Error("Invalid catalog model list");
      for (const row of rows) {
        const model = parseModel(providerId, fetcher.type, row);
        if (model) addModel(models, model);
      }
      const hasMore = data.has_more ?? data.hasMore;
      if (fetcher.pagination === "anthropic" && cursors.size && hasMore == null) throw new Error("Missing catalog termination flag");
      const next = data.nextPageToken ?? data.next_page_token;
      if (!hasMore && (next == null || next === "")) break;
      const cursor = hasMore ? data.last_id ?? data.lastId : next;
      if (typeof cursor !== "string" || !cursor.trim() || cursors.has(cursor)
        || (hasMore && cursor !== rows.at(-1)?.id)) throw new Error("Incomplete catalog pagination");
      cursors.add(cursor);
      // Only advance a cursor on the registry-owned origin; never follow an
      // upstream-supplied next URL with this connection's credentials.
      pageUrl = new URL(url);
      if (fetcher.pagination === "google") {
        pageUrl.searchParams.set("pageSize", "1000");
        pageUrl.searchParams.set("pageToken", cursor);
      } else {
        pageUrl.searchParams.set("limit", "1000");
        pageUrl.searchParams.set("after_id", cursor);
      }
    }
    return [...models.values()];
  } finally {
    clearTimeout(tid);
  }
}

export function clearProviderLiveModelsCache() {
  cache.clear();
  state.cacheBytes = 0;
  state.generation++;
  state.importGeneration = getDbImportGeneration();
  for (const key of [...pending.keys()]) invalidatePending(key);
}
