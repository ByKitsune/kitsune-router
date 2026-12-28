import { createHash } from "node:crypto";
import { proxyAwareFetch } from "../utils/proxyFetch.js";
import { getDbImportGeneration } from "../../src/lib/db/helpers/importGeneration.js";
import { catalogAllowed, catalogDenial, catalogIdentity, inspectCatalogPage, inspectCatalogResponse } from "./catalogAccess.js";
import { catalogModelFields, catalogRouteOptions, readCatalogPage, shareCatalogRead } from "../utils/modelCatalog.js";
import { MODEL_CATALOG_MAX_CACHE_BYTES } from "../config/modelCatalog.js";
import { refreshPolicy, validToken } from "./tokenRefresh/grant.js";
import { isAccountRoutingFailure } from "../utils/accountTransport.js";
import { getRefreshProxyKey } from "./tokenRefresh/dedup.js";
import { KIMCHI_USER_AGENT } from "../config/clientVersions.js";
import { KIMCHI_API_BASE, KIMCHI_CATALOG_CONFIG, KIMCHI_ORGANIZATION_HEADER,
  normalizeKimchiEndpoint, readKimchiOrganizationId, readKimchiToken } from "../config/kimchiConfig.js";

export const KIMCHI_API = KIMCHI_API_BASE;
// KIMCHI_USER_AGENT is single-sourced from open-sse/config/clientVersions.js
// (verified 2026-08-25 against kimchi.dev landing page + getkimchi/kimchi repo).
// Re-exported here for legacy callers that import from this module.
export { KIMCHI_USER_AGENT };

const cache = globalThis[Symbol.for("kitsunerouter.kimchi.catalog")] ??= {
  entries: new Map(), bytes: 0, generation: 0, imported: getDbImportGeneration(),
};

export function buildKimchiModelsUrl(endpoint) {
  return `${normalizeKimchiEndpoint(endpoint)}/v1/models/metadata?include_in_cli=true`;
}

function cacheKey(credentials, options, route) {
  const endpoint = normalizeKimchiEndpoint(credentials.providerSpecificData?.kimchiEndpoint || options.endpoint);
  const policy = getRefreshProxyKey(catalogRouteOptions(route, endpoint));
  const registration = credentials.id ? credentials : credentials._writeFence?.connection
    ?? credentials._healthWriteFence?.connection ?? credentials._connection ?? credentials;
  const revision = options.importRevision ?? credentials._writeFence?.importRevision ?? credentials._healthWriteFence?.importRevision;
  return createHash("sha256").update(JSON.stringify([
    catalogIdentity(registration, revision), readKimchiToken(credentials), readKimchiOrganizationId(credentials), endpoint, policy,
  ])).digest("hex");
}

function forget(key) {
  const entry = cache.entries.get(key);
  if (entry) cache.bytes -= entry.bytes;
  cache.entries.delete(key);
}

function remember(key, result) {
  forget(key);
  const bytes = Buffer.byteLength(JSON.stringify(result));
  if (bytes > MODEL_CATALOG_MAX_CACHE_BYTES) return;
  while (cache.entries.size >= KIMCHI_CATALOG_CONFIG.maxEntries || cache.bytes + bytes > MODEL_CATALOG_MAX_CACHE_BYTES) {
    forget(cache.entries.keys().next().value);
  }
  const byId = new Map(result.models.map(model => [model.id, model]));
  cache.entries.set(key, { result, bytes, byId });
  cache.bytes += bytes;
}

