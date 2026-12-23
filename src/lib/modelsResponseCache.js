import { getAdapter } from "./db/driver.js";
import { getScopedCache } from "./db/helpers/scopedCache.js";
import { CONFIG_SCOPES } from "./db/helpers/cacheRevisions.js";
import { getModelLifecycleRevision, getNextModelRetirement } from "open-sse/providers/modelLifecycle.js";

async function modelsResponseCache() {
  const db = await getAdapter();
  return getScopedCache(db, "modelsResponse", { maxEntries: 16, maxBytes: 16 * 1024 * 1024, ttlMs: 30_000 });
}

// A successful manual refresh can change only upstream state, leaving all
// database revisions unchanged. Also fence any older in-flight list builder.
export async function invalidateModelsResponse() {
  (await modelsResponseCache()).invalidate();
}

export async function getCachedModelsResponse(load, { access = "public", params = null, dataset = "v1-models", now = Date.now() } = {}) {
  return (await modelsResponseCache()).get([dataset, access, params, getModelLifecycleRevision(now)], CONFIG_SCOPES, load);
}

// Both discovery protocols must recheck the retirement boundary when a
// read or an account catalog request spans the cutoff.
export async function getCurrentModelsResponse(dataset, load) {
  const readAt = now => getCachedModelsResponse(() => load(now), { dataset, now });
  const started = Date.now();
  const data = await readAt(started);
  const completed = Date.now();
  return getModelLifecycleRevision(completed) === getModelLifecycleRevision(started) ? data : readAt(completed);
}

export function getModelsCacheControl(now = Date.now()) {
  const cutoff = getNextModelRetirement(now);
  const seconds = cutoff === null ? 90 : Math.floor((cutoff - now) / 1000);
  const maxAge = Math.min(30, seconds);
  const revalidate = Math.min(60, seconds - maxAge);
  return `public, max-age=${maxAge}, stale-while-revalidate=${revalidate}`;
}
