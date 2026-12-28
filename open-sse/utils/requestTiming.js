import { performance } from "node:perf_hooks";
import { requestLogContext } from "./requestLogContext.js";

const key = Symbol.for("kitsunerouter.request.timings");
const samples = globalThis[key] ??= new Map();
const MAX_SAMPLES = 256;
const disabledTimer = () => {};
const attemptFields = new Map([["request_prepare", "requestPrepareMs"], ["upstream_headers", "upstreamHeadersMs"]]);

function enabled(phase) {
  return process.env.KITSUNE_ROUTER_REQUEST_TIMING === "1" &&
    typeof phase === "string" && /^[a-z][a-z0-9_]{0,63}$/.test(phase);
}

function attemptLatency(phase) {
  const context = attemptFields.has(phase) && requestLogContext.getStore();
  if (context?.attempt) return context.latency ??= {};
}

function record(phase, milliseconds, latency) {
  if (latency) {
    const field = attemptFields.get(phase);
    latency[field] = (latency[field] || 0) + Math.round(milliseconds);
  }
  let entry = samples.get(phase);
  if (!entry) {
    if (samples.size >= 32) return;
    entry = { count: 0, totalMs: 0, maximumMs: 0, values: [], next: 0 };
    samples.set(phase, entry);
  }
  entry.count++;
  entry.totalMs += milliseconds;
  entry.maximumMs = Math.max(entry.maximumMs, milliseconds);
  entry.values[entry.next] = milliseconds;
  entry.next = (entry.next + 1) % MAX_SAMPLES;
}

export function recordRequestPhase(phase, milliseconds) {
  if (enabled(phase) && Number.isFinite(milliseconds) && milliseconds >= 0) {
    record(phase, milliseconds, attemptLatency(phase));
  }
}

export function startRequestPhase(phase) {
  if (!enabled(phase)) return disabledTimer;
  // A callback can stop a timer under another request's async context.
  // Retain only this attempt's measurement object, never the request.
  const latency = attemptLatency(phase);
  const started = performance.now();
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    if (process.env.KITSUNE_ROUTER_REQUEST_TIMING === "1") record(phase, performance.now() - started, latency);
  };
}

export function getRequestPhaseMetrics() {
  return [...samples].map(([phase, entry]) => {
    const sorted = [...entry.values].sort((a, b) => a - b);
    const percentile = value => sorted[Math.max(0, Math.ceil(sorted.length * value) - 1)] ?? 0;
    return { phase, count: entry.count, totalMs: entry.totalMs, maximumMs: entry.maximumMs, windowSamples: sorted.length, p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99) };
  });
}