function tokenLimit(value) {
  if (typeof value === "string" && /^\d+$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function toModelKind(inputModalities) {
  return Array.isArray(inputModalities) && inputModalities.includes("image")
    ? "imageToText"
    : "llm";
}

export function normalizeKimchiModel(item) {
  if (!item || typeof item !== "object") return null;
  const id = item.slug ?? item.id ?? item.model ?? item.name;
  if (typeof id !== "string" || id.trim() === "") return null;

  const fields = catalogModelFields(item);
  const inputModalities = fields.input_modalities;
  const contextLength = tokenLimit(item.limits?.context_window ?? item.contextLength ?? item.context_length);
  const maxOutputTokens = tokenLimit(item.limits?.max_output_tokens ?? item.maxOutputTokens ?? item.max_output_tokens);
  const upstreamProvider = typeof item.provider === "string" ? item.provider : "";
  const reasoning = typeof item.reasoning === "boolean" ? item.reasoning : undefined;
  const kind = toModelKind(inputModalities);

  const model = {
    ...fields,
    id: id.trim(),
    name: [item.display_name, item.displayName, item.name, id].find(value => typeof value === "string" && value.trim()).trim(),
    provider: upstreamProvider,
    upstreamProvider,
    ...(reasoning !== undefined ? { reasoning } : {}),
    ...(inputModalities ? { inputModalities } : {}),
    kind,
    type: kind,
    capabilities: {
      ...(inputModalities ? { vision: inputModalities.includes("image") } : {}),
      ...(reasoning !== undefined ? { reasoning } : {}),
      ...(contextLength ? { contextWindow: contextLength } : {}),
      ...(maxOutputTokens ? { maxOutput: maxOutputTokens } : {}),
      ...(upstreamProvider ? { upstreamProvider } : {}),
    },
    ...(contextLength ? { contextLength } : {}),
    ...(maxOutputTokens ? { maxOutputTokens } : {}),
  };

  if (upstreamProvider === "anthropic") {
    model.compat = { supportsReasoningEffort: false, cacheControlFormat: "anthropic" };
  }

  return model;
}

export function getCachedKimchiModelMetadata(modelId, credentials, options = {}) {
  if (!modelId || !readKimchiToken(credentials) || !catalogAllowed(credentials, "kimchi")
    || cache.imported !== getDbImportGeneration()) return null;
  const key = cacheKey(credentials, options, refreshPolicy(credentials, options.proxyOptions));
  const entry = cache.entries.get(key);
  if (!entry) return null;
  if (entry.result.expiresAt <= Date.now()) { forget(key); return null; }
  // Never hand a caller a mutable reference used by the inference executor.
  const model = entry.byId.get(modelId);
  return model ? structuredClone(model) : null;
}

export async function resolveKimchiModels(credentials, options = {}) {
  options.signal?.throwIfAborted();
  const token = readKimchiToken(credentials);
  if (!validToken(token) || !catalogAllowed(credentials, "kimchi")) return null;
  if (cache.imported !== getDbImportGeneration()) clearKimchiCatalog();
  const { generation, imported } = cache;
  const endpoint = credentials.providerSpecificData?.kimchiEndpoint || options.endpoint;
  const organizationId = readKimchiOrganizationId(credentials);
  const selected = refreshPolicy(credentials, options.proxyOptions);
  const route = selected ? Object.freeze({ ...selected }) : null;
  const key = cacheKey(credentials, options, route);
  const current = () => imported === getDbImportGeneration() && generation === cache.generation
    && catalogAllowed(credentials, "kimchi") && key === cacheKey(credentials, options, route);
  if (options.isCurrent && !await options.isCurrent(options.signal)) return null;
  options.signal?.throwIfAborted();
  if (!current()) return null;
  const cached = cache.entries.get(key);
  if (!options.forceRefresh && cached?.result.expiresAt > Date.now()) return structuredClone(cached.result);

  try {
    const result = await shareCatalogRead(`kimchi:${generation}:${imported}:${key}`, options.signal, KIMCHI_CATALOG_CONFIG.fetchTimeoutMs, async signal => {
      const response = await proxyAwareFetch(buildKimchiModelsUrl(endpoint), {
        method: "GET", redirect: "error", cache: "no-store", signal,
        headers: {
          Accept: "application/json", Authorization: `Bearer ${token}`, "User-Agent": KIMCHI_USER_AGENT,
          ...(organizationId ? { [KIMCHI_ORGANIZATION_HEADER]: organizationId } : {}),
        },
      }, route);
      await inspectCatalogResponse("kimchi", response, signal);
      if (!response.ok) {
        if (current() && (response.status === 401 || response.status === 403)) forget(key);
        return null;
      }
      const data = await readCatalogPage(response, signal, undefined, undefined, page => inspectCatalogPage("kimchi", page));
      if (!Array.isArray(data?.models)) return null;
      const rows = new Map();
      for (const item of data.models) {
        const model = normalizeKimchiModel(item);
        if (!model) return null;
        if (!rows.has(model.id)) rows.set(model.id, model);
      }
      if (options.isCurrent && !await options.isCurrent(signal)) return null;
      signal.throwIfAborted();
      if (!current()) return null;
      const entry = { expiresAt: Date.now() + KIMCHI_CATALOG_CONFIG.ttlMs, models: [...rows.values()], rawModels: data.models };
      remember(key, entry);
      return entry;
    });
    if (options.isCurrent && !await options.isCurrent(options.signal)) return null;
    options.signal?.throwIfAborted();
    if (!result || !current() || result.expiresAt <= Date.now()) return null;
    return structuredClone(result);
  } catch (error) {
    options.signal?.throwIfAborted();
    if (!current()) return null;
    if (catalogDenial(error)) { forget(key); throw error; }
    if (isAccountRoutingFailure(error) || error?.message?.includes("strictProxy=true")) throw error;
    options.log?.warn?.("KIMCHI_MODELS", "Live model catalog unavailable");
    return null;
  }
}

export function clearKimchiCatalog() {
  cache.entries.clear();
  cache.bytes = 0;
  cache.generation++;
  cache.imported = getDbImportGeneration();
}
