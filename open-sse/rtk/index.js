// Compress tool results on the attempt-owned provider body, after translation.
import { FILTERS, RAW_CAP, MIN_COMPRESS_SIZE } from "./constants.js";
import { autoDetectFilter } from "./autodetect.js";
import { safeApply } from "./applyFilter.js";
import { loadTomlFilters } from "./tomlEngine.js";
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

// Only for JSON already validated by the text visitor. JSON.stringify would
// round large integers, reorder keys, drop duplicates and rewrite escapes.
// Scan a private UTF-8 buffer in place so space is bounded by the input size.
function compactJsonWhitespace(text) {
  if (!/[\r\n\t]|[,:] | [}\]]/.test(text) || !text.isWellFormed()) return text;
  const bytes = Buffer.from(text);
  let written = 0;
  let quoted = false;
  for (let i = 0; i < bytes.length; i++) {
    const byte = bytes[i];
    if (!quoted && byte <= 0x20) continue;
    bytes[written++] = byte;
    if (byte === 0x22) quoted = !quoted;
    else if (quoted && byte === 0x5c) bytes[written++] = bytes[++i];
  }
  return written === bytes.length ? text : bytes.toString("utf8", 0, written);
}

export function compressMessages(body, enabled) {
  if (!enabled || !body) return null;
  const stats = { bytesBefore: 0, bytesAfter: 0, hits: [] };
  const changes = [];
  let definitions;
  let failed = false;
  const filters = () => definitions ??= loadTomlFilters();
  try {
    const label = visitProviderText(body, null, (object, key, _role, shape, _call, _owner, json) => {
      if (failed) return;
      const before = object[key];
      const size = Buffer.byteLength(before);
      stats.bytesBefore += size;
      stats.bytesAfter += size;
      if (size < MIN_COMPRESS_SIZE || size > RAW_CAP) return;
      const detected = json ? compactJsonWhitespace : autoDetectFilter(before, filters);
      const filter = captureFilter(detected);
      if (!filter) return;
      // A filter exception invalidates the entire candidate, not just one
      // result in a parallel batch. Never log exceptions containing tool text.
      const after = safeApply(filter, before, null);
      if (after === null) { failed = true; return; }
      if (after === before || !after.trim() || !after.isWellFormed()) return;
      const saved = size - Buffer.byteLength(after);
      if (saved <= 0) return;
      changes.push({ object, key, before, after });
      stats.bytesAfter -= saved;
      stats.hits.push({ shape, filter: json ? FILTERS.JSON : detected.filterName || detected.name || "toml", saved });
    }, true);
    return label && !failed && commitTextChanges(changes) ? stats : null;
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
