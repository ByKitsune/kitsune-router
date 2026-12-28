// Periodic refresh of model capabilities and dated price observations.
//
// Refreshes the saved catalog and appends dated price observations. The
// bundled and last persisted observations remain usable without network access.

import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { CATALOG_FILE, CATALOG_RAW_FILE, CATALOG_VERSION, invalidateCatalog, installCatalogSource } from "open-sse/providers/catalogOverride.js";
import { getModelsDevProviderId } from "open-sse/providers/catalogProviders.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { retryAfterDateMs } from "open-sse/services/accountFallback.js";
import { waitForCatalogHeaders } from "@/shared/utils/catalogRequest.js";
import { hasCatalogContinuation } from "open-sse/utils/modelCatalog.js";
import { installSqlitePricingObservationStore } from "../db/repos/catalogPricingRepo.js";
import { parseModelsDevCatalog, readModelsDevResponse } from "./pricingObservations.js";

const CATALOG_URL = "https://models.dev/api.json";
const FETCH_TIMEOUT_MS = 60000;

// Refresh before the 24h price validity window expires, without extending an
// old capture's timestamp or using a 304 as evidence for unvalidated rows.
export const SYNC_INTERVAL_MS = 6 * 60 * 60 * 1000;
const STARTUP_DELAY_MS = 60 * 1000;   // let the server boot and serve first requests
const INITIAL_RETRY_MS = 30_000;
const MAX_RETRY_MS = 30 * 60 * 1000;
const MAX_PENDING_DIALS = 2; // Allow recovery after one dial ignores cancellation without accumulating stuck requests.

// Only locally constructed diagnostics may reach the sync API or console.
class CatalogRequestFailure extends Error {}

const MODALITY_BY_INPUT = { image: "vision", pdf: "pdf", audio: "audioInput", video: "videoInput" };
const MODALITY_BY_OUTPUT = { image: "imageOutput", audio: "audioOutput" };
const FEATURE_FIELDS = { reasoning: "reasoning", tool_call: "tools", structured_output: "structuredOutput", temperature: "temperature" };

// Next compiles instrumentation, shutdown and management routes separately.
// Keep their scheduler, refresh and pricing recovery on the same process slot.
const catalogRuntimes = globalThis[Symbol.for("kitsunerouter.modelCatalog.runtimes")] ??= new Map();
if (!catalogRuntimes.has(CATALOG_FILE)) {
  catalogRuntimes.set(CATALOG_FILE, {
    state: { running: false, lastSync: null, lastError: null, lastResult: null, etag: null, fileVersion: null, startupPricingRecovery: null },
    timer: null,
    enabled: false,
    retryMs: INITIAL_RETRY_MS,
    retryAfter: null,
    pendingDials: 0,
    activeSync: null,
    syncController: null,
    startupRecovery: null,
    startupRecoveryController: null,
    stopped: false,
    pricingStore: null,
  });
}
const runtime = catalogRuntimes.get(CATALOG_FILE);
const { state } = runtime;

function getPricingStore() {
  return runtime.pricingStore ||= installSqlitePricingObservationStore();
}

export function getSyncState() {
  return { ...state, file: CATALOG_FILE, url: CATALOG_URL, intervalMs: SYNC_INTERVAL_MS };
}


function writeAtomic(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, contents, { encoding: "utf8", flag: "wx", mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== "ENOENT") throw error; }
  }
}

// Trimmed copy of the upstream catalog, kept for the add-models skill: same
// models, ~470KB instead of 4.3MB.
function slim(catalog) {
  const out = Object.create(null);
  for (const [providerId, provider] of Object.entries(catalog)) {
    const models = Object.create(null);
    for (const [modelId, model] of Object.entries(provider?.models || {})) {
      models[modelId] = {
        i: (model?.modalities?.input || []).filter((x) => x !== "text"),
        c: model?.limit?.context,
        mi: model?.limit?.input,
        o: model?.limit?.output,
        r: typeof model?.reasoning === "boolean" ? model.reasoning : undefined,
        t: typeof model?.tool_call === "boolean" ? model.tool_call : undefined,
      };
    }
    out[providerId] = models;
  }
  return out;
}

