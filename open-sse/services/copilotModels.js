/**
 * GitHub Copilot model catalog fetcher.
 *
 * Calls Copilot's `GET /models` endpoint to get the live catalog for an
 * authenticated account, so `/v1/models` reflects what the account can
 * actually use, including new releases and account-specific availability, instead of
 * the hand-maintained static registry, which inevitably lags behind.
 *
 * Returns policy-enabled chat and embedding rows. The public model projection
 * filters by service kind; a picker hint alone is not an account denial.
 */

import { proxyAwareFetch } from "../utils/proxyFetch.js";
import { GITHUB_COPILOT } from "../config/appConstants.js";
import { refreshCopilotToken } from "./tokenRefresh.js";
import { copilotCatalog, copilotFormats, copilotScope, copilotToken } from "./copilotWire.js";
import { EFFORT_LEVELS } from "../translator/concerns/thinking.js";
import { FORMATS } from "../translator/formats.js";
import { refreshPolicy, validToken } from "./tokenRefresh/grant.js";
import { safeRefreshErrorType } from "../utils/oauthDiagnostics.js";
import {
  MODEL_CATALOG_CACHE_TTL_MS,
  MODEL_CATALOG_MAX_BYTES,
  MODEL_CATALOG_MAX_CACHE_BYTES,
  MODEL_CATALOG_MAX_CACHE_ENTRIES,
} from "../config/modelCatalog.js";
import { readModelCatalogResponse } from "../utils/modelCatalog.js";
import { getDbImportGeneration } from "../../src/lib/db/helpers/importGeneration.js";

const MODELS_URL = "https://api.githubcopilot.com/models";
const FETCH_TIMEOUT_MS = 10_000;

const catalogCache = copilotCatalog.entries;
const efforts = new Set([...EFFORT_LEVELS, "none", "auto", "ultra"]);

function removeCached(key) {
  const entry = catalogCache.get(key);
  if (entry) copilotCatalog.bytes -= entry.bytes;
  catalogCache.delete(key);
}

function sweepExpired() {
  const now = Date.now();
  for (const [key, entry] of catalogCache) if (entry.expiresAt <= now) removeCached(key);
}

function remember(key, result, routes) {
  const bytes = Buffer.byteLength(JSON.stringify(result));
  sweepExpired();
  removeCached(key);
  if (bytes > MODEL_CATALOG_MAX_CACHE_BYTES) return;
  while (catalogCache.size >= MODEL_CATALOG_MAX_CACHE_ENTRIES || copilotCatalog.bytes + bytes > MODEL_CATALOG_MAX_CACHE_BYTES) {
    removeCached(catalogCache.keys().next().value);
  }
  catalogCache.set(key, { ...result, routes, bytes, expiresAt: Date.now() + MODEL_CATALOG_CACHE_TTL_MS });
  copilotCatalog.bytes += bytes;
}

function buildHeaders(token) {
  return {
    "Authorization": `Bearer ${token}`,
    "Content-Type": "application/json",
    "Copilot-Integration-Id": "vscode-chat",
    "editor-version": `vscode/${GITHUB_COPILOT.VSCODE_VERSION}`,
    "editor-plugin-version": `copilot-chat/${GITHUB_COPILOT.COPILOT_CHAT_VERSION}`,
    "user-agent": GITHUB_COPILOT.USER_AGENT,
    "x-github-api-version": GITHUB_COPILOT.API_VERSION,
  };
}

async function fetchCatalogRaw(token, signal, proxyOptions = null) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  try {
    requestSignal.throwIfAborted();
    const response = await proxyAwareFetch(MODELS_URL, {
      method: "GET",
      redirect: "error",
      headers: buildHeaders(token),
      cache: "no-store",
      signal: requestSignal,
    }, proxyOptions);
    if (requestSignal.aborted || !response.ok || response.status === 206 || response.headers.has("content-range")) {
      void response.body?.cancel().catch(() => {});
      requestSignal.throwIfAborted();
      const err = new Error(`Copilot /models returned ${response.status}`);
      err.status = response.status;
      throw err;
    }
    const budget = { remaining: MODEL_CATALOG_MAX_BYTES };
    const data = await readModelCatalogResponse(response, requestSignal, budget);
    const length = response.headers.get("content-length");
    const encoding = response.headers.get("content-encoding");
    if (length !== null && (!encoding || encoding.toLowerCase() === "identity") &&
      (!/^\d+$/.test(length) || Number(length) !== MODEL_CATALOG_MAX_BYTES - budget.remaining)) return null;
    if (!Array.isArray(data?.data) || data.error || data.has_more === true || data.nextPageToken || data.next_page_token
      || data.partial === true || data.complete === false) return null;
    return data.data;
  } finally {
    clearTimeout(timeoutId);
  }
}

