// Browser-side public suggestions only. Authenticated discovery and manual
// refresh use the separate /api/providers/:id/models endpoint.
import {
  MODEL_CATALOG_MAX_BYTES, MODEL_CATALOG_MAX_CACHE_BYTES, MODEL_CATALOG_MAX_CACHE_ENTRIES,
} from "open-sse/config/modelCatalog.js";
import { MODEL_SUGGESTION_FILTERS, MODEL_SUGGESTION_TIMEOUT_MS } from "@/shared/constants/modelSuggestions.js";
import { readCatalogPage } from "./catalogRequest.js";

const CACHE_TTL_MS = 10 * 60 * 1000;
const supported = new Set(Object.values(MODEL_SUGGESTION_FILTERS));
const cache = new Map();
const pending = new Map();
let cacheBytes = 0;
let active = 0;

function forget(key) {
  cacheBytes -= cache.get(key).bytes;
  cache.delete(key);
}

async function requestSuggestions(key, signal) {
  const response = await fetch(`/api/providers/suggested-models?${key}`, { signal, cache: "no-store", redirect: "error" });
  const budget = { remaining: MODEL_CATALOG_MAX_BYTES };
  const { data } = await readCatalogPage(response, signal, budget);
  signal.throwIfAborted();
  if (!Array.isArray(data) || data.some(row => typeof row?.id !== "string" || !row.id.trim())) return [];
  const bytes = MODEL_CATALOG_MAX_BYTES - budget.remaining;
  while (cache.size && (cache.size >= MODEL_CATALOG_MAX_CACHE_ENTRIES || cacheBytes + bytes > MODEL_CATALOG_MAX_CACHE_BYTES)) {
    forget(cache.keys().next().value);
  }
  if (bytes <= MODEL_CATALOG_MAX_CACHE_BYTES) {
    cache.set(key, { data, bytes, expiresAt: Date.now() + CACHE_TTL_MS });
    cacheBytes += bytes;
  }
  return data;
}

function startSuggestions(key) {
  const controller = new AbortController();
  const flight = { controller, readers: new Set() };
  const timer = setTimeout(() => controller.abort(), MODEL_SUGGESTION_TIMEOUT_MS);
  const finish = data => {
    clearTimeout(timer);
    if (pending.get(key) === flight) pending.delete(key);
    for (const complete of flight.readers) complete(data);
  };
  // Release subscribers immediately even if an abandoned fetch settles late.
  controller.signal.addEventListener("abort", () => finish([]), { once: true });
  pending.set(key, flight);
  active++;
  requestSuggestions(key, controller.signal).then(finish, () => finish([])).finally(() => { active--; });
  return flight;
}

/** Fetch free suggestions for one URL/filter pair. Cancellation is local to the reader. */
export async function fetchSuggestedModels(fetcher, { signal } = {}) {
  if (signal?.aborted || !fetcher?.url || !supported.has(fetcher.type)) return [];
  const { url, type } = fetcher;
  const key = new URLSearchParams({ url, type }).toString();
  const cached = cache.get(key);
  if (cached) {
    if (Date.now() < cached.expiresAt) return structuredClone(cached.data);
    forget(key);
  }
  let flight = pending.get(key);
  if ((flight ? flight.readers.size : active) >= MODEL_CATALOG_MAX_CACHE_ENTRIES) return [];
  flight ||= startSuggestions(key);
  return new Promise(resolve => {
    const complete = data => {
      flight.readers.delete(complete);
      signal?.removeEventListener("abort", abort);
      // A changed provider configuration can abandon one subscriber without
      // invalidating the same public URL/filter for an unrelated page.
      resolve(signal?.aborted || fetcher.url !== url || fetcher.type !== type ? [] : structuredClone(data));
    };
    const abort = () => {
      complete([]);
      if (!flight.readers.size) flight.controller.abort();
    };
    flight.readers.add(complete);
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
}
