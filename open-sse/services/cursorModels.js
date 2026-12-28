/**
 * Cursor live model catalog fetcher.
 *
 * Cursor exposes the account-specific model picker through the AgentService
 * `GetUsableModels` Connect RPC. Unlike the static provider registry, this
 * includes models newly enabled for the account and omits unavailable ones.
 */

import crypto from "crypto";
import http2 from "http2";
import { PROVIDER_OAUTH } from "../providers/index.js";
import { buildCursorHeaders } from "../utils/cursorChecksum.js";
import { completeCursorBody, cursorProtocolError, cursorString, decodeMessage } from "../utils/cursorProtobuf.js";
import { completeErrorFraming } from "../utils/error.js";
import { getEnvProxyUrl, proxyAwareFetch } from "../utils/proxyFetch.js";
import { getAccountRoutingPolicy, hasAccountProxyPolicy } from "../utils/accountTransport.js";
import { readMediaBody } from "../utils/mediaBody.js";
import { createRefreshOperation, getRefreshProxyKey, waitForRefresh } from "./tokenRefresh/dedup.js";
import {
  MODEL_CATALOG_CACHE_TTL_MS,
  MODEL_CATALOG_MAX_BYTES,
  MODEL_CATALOG_MAX_CACHE_BYTES,
  MODEL_CATALOG_MAX_CACHE_ENTRIES,
} from "../config/modelCatalog.js";
import { getDbImportGeneration } from "../../src/lib/db/helpers/importGeneration.js";

const FETCH_TIMEOUT_MS = 10_000;

// agent.v1.ModelDetails protobuf field numbers.
const MODEL_ID_FIELD = 1;
const DISPLAY_MODEL_ID_FIELD = 3;
const DISPLAY_NAME_FIELD = 4;
const DISPLAY_NAME_SHORT_FIELD = 5;
const RESPONSE_MODELS_FIELD = 1;

/** @type {Map<string, { expiresAt: number, value: string, bytes: number }>} */
const catalogCache = new Map();
const inFlight = new Map();
let cacheBytes = 0;
let cacheGeneration = 0;
let importedGeneration = getDbImportGeneration();

function getCursorModelsUrl() {
  const config = PROVIDER_OAUTH.cursor;
  if (!config?.agentEndpoint || !config?.modelsEndpoint) return null;
  return `${config.agentEndpoint.replace(/\/$/, "")}${config.modelsEndpoint}`;
}

function cacheKey(credentials, proxyOptions) {
  return crypto.createHash("sha256").update(JSON.stringify([
    getCursorModelsUrl(), credentials?.id || credentials?.connectionId || null,
    credentials?.accessToken, credentials?.providerSpecificData?.machineId,
    credentials?.providerSpecificData?.ghostMode !== false,
    getRefreshProxyKey(proxyOptions),
    proxyOptions?.proxyPoolId ?? proxyOptions?.connectionProxyPoolId ?? null,
  ])).digest("hex");
}

function forget(key) {
  const previous = catalogCache.get(key);
  if (!previous) return;
  cacheBytes -= previous.bytes;
  catalogCache.delete(key);
}

function remember(key, result) {
  const value = JSON.stringify(result);
  const bytes = Buffer.byteLength(value);
  if (bytes > MODEL_CATALOG_MAX_CACHE_BYTES) return;
  forget(key);
  catalogCache.set(key, { value, bytes, expiresAt: Date.now() + MODEL_CATALOG_CACHE_TTL_MS });
  cacheBytes += bytes;
  while (catalogCache.size > MODEL_CATALOG_MAX_CACHE_ENTRIES || cacheBytes > MODEL_CATALOG_MAX_CACHE_BYTES) {
    forget(catalogCache.keys().next().value);
  }
}

/**
 * Decode Cursor's `agent.v1.GetUsableModelsResponse` protobuf payload.
 * The response contains repeated `agent.v1.ModelDetails` messages in field 1.
 */
export function parseCursorUsableModels(payload) {
  const response = decodeMessage(payload);
  const seen = new Set();
  const models = [];

  for (const entry of response.get(RESPONSE_MODELS_FIELD) || []) {
    if (entry.wireType !== 2) throw cursorProtocolError("invalid model entry");
    const detail = decodeMessage(entry.value);
    const id = cursorString(detail, MODEL_ID_FIELD).trim();
    // Validate all declared string fields before deduplication. A malformed
    // duplicate is still a corrupt catalog, not permission to cache a prefix.
    const display = cursorString(detail, DISPLAY_NAME_FIELD).trim();
    const short = cursorString(detail, DISPLAY_NAME_SHORT_FIELD).trim();
    const picker = cursorString(detail, DISPLAY_MODEL_ID_FIELD).trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    models.push({ id, name: display || short || picker || id });
  }

  return models;
}