function tokenLimit(value) {
  if (typeof value === "string" && /^\d+$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

// Only publish typed fields, never arbitrary account, billing or endpoint data.
// https://github.com/microsoft/vscode/blob/main/extensions/copilot/src/platform/endpoint/common/endpointProvider.ts
function expandCatalog(raw) {
  const models = [];
  const routes = new Map();
  const seen = new Set();
  let complete = true;
  for (const row of raw) {
    const id = row?.id;
    const type = row?.capabilities?.type;
    if (typeof id !== "string" || !id || /\s/.test(id) || typeof type !== "string" || !type ||
      (row.policy != null && typeof row.policy.state !== "string")) {
      complete = false;
      continue;
    }
    if (seen.has(id) || (row.policy && row.policy.state !== "enabled")) continue;
    const name = typeof row.name === "string" && row.name ? row.name : id;
    if (type === "embeddings") {
      seen.add(id);
      models.push({ id, name, kind: "embedding" });
      continue;
    }
    if (type !== "chat") continue;
    let formats;
    if (row.supported_endpoints !== undefined) {
      if (!Array.isArray(row.supported_endpoints) || !row.supported_endpoints.every(value => typeof value === "string")) {
        complete = false;
        continue;
      }
      formats = copilotFormats(id, row.supported_endpoints);
      if (!formats.length) continue; // WebSocket-only routes are not HTTP Responses.
    }
    seen.add(id);

    const { limits, supports } = row.capabilities;
    const contextLength = tokenLimit(limits?.max_context_window_tokens);
    const maxInputTokens = tokenLimit(limits?.max_prompt_tokens);
    const maxOutputTokens = tokenLimit(limits?.max_output_tokens);
    const caps = {};
    if (contextLength) caps.contextWindow = contextLength;
    if (maxInputTokens) caps.maxInput = maxInputTokens;
    if (maxOutputTokens) caps.maxOutput = maxOutputTokens;
    if (typeof supports?.vision === "boolean") caps.vision = supports.vision;
    if (typeof supports?.tool_calls === "boolean") caps.tools = supports.tool_calls;
    if (typeof supports?.thinking === "boolean") caps.reasoning = supports.thinking;
    const levels = supports?.reasoning_effort;
    if (Array.isArray(levels) && levels.length <= efforts.size && levels.every(level => efforts.has(level))) {
      caps.thinkingEfforts = Object.freeze([...new Set(levels)]);
      caps.thinkingEffortSupported = levels.length > 0 && caps.reasoning !== false;
      if (caps.thinkingEffortSupported) {
        caps.reasoning = true;
        // The account's OpenAI-wire enum wins over heuristic vendor dialects.
        // E.g. a name containing "reasoner" does not imply DeepSeek's high/max mapping.
        if (!formats?.includes(FORMATS.CLAUDE) && !/claude/i.test(id)) {
          caps.thinkingFormat = FORMATS.OPENAI;
          caps.thinkingCanDisable = levels.includes("none");
        }
      }
    }

    routes.set(id, {
      formats, capabilities: Object.freeze(caps),
      streaming: typeof supports?.streaming === "boolean" ? supports.streaming : undefined,
    });
    models.push({
      id, name,
      ...(Object.keys(caps).length > 0 ? { capabilities: caps } : {}),
      ...(contextLength ? { contextLength } : {}),
      ...(maxInputTokens ? { maxInputTokens } : {}),
      ...(maxOutputTokens ? { maxOutputTokens } : {}),
    });
  }
  return { models, routes, complete };
}

/**
 * Resolve the live Copilot model catalog for a connection.
 *
 * @param {object} credentials Connection record (accessToken, refreshToken,
 *   providerSpecificData {copilotToken, copilotTokenExpiresAt}).
 * @param {object} [options]
 * @param {boolean} [options.forceRefresh] Bypass the per-credential cache.
 * @param {boolean} [options.allowRefresh] Set false for read-only public discovery.
 * @param {object}  [options.log] Logger.
 * @param {function} [options.onCredentialsRefreshed] Persist a refreshed
 *   Copilot token back to your store. Called with `{ copilotToken,
 *   copilotTokenExpiresAt }` whenever a 401 triggers a refresh.
 * @returns {Promise<{ models: object[] } | null>}
 */
export async function resolveCopilotModels(credentials, options = {}) {
  if (options.signal?.aborted) return null;
  const token = copilotToken(credentials) || credentials?.accessToken;
  if (!validToken(token)) {
    options.log?.debug?.("COPILOT_MODELS", "No copilotToken/accessToken; skipping live fetch");
    return null;
  }

  if (copilotCatalog.imported !== getDbImportGeneration()) clearCopilotModelCache();

  const epoch = copilotCatalog.generation;
  const imported = copilotCatalog.imported;
  const scope = copilotScope(credentials, options.proxyOptions);
  const allowRefresh = options.allowRefresh !== false;
  let key = `${scope}:${allowRefresh}`;
  const selectedPolicy = refreshPolicy(credentials, options.proxyOptions);
  const proxyOptions = selectedPolicy ? { ...selectedPolicy } : null;
  const accessToken = credentials.accessToken;
  const unchanged = () => !options.signal?.aborted && epoch === copilotCatalog.generation
    && imported === getDbImportGeneration() && scope === copilotScope(credentials, options.proxyOptions);
  sweepExpired();
  if (!options.forceRefresh) {
    const cached = catalogCache.get(key);
    if (cached) return structuredClone({ models: cached.models, complete: cached.complete });
  }

  let raw;
  try {
    raw = await fetchCatalogRaw(token, options.signal, proxyOptions);
  } catch (err) {
    if (err?.message?.includes("strictProxy=true")) throw err;
    if (!unchanged()) return null;
    if (err?.status === 401 || err?.status === 403) removeCached(key);
    // A policy denial is not an expired service token. Public discovery
    // cannot acquire a token, including on unauthorized responses.
    if (allowRefresh && err?.status === 401 && accessToken) {
      options.log?.info?.("COPILOT_MODELS", `Got ${err.status}; refreshing Copilot token`);
      let refreshed;
      try {
        refreshed = await refreshCopilotToken(accessToken, options.log, proxyOptions, options.signal);
      } catch (error) {
        if (error?.message?.includes("strictProxy=true")) throw error;
        options.log?.warn?.("COPILOT_MODELS", `Token refresh failed: ${safeRefreshErrorType(error)}`);
        return null;
      }
      if (!unchanged()) return null;
      if (validToken(refreshed?.token)) {
        if (typeof options.onCredentialsRefreshed === "function") {
          try {
            const committed = await options.onCredentialsRefreshed({
              copilotToken: refreshed.token,
              copilotTokenExpiresAt: refreshed.expiresAt,
            });
            if (committed === false) return null;
          } catch (e) {
            options.log?.warn?.("COPILOT_MODELS", `onCredentialsRefreshed failed: ${safeRefreshErrorType(e)}`);
            return null;
          }
        }
        if (!unchanged()) return null;
        try {
          raw = await fetchCatalogRaw(refreshed.token, options.signal, proxyOptions);
          // An old service token must not inherit the replacement's evidence.
          key = `${copilotScope({ ...credentials, copilotToken: refreshed.token }, proxyOptions)}:${allowRefresh}`;
        } catch (err2) {
          if (err2?.message?.includes("strictProxy=true")) throw err2;
          options.log?.warn?.("COPILOT_MODELS", `Retry after refresh failed: ${safeRefreshErrorType(err2)}`);
          return null;
        }
      } else {
        options.log?.warn?.("COPILOT_MODELS", "Token refresh did not return a token");
        return null;
      }
    } else {
      options.log?.warn?.("COPILOT_MODELS", `Live model fetch failed: ${safeRefreshErrorType(err)}`);
      return null;
    }
  }

  if (!unchanged() || !raw) return null;

  const { models, routes, complete } = expandCatalog(raw);
  if (!models.length && !complete) return null;

  const result = { models, complete };
  remember(key, result, routes);
  return structuredClone(result);
}

export function clearCopilotModelCache() {
  catalogCache.clear();
  copilotCatalog.confirmed.clear();
  copilotCatalog.bytes = 0;
  copilotCatalog.generation++;
  copilotCatalog.imported = getDbImportGeneration();
}
