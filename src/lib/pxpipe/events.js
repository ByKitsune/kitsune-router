import { PXPIPE_DIR, appendLog, scanLog } from "./storage.js";

const EVENTS = "events.jsonl";
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_RECENT = 500;
const DAY_MS = 24 * 60 * 60 * 1000;
const REASONS = new Set([
  "below_threshold", "not_profitable", "below_min_chars", "below_min_tokens", "unsupported_model",
  "unsupported_format", "timeout", "transform_error", "invalid_history", "passthrough", "disabled",
  "not_installed", "missing_body", "cancelled",
]);
const KEY = Symbol.for("kitsunerouter.pxpipe.events");
if (globalThis[KEY]?.directory !== PXPIPE_DIR) {
  globalThis[KEY] = { directory: PXPIPE_DIR, queue: [], writing: null, reading: null };
}
const state = globalThis[KEY];

function count(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000_000 ? value : null;
}

function savedPercent(before, saved) {
  return before > 0 ? +((saved / before) * 100).toFixed(2) : 0;
}

// Apply the same projection to new summaries and legacy files. Never retain
// caller-supplied identifiers, prompt fragments or free-form error details.
function project(event, ts) {
  if (!Number.isSafeInteger(ts) || ts <= 0 || typeof event?.applied !== "boolean") return null;
  const durationMs = count(event.durationMs);
  if (!event.applied) {
    const reason = REASONS.has(event.reason) ? event.reason : "passthrough";
    return { ts, applied: false, reason, durationMs };
  }
  const tokensBeforeEst = count(event.tokensBeforeEst);
  const tokensAfterEst = count(event.tokensAfterEst);
  if (tokensBeforeEst === null || tokensAfterEst === null) return null;
  const tokensSavedEst = Math.max(0, tokensBeforeEst - tokensAfterEst);
  return {
    ts, applied: true, reason: "applied", durationMs, imageCount: count(event.imageCount) ?? 0,
    tokensBeforeEst, tokensAfterEst, tokensSavedEst, savedPct: savedPercent(tokensBeforeEst, tokensSavedEst),
  };
}

async function drain() {
  while (state.queue.length) {
    const lines = state.queue.splice(0, 128).join("");
    try { await appendLog(EVENTS, lines, MAX_FILE_BYTES, true); }
    catch { /* best-effort telemetry; never reject a request or retry indefinitely */ }
  }
  state.writing = null;
}

// A finite queue of fixed-shape rows absorbs bursts. The request path does no
// filesystem work, and only one writer rotates the current file per process.
export function appendPxpipeEvent(event) {
  if (state.queue.length >= 1024) return;
  try {
    const safe = project(event, Date.now());
    if (!safe) return;
    state.queue.push(`${JSON.stringify(safe)}\n`);
    return state.writing ??= Promise.resolve().then(drain);
  } catch { /* a malformed optional summary must not affect inference */ }
}

function emptyTotals() {
  return {
    requests: 0, compressed: 0, bypassed: 0, errors: 0,
    tokensBeforeEst: 0, tokensAfterEst: 0, tokensSavedEst: 0, savedPct: 0,
    imagesGenerated: 0, compressionTimeMs: 0, avgCompressionMs: 0,
  };
}

function accumulate(totals, ev) {
  totals.requests++;
  if (ev.applied) {
    totals.compressed++;
    totals.tokensBeforeEst += ev.tokensBeforeEst;
    totals.tokensAfterEst += ev.tokensAfterEst;
    totals.tokensSavedEst += ev.tokensSavedEst;
    totals.imagesGenerated += ev.imageCount;
    totals.compressionTimeMs += ev.durationMs ?? 0;
  } else if (ev.reason === "transform_error" || ev.reason === "timeout" || ev.reason === "invalid_history") {
    totals.errors++;
  } else {
    totals.bypassed++;
  }
}

function localDate(day) {
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}

async function summarize() {
  const now = Date.now();
  const day = new Date(now);
  const today = day.setHours(0, 0, 0, 0);
  const yesterday = day.setDate(day.getDate() - 1);
  const windows = {
    all: emptyTotals(), today: emptyTotals(), yesterday: emptyTotals(), last7d: emptyTotals(), last30d: emptyTotals(),
  };
  // Use the same local calendar as the Today/Yesterday windows, including DST.
  const timeline = new Map();
  day.setDate(day.getDate() - 28);
  for (let i = 0; i < 30; i++) {
    const date = localDate(day);
    timeline.set(date, { date, tokensSavedEst: 0, compressed: 0, requests: 0 });
    day.setDate(day.getDate() + 1);
  }

  const recent = [];
  let next = 0;
  function ingest(line) {
    if (!line.startsWith("{") || !line.includes('"applied"')) return;
    let raw;
    try { raw = JSON.parse(line); } catch { return; }
    const ev = project(raw, raw?.ts);
    if (!ev || ev.ts > now) return;
    recent[next] = ev;
    next = (next + 1) % MAX_RECENT;
    accumulate(windows.all, ev);
    if (ev.ts >= today) accumulate(windows.today, ev);
    else if (ev.ts >= yesterday) accumulate(windows.yesterday, ev);
    if (ev.ts >= now - 7 * DAY_MS) accumulate(windows.last7d, ev);
    if (ev.ts >= now - 30 * DAY_MS) accumulate(windows.last30d, ev);
    const bucket = timeline.get(localDate(new Date(ev.ts)));
    if (bucket) {
      bucket.requests++;
      if (ev.applied) {
        bucket.compressed++;
        bucket.tokensSavedEst += ev.tokensSavedEst;
      }
    }
  }
  await scanLog(`${EVENTS}.1`, MAX_FILE_BYTES, ingest);
  await scanLog(EVENTS, MAX_FILE_BYTES, ingest);
  for (const totals of Object.values(windows)) {
    totals.savedPct = savedPercent(totals.tokensBeforeEst, totals.tokensSavedEst);
    totals.avgCompressionMs = totals.compressed ? Math.round(totals.compressionTimeMs / totals.compressed) : 0;
  }
  if (next && recent.length === MAX_RECENT) recent.push(...recent.splice(0, next));
  recent.reverse().sort((a, b) => b.ts - a.ts);
  return { windows, timeline: [...timeline.values()], recent };
}

// The dashboard requests logs and stats together. Share their in-flight scan,
// not a growing array of every historical event or a stale success cache.
export async function getPxpipeStats({ recentLimit = 100 } = {}) {
  state.reading ??= summarize().finally(() => { state.reading = null; });
  const snapshot = await state.reading;
  const limit = Number.isSafeInteger(recentLimit) && recentLimit > 0 ? Math.min(recentLimit, MAX_RECENT) : 100;
  return { ...snapshot, recent: snapshot.recent.slice(0, limit) };
}