export function build(catalog, entries) {
  // Map each local route to its actual catalog product, not a vendor family.
  const localIds = new Map();
  for (const { provider } of entries) {
    const upstreamId = getModelsDevProviderId(provider);
    if (!upstreamId) continue;
    let locals = localIds.get(upstreamId);
    if (!locals) localIds.set(upstreamId, (locals = []));
    if (!locals.includes(provider)) locals.push(provider);
  }

  // Modalities are recorded per gateway upstream and gateways disagree about the
  // same weights — some do not proxy images at all — so the key is provider +
  // model. Keying by model id alone let short ids collide across vendors: "auto",
  // "free" and "efficient" are router modes in one catalog and model names in
  // another, so a router mode inherited a stranger's vision.
  const models = {};
  for (const [providerId, provider] of Object.entries(catalog)) {
    const locals = [...new Set([...(localIds.get(providerId) || []), providerId])]
      .filter(local => getModelsDevProviderId(local) === providerId);
    for (const [id, model] of Object.entries(provider?.models || {})) {
      const declared = {};
      for (const [field, key] of [["context", "contextWindow"], ["input", "maxInput"], ["output", "maxOutput"]]) {
        const value = model?.limit?.[field];
        if (Number.isSafeInteger(value) && value > 0) declared[key] = value;
      }
      for (const [direction, mapping] of [["input", MODALITY_BY_INPUT], ["output", MODALITY_BY_OUTPUT]]) {
        const modalities = model?.modalities?.[direction];
        if (!Array.isArray(modalities)) continue;
        for (const [modality, key] of Object.entries(mapping)) declared[key] = modalities.includes(modality);
      }
      for (const [field, key] of Object.entries(FEATURE_FIELDS)) {
        if (typeof model?.[field] === "boolean") declared[key] = model[field];
      }
      for (const local of locals) models[`${local}:${id}`] = declared;
    }
  }

  // Limits belong to the gateway — each truncates differently — so only the
  // matching provider's own numbers are used, keyed by provider + model.
  const providers = {};
  for (const { provider, model, upstreamModelId = model, contextLength } of entries) {
    const upstream = getModelsDevProviderId(provider);
    if (!upstream) continue;
    const rows = Object.hasOwn(catalog, upstream) && catalog[upstream]?.models;
    if (!rows || !Object.hasOwn(rows, upstreamModelId)) continue;
    const entry = rows[upstreamModelId];
    if (upstreamModelId !== model && models[`${upstream}:${upstreamModelId}`]) {
      models[`${provider}:${model}`] = models[`${upstream}:${upstreamModelId}`];
    }

    const limits = {};
    for (const [field, key] of [["context", "contextWindow"], ["input", "maxInput"], ["output", "maxOutput"]]) {
      const value = entry.limit?.[field];
      if (!Number.isSafeInteger(value) || value <= 0) continue;
      if (key === "contextWindow" && contextLength > 0) continue;
      limits[key] = value;
    }
    (providers[provider] || (providers[provider] = {}))[model] = limits;
  }

  return { models, providers };
}

// Complete source records do not depend on the previous capture. Concurrent
// readers continue to see their installed catalog until the new file is ready.
async function collectEntries() {
  const { default: registry } = await import("open-sse/providers/registry/index.js");

  const entries = [];
  for (const provider of registry) {
    for (const model of provider.models || []) {
      entries.push({
        provider: provider.id,
        model: model.id,
        upstreamModelId: model.upstreamModelId || model.id,
        contextLength: model.contextLength,
      });
    }
  }
  return entries;
}

function schedule(delay) {
  if (!runtime.enabled || runtime.stopped) return;
  runtime.timer = setTimeout(syncModelCatalog, delay);
  runtime.timer.unref?.();
}

// Run one sync. Returns a summary, or null when it could not complete.
export function syncModelCatalog() {
  if (runtime.stopped) return Promise.resolve(null);
  if (runtime.activeSync) return runtime.activeSync;
  // Manual and scheduled attempts have one owner. A manual success during
  // backoff also resets the clock; it must not be followed by a redundant GET.
  clearTimeout(runtime.timer);
  runtime.timer = null;
  state.running = true;
  const controller = new AbortController();
  runtime.syncController = controller;
  runtime.activeSync = Promise.resolve().then(() => runSync(controller.signal)).finally(() => {
    runtime.activeSync = null;
    runtime.syncController = null;
    state.running = false;
    if (!state.lastError) {
      runtime.retryAfter = null;
      runtime.retryMs = INITIAL_RETRY_MS;
      schedule(SYNC_INTERVAL_MS);
    } else {
      const delay = Math.max(runtime.retryMs, (runtime.retryAfter || 0) - Date.now());
      schedule(Math.min(delay, SYNC_INTERVAL_MS));
      runtime.retryMs = Math.min(MAX_RETRY_MS, runtime.retryMs * 2);
    }
  });
  return runtime.activeSync;
}

async function recoverCatalogPricing(signal) {
  try {
    signal.throwIfAborted();
    const { recoverUnpricedUsage } = await import("@/lib/db/repos/usageRepo.js");
    return await recoverUnpricedUsage(signal);
  } catch {
    if (signal.aborted) return null;
    console.warn("[modelCatalog] pricing recovery failed");
    return { error: "Pricing recovery failed" };
  }
}