/**
 * agent.api5.cursor.sh is HTTP/2-only; Node fetch/undici cannot speak h2.
 * Unary GetUsableModels uses an unframed protobuf body (application/proto).
 */
function http2PostProto(url, headers, body, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const chunks = [];
    let bytes = 0;
    let responseHeaders = {};
    let settled = false;
    let client;
    let req;
    const onAbort = () => finish(reject, signal.reason);
    const finish = (callback, value, complete = false) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", onAbort);
      chunks.length = 0;
      if (!complete) {
        try { req?.close?.(http2.constants?.NGHTTP2_CANCEL); } catch {}
        try { req?.destroy?.(); } catch {}
        try { client?.destroy?.(); } catch {}
      }
      try { client?.close(); } catch {}
      callback(value);
    };
    const onError = error => finish(reject, error);
    const onClose = () => finish(reject, new Error("Cursor catalog transport closed before completion"));
    try {
      const urlObj = new URL(url);
      client = http2.connect(`https://${urlObj.host}`);
      client.on("error", onError);
      client.on("close", onClose);
      req = client.request({
        ":method": "POST",
        ":path": urlObj.pathname,
        ":authority": urlObj.host,
        ":scheme": "https",
        ...headers,
      });
      req.on("response", (hdrs) => {
        responseHeaders = hdrs;
        const status = Number(hdrs[":status"]);
        if (status !== 200) finish(resolve, { status });
      });
      req.on("data", (chunk) => {
        if (settled) return;
        bytes += chunk.byteLength;
        if (bytes > MODEL_CATALOG_MAX_BYTES) return onError(new Error("Cursor catalog exceeds size limit"));
        chunks.push(chunk);
      });
      req.on("end", () => {
        if (settled) return;
        if (!completeCursorBody(responseHeaders, bytes)) return onError(cursorProtocolError("incomplete catalog"));
        const body = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, bytes);
        finish(resolve, { status: Number(responseHeaders[":status"] || 0), body }, true);
      });
      req.on("error", onError);
      req.on("aborted", onClose);
      req.on("close", onClose);
      signal.addEventListener("abort", onAbort, { once: true });
      signal.throwIfAborted();
      req.end(body?.length ? Buffer.from(body) : undefined);
    } catch (error) {
      onError(error);
    }
  });
}

