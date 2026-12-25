// Compress tool results on the attempt-owned provider body, after translation.
import { FILTERS, RAW_CAP, MIN_COMPRESS_SIZE } from "./constants.js";
import { autoDetectFilter } from "./autodetect.js";
import { safeApply } from "./applyFilter.js";
import { compactPatch } from "./filters/gitDiff.js";
import { compactGrep } from "./filters/grep.js";
import { commitTextChanges, visitProviderText } from "./textTargets.js";

// An automatically detected tool capture is not a CLI invocation. There is no
// recovery file for the model to consult if a summary elides a critical line.
function captureFilter(filter) {
  switch (filter?.filterName) {
    case FILTERS.READ_NUMBERED:
    case FILTERS.SMART_TRUNCATE:
    case FILTERS.JSON:
      return null;
    case FILTERS.GIT_LOG:
    case FILTERS.GIT_DIFF:
      return compactPatch;
    case FILTERS.GREP:
      return compactGrep;
    default:
      return filter;
  }
}

export function compressMessages(body, enabled) {
  if (!enabled || !body) return null;
  const stats = { bytesBefore: 0, bytesAfter: 0, hits: [] };
  const changes = [];
  try {
    const label = visitProviderText(body, null, (object, key, _role, shape) => {
      const before = object[key];
      const size = Buffer.byteLength(before);
      stats.bytesBefore += size;
      stats.bytesAfter += size;
      if (size < MIN_COMPRESS_SIZE || size > RAW_CAP) return;
      const detected = autoDetectFilter(before);
      const filter = captureFilter(detected);
      if (!filter) return;
      const after = safeApply(filter, before);
      if (after === before || !after.trim()) return;
      const saved = size - Buffer.byteLength(after);
      if (saved <= 0) return;
      changes.push({ object, key, before, after });
      stats.bytesAfter -= saved;
      stats.hits.push({ shape, filter: detected.filterName || detected.name, saved });
    }, true);
    return label && commitTextChanges(changes) ? stats : null;
  } catch {
    return null;
  }
}

export function formatRtkLog(stats) {
  if (!stats?.hits?.length) return null;
  const saved = stats.bytesBefore - stats.bytesAfter;
  const pct = stats.bytesBefore > 0 ? ((saved / stats.bytesBefore) * 100).toFixed(1) : "0";
  const filters = Array.from(new Set(stats.hits.map(h => h.filter))).join(",");
  return `[RTK] saved ${saved}B / ${stats.bytesBefore}B (${pct}%) via [${filters}] hits=${stats.hits.length}`;
}
