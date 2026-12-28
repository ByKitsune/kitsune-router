import { getAdapter } from "./db/driver.js";
import { getScopedCache, hasScopedCache, readScopeRevision } from "./db/helpers/scopedCache.js";
import { CONFIG_SCOPES } from "./db/helpers/cacheRevisions.js";
import { getModelLifecycleRevision, getNextModelRetirement } from "open-sse/providers/modelLifecycle.js";
import { requiresOfficialAgent } from "open-sse/services/antigravityAccess.js";

async function modelsResponseCache() {
  const db = await getAdapter();
  return getScopedCache(db, "modelsResponse", { maxEntries: 16, maxBytes: 16 * 1024 * 1024, ttlMs: 30_000 });
}

// A successful manual refresh can change only upstream state, leaving all
// database revisions unchanged. Also fence any older in-flight list builder.
export async function invalidateModelsResponse() {
  (await modelsResponseCache()).invalidate();
}

// Operator consent is server configuration, not a SQLite revision. Never
// reuse a warmed list or an in-progress builder across a change of decision.
function discoveryRevision(now) {
  return `${getModelLifecycleRevision(now)}:${requiresOfficialAgent("antigravity")}:${requiresOfficialAgent("gemini-cli")}`;
}

// Filtered lists and cold detail lookups are not retained. They still need
// the same publication fence when an earlier account finishes before a slow
// sibling, or the operator changes an exclusion during a live request.
export async function captureModelsRead(selection, now) {
  const db = await getAdapter();
  const configuration = readScopeRevision(db, CONFIG_SCOPES);
  const policy = discoveryRevision(now);
  return () => selection.isCurrent() && configuration === readScopeRevision(db, CONFIG_SCOPES)
    && policy === discoveryRevision(Date.now());
}

function descriptor({ access = "public", params = null, dataset = "v1-models", now = Date.now() } = {}) {
  return [dataset, access, params, discoveryRevision(now)];
}

export async function getCachedModelsResponse(load, options) {
  return (await modelsResponseCache()).get(descriptor(options), CONFIG_SCOPES, load, options);
}

// Only the public, unparameterized chat catalog can supply passive lookup
// metadata. A cold, invalidated or expired catalog never triggers a probe.
export async function getCachedPublicModels() {
  if (!hasScopedCache("modelsResponse")) return;
  const cache = await modelsResponseCache();
  const started = Date.now();
  const rows = cache.peek(descriptor({ now: started }));
  if (rows && getModelLifecycleRevision(started) === getModelLifecycleRevision(Date.now())) return rows;
}

// Both discovery protocols must recheck the retirement boundary when a
// read or an account catalog request spans the cutoff.
export async function getCurrentModelsResponse(dataset, load) {
  // Recording a trusted denial advances the connections revision. A rebuild
  // within this same load must not probe a sibling, or cache that omission for
  // the next independent request.
  const attempt = {};
  const readAt = now => getCachedModelsResponse(() => load(now, attempt), {
    dataset, now, retain: () => !attempt.deniedProviders,
  });
  const started = Date.now();
  const revision = discoveryRevision(started);
  const data = await readAt(started);
  const completed = Date.now();
  return discoveryRevision(completed) === revision ? data : readAt(completed);
}

export function getModelsCacheControl(now = Date.now()) {
  const cutoff = getNextModelRetirement(now);
  const seconds = cutoff === null ? 90 : Math.floor((cutoff - now) / 1000);
  const maxAge = Math.min(30, seconds);
  const revalidate = Math.min(60, seconds - maxAge);
  return `public, max-age=${maxAge}, stale-while-revalidate=${revalidate}`;
}
