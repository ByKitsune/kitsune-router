import { buildClineHeaders } from "../shared/clineAuth.js";
import { proxyAwareFetch } from "../utils/proxyFetch.js";
import { isAccountRoutingFailure } from "../utils/accountTransport.js";
import { retryVetoed } from "../config/accountTransport.js";
import { MODEL_CATALOG_TIMEOUT_MS } from "../config/modelCatalog.js";
import { catalogModelFields, catalogRouteOptions, readCatalogPage, shareCatalogRead } from "../utils/modelCatalog.js";
import { getDbImportGeneration } from "../../src/lib/db/helpers/importGeneration.js";
import { catalogAllowed, catalogDenial, catalogIdentity, inspectCatalogPage, inspectCatalogResponse } from "./catalogAccess.js";
import { getRefreshProxyKey } from "./tokenRefresh/dedup.js";
import { refreshPolicy, validToken } from "./tokenRefresh/grant.js";

const MODELS_URL = "https://api.cline.bot/api/v1/models";
// Cline publishes clinePass[] and free[] separately from the account catalog.
// The recommendation feed is public: never attach OAuth or API-key headers.
const RECOMMENDATIONS_URL = "https://api.cline.bot/api/v1/ai/cline/recommended-models";
const PASS_PREFIX = "cline-pass/";

export function isClinePassModel(id) {
  return id.startsWith(PASS_PREFIX);
}

function listedModels(rows, pass) {
  if (!Array.isArray(rows)) return null;
  const models = new Map();
  for (const row of rows) {
    const id = row?.id;
    if (typeof id !== "string" || !id.trim() || id !== id.trim() || id === PASS_PREFIX) return null;
    if (isClinePassModel(id) !== pass || models.has(id)) continue;
    const name = typeof row.name === "string" && row.name.trim() ? row.name : id;
    models.set(id, { id, name, ...catalogModelFields(row) });
  }
  return models;
}

async function resolveCatalog(provider, credentials, options) {
  const { signal, isCurrent, importRevision } = options;
  signal?.throwIfAborted();
  const token = credentials?.apiKey || credentials?.accessToken;
  if (!validToken(token) || !catalogAllowed(credentials, provider)) return null;
  const pass = provider === "clinepass";
  const generation = getDbImportGeneration();
  const identity = catalogIdentity(credentials, importRevision);
  const selected = refreshPolicy(credentials, options.proxyOptions);
  const route = selected ? Object.freeze({ ...selected }) : null;
  const routeId = getRefreshProxyKey(catalogRouteOptions(route));
  const current = () => generation === getDbImportGeneration() && catalogAllowed(credentials, provider)
    && identity === catalogIdentity(credentials, importRevision) && routeId === getRefreshProxyKey(catalogRouteOptions(route));

  async function read(feed) {
    if (isCurrent && !await isCurrent(signal)) return null;
    signal?.throwIfAborted();
    if (!current()) return null;
    const url = feed ? RECOMMENDATIONS_URL : MODELS_URL;
    const key = `${provider}:${feed}:${generation}:${identity}:${routeId}`;
    try {
      const rows = await shareCatalogRead(key, signal, MODEL_CATALOG_TIMEOUT_MS, async transport => {
        const headers = { Accept: "application/json" };
        if (!feed) {
          if (credentials.apiKey) headers.Authorization = `Bearer ${token}`;
          else Object.assign(headers, buildClineHeaders(token));
        }
        const response = await proxyAwareFetch(url, {
          method: "GET", headers, signal: transport, redirect: "error", cache: "no-store",
        }, route);
        if (!feed) await inspectCatalogResponse(provider, response, transport);
        if (!response.ok || response.redirected || transport.aborted) {
          if (feed) void response.body?.cancel().catch(() => {});
          transport.throwIfAborted();
          // An unavailable public feed can fall back to the account endpoint.
          // A refusal or retry veto is not permission for another dispatch.
          if (!feed || response.redirected || retryVetoed(response) || [401, 403, 429].includes(response.status)) return null;
          return new Map();
        }
        const data = await readCatalogPage(response, transport, undefined, undefined,
          feed ? undefined : page => inspectCatalogPage(provider, page));
        const list = feed ? data?.[pass ? "clinePass" : "free"] : Array.isArray(data) ? data : data?.data;
        return listedModels(list, pass) ?? (feed ? new Map() : null);
      });
      return rows;
    } catch (error) {
      signal?.throwIfAborted();
      if (catalogDenial(error) || isAccountRoutingFailure(error)) throw error;
      return feed && error?.name !== "TimeoutError" ? new Map() : null;
    }
  }

  const models = await read(pass);
  if (!models || !current()) return null;
  let result = models;
  if (pass && !models.size) result = await read(false);
  if (!pass) {
    // A failed additive feed cannot erase a complete authenticated listing.
    const free = await read(true);
    if (free?.size) {
      result = new Map(models);
      for (const [id, row] of free) if (!result.has(id)) result.set(id, row);
    }
  }
  if (isCurrent && !await isCurrent(signal)) return null;
  signal?.throwIfAborted();
  return result?.size && current() ? { models: structuredClone([...result.values()]) } : null;
}

export function resolveClinepassModels(credentials, options = {}) {
  return resolveCatalog("clinepass", credentials, options);
}

export function resolveClineModels(credentials, options = {}) {
  return resolveCatalog("cline", credentials, options);
}