async function waitForResponse(pending, signal) {
  let aborted = false;
  let onAbort;
  const cancellation = new Promise((_, reject) => {
    onAbort = () => { aborted = true; reject(signal.reason); };
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  const operation = Promise.resolve(pending).then(response => {
    if (aborted) void response?.body?.cancel?.().catch(() => {});
    return response;
  });
  try { return await Promise.race([operation, cancellation]); }
  finally { signal.removeEventListener("abort", onAbort); }
}

async function fetchCursorCatalog(credentials, signal, proxyOptions, url) {
  const accessToken = credentials?.accessToken;
  const machineId = credentials?.providerSpecificData?.machineId;
  if (!accessToken || !machineId || !url) return null;

  const headers = {
    ...buildCursorHeaders(accessToken, machineId, credentials?.providerSpecificData?.ghostMode !== false),
    // Connect unary calls use an unframed protobuf body, unlike Cursor chat's
    // streaming `application/connect+proto` endpoint.
    accept: "application/proto",
    "content-type": "application/proto",
  };
  delete headers["connect-accept-encoding"];
  delete headers["connect-protocol-version"];

  // Preserve Cursor's native HTTP/2 path only when no account proxy is configured.
  // A configured proxy/relay must carry this credentialed unary RPC too.
  let response;
  if (hasAccountProxyPolicy(proxyOptions)) {
    const res = await waitForResponse(proxyAwareFetch(url, {
      method: "POST",
      redirect: "error",
      headers,
      body: new Uint8Array(),
      signal,
    }, proxyOptions), signal);
    if (res.status !== 200) {
      void res.body?.cancel().catch(() => {});
      const error = new Error(`Cursor GetUsableModels returned ${res.status}`);
      error.status = res.status;
      throw error;
    }
    const body = await readMediaBody(res, { signal, maxBytes: MODEL_CATALOG_MAX_BYTES, timeoutMs: FETCH_TIMEOUT_MS });
    if (!completeErrorFraming(res, body.byteLength)) throw cursorProtocolError("incomplete catalog");
    response = { status: res.status, body };
  } else {
    response = await http2PostProto(url, headers, new Uint8Array(), signal);
  }
  if (response.status !== 200) {
    const error = new Error(`Cursor GetUsableModels returned ${response.status}`);
    error.status = response.status;
    throw error;
  }

  return parseCursorUsableModels(response.body);
}

/**
 * Resolve the live Cursor catalog for the authenticated account.
 * Returns null on any failure so callers can fall back to static models.
 */
export async function resolveCursorModels(credentials, options = {}) {
  const callerSignal = options.signal;
  callerSignal?.throwIfAborted();
  if (!credentials?.accessToken || !credentials?.providerSpecificData?.machineId) {
    options.log?.debug?.("CURSOR_MODELS", "No Cursor access token or machine ID; skipping live fetch");
    return null;
  }

  const imported = getDbImportGeneration();
  if (imported !== importedGeneration) {
    importedGeneration = imported;
    clearCursorModelCache();
  }
  const url = getCursorModelsUrl();
  if (!url) return null;
  const policy = () => getAccountRoutingPolicy(credentials, options.proxyOptions);
  const proxyOptions = policy();
  // Match the dashboard probe: raw h2 cannot carry an environment proxy.
  // Check before reading the cache as well as before credentialed dispatch.
  const blocked = () => !hasAccountProxyPolicy(proxyOptions) && !!getEnvProxyUrl(url)?.trim();
  if (blocked()) return null;
  const key = cacheKey(credentials, proxyOptions);
  const now = Date.now();
  for (const [entryKey, entry] of catalogCache) {
    if (entry.expiresAt <= now) forget(entryKey);
  }
  if (!options.forceRefresh) {
    const cached = catalogCache.get(key);
    if (cached) {
      catalogCache.delete(key);
      catalogCache.set(key, cached);
      return JSON.parse(cached.value);
    }
  }

  const epoch = cacheGeneration;
  const unchanged = () => epoch === cacheGeneration && imported === getDbImportGeneration()
    && !blocked() && key === cacheKey(credentials, policy());
  let operation = inFlight.get(key);
  if (!operation || operation.controller.signal.aborted) {
    if (inFlight.size >= MODEL_CATALOG_MAX_CACHE_ENTRIES && !operation) return null;
    const selected = {
      accessToken: credentials.accessToken,
      providerSpecificData: {
        machineId: credentials.providerSpecificData.machineId,
        ghostMode: credentials.providerSpecificData.ghostMode,
      },
    };
    operation = createRefreshOperation(async signal => {
      if (!unchanged()) return null;
      const deadline = setTimeout(() => operation.controller.abort(new Error("Cursor GetUsableModels timed out")), FETCH_TIMEOUT_MS);
      try {
        const models = await fetchCursorCatalog(selected, signal, proxyOptions, url);
        signal.throwIfAborted();
        return models?.length ? { models } : null;
      } finally {
        clearTimeout(deadline);
      }
    });
    inFlight.set(key, operation);
    const release = () => {
      if (inFlight.get(key) === operation) inFlight.delete(key);
    };
    operation.promise.then(release, release);
  } else {
    operation.shared = true;
  }
  try {
    const result = await waitForRefresh(operation, callerSignal);
    callerSignal?.throwIfAborted();
    if (!result || !unchanged()) return null;
    if (!operation.published) {
      remember(key, result);
      operation.published = true;
    }
    return operation.shared ? structuredClone(result) : result;
  } catch (error) {
    if (callerSignal?.aborted) throw callerSignal.reason;
    if (error?.message?.includes("strictProxy=true")) throw new Error("[ProxyFetch] Catalog transport failed (strictProxy=true)");
    const status = Number.isInteger(error?.status) ? ` (HTTP ${error.status})` : "";
    options.log?.warn?.("CURSOR_MODELS", `Live model fetch failed${status}`);
    return null;
  }
}

export function clearCursorModelCache() {
  catalogCache.clear();
  cacheBytes = 0;
  cacheGeneration++;
  for (const operation of inFlight.values()) operation.controller.abort();
  inFlight.clear();
}