async function fetchCatalog(signal) {
  signal.throwIfAborted();
  if (runtime.pendingDials >= MAX_PENDING_DIALS) throw new CatalogRequestFailure("Previous catalog connections have not settled");
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new CatalogRequestFailure("Catalog request timed out")), FETCH_TIMEOUT_MS);
  const requestSignal = AbortSignal.any([signal, deadline.signal]);
  try {
    const request = proxyAwareFetch(CATALOG_URL, {
      headers: { accept: "application/json" }, signal: requestSignal, redirect: "error", cache: "no-store",
    });
    runtime.pendingDials++;
    const response = await waitForCatalogHeaders(request.finally(() => { runtime.pendingDials--; }), requestSignal);
    if (response.status !== 200 || hasCatalogContinuation(response.headers)) {
      void response.body?.cancel().catch(() => {});
      if (response.status === 304 || response.status === 200) throw new CatalogRequestFailure("Pricing refresh requires a complete catalog response");
      if (response.status === 429 || response.status === 503) {
        // A failed manual attempt must not shorten the server's earlier hint.
        const retryAt = retryAfterDateMs(response.headers.get("retry-after"));
        if (retryAt) runtime.retryAfter = Math.max(runtime.retryAfter || 0, Math.min(retryAt, Date.now() + SYNC_INTERVAL_MS));
      }
      throw new CatalogRequestFailure(`HTTP ${response.status}`);
    }
    const bytes = await readModelsDevResponse(response, requestSignal);
    requestSignal.throwIfAborted();
    return { bytes, etag: response.headers.get("etag"), syncedAt: Date.now() };
  } finally {
    clearTimeout(timer);
  }
}

async function runSync(signal) {
  let failure = "Catalog request failed";
  try {
    const { bytes, etag, syncedAt } = await fetchCatalog(signal);
    signal.throwIfAborted();
    failure = "Invalid models.dev catalog";
    const catalog = parseModelsDevCatalog(bytes);
    failure = "Catalog publication failed";
    const entries = await collectEntries();
    signal.throwIfAborted();
    const { models, providers } = build(catalog, entries);
    const serialized = JSON.stringify({ v: CATALOG_VERSION, etag, syncedAt, models, providers });

    const pricing = await getPricingStore().publish(catalog, {
      url: CATALOG_URL, verifiedAtUtc: new Date(syncedAt).toISOString(),
      sha256: createHash("sha256").update(bytes).digest("hex"),
      retrieval: "validated-https-response",
    }, signal);

    signal.throwIfAborted();
    // The router reads CATALOG_FILE. Keep its last working snapshot if the
    // auxiliary publication fails; never claim the failed capture was installed.
    writeAtomic(CATALOG_RAW_FILE, JSON.stringify(slim(catalog)));
    writeAtomic(CATALOG_FILE, serialized);

    state.etag = etag;
    state.fileVersion = CATALOG_VERSION;
    invalidateCatalog();
    await installCatalogSource();
    const pricingRecovery = await recoverCatalogPricing(signal);
    const result = {
      status: "updated",
      etag,
      bytes: Buffer.byteLength(serialized),
      models: Object.keys(models).length,
      providers: Object.keys(providers).length,
      pricingReferences: Object.values(pricing.references).reduce((count, rows) => count + Object.keys(rows).length, 0),
      pricingRecovery,
    };
    console.log(`[modelCatalog] ${result.models} models, ${result.providers} providers, ${(result.bytes / 1024).toFixed(1)}KB`);

    state.lastSync = syncedAt;
    state.lastError = null;
    state.lastResult = result;
    return result;
  } catch (error) {
    if (signal.aborted) return null;
    state.lastError = error instanceof CatalogRequestFailure ? error.message : failure;
    console.log(`[modelCatalog] sync failed: ${state.lastError}`);
    return null;
  }
}

// Restore diagnostics from the saved catalog. Pricing still requires a full
// response for each newly dated observation.
function restoreEtag() {
  try {
    const parsed = JSON.parse(fs.readFileSync(CATALOG_FILE, "utf8"));
    state.etag = parsed.etag || null;
    state.fileVersion = parsed.v || 1;
    state.lastSync = parsed.v === CATALOG_VERSION && Number.isSafeInteger(parsed.syncedAt)
      && parsed.syncedAt > 0 && parsed.syncedAt <= Date.now() ? parsed.syncedAt : null;
  } catch {
    state.etag = null;
    state.fileVersion = null;
  }
}

// Restore local pricing and recover eligible usage even when network sync is off.
export function startModelCatalogSync() {
  getPricingStore();
  if (runtime.startupRecovery || runtime.stopped || ["phase-production-build", "phase-export", "phase-static"].includes(process.env.NEXT_PHASE)) return;
  runtime.startupRecoveryController = new AbortController();
  runtime.startupRecovery = recoverCatalogPricing(runtime.startupRecoveryController.signal).then(result => {
    state.startupPricingRecovery = result;
  });
  if (String(process.env.MODEL_CATALOG_SYNC || "").toLowerCase() === "off") return;
  restoreEtag();

  runtime.enabled = true;
  if (!runtime.activeSync) schedule(STARTUP_DELAY_MS);
}

export async function stopModelCatalogSync() {
  runtime.stopped = true;
  clearTimeout(runtime.timer);
  runtime.timer = null;
  runtime.syncController?.abort();
  runtime.startupRecoveryController?.abort();
  await Promise.all([runtime.activeSync, runtime.startupRecovery]);
}
