"use client";

import { useCallback, useEffect, useRef, useState } from "react";

const REFRESH_DELAY_MS = 400;
const READ_TIMEOUT_MS = 15_000;
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const label = value => value == null || typeof value === "string";

// The response body belongs to the same read as the headers. Do not put
// server error bodies (which can contain private diagnostics) in UI state.
export async function readUsageJson(url, signal) {
  const read = AbortSignal.any([signal, AbortSignal.timeout(READ_TIMEOUT_MS)]);
  const response = await fetch(url, { signal: read, cache: "no-store" });
  if (!response.ok) throw Object.assign(new Error("Usage request failed"), { status: response.status });
  const data = await response.json();
  read.throwIfAborted();
  return data;
}

export function validActivity(data) {
  return record(data) && label(data.errorProvider)
    && (data.pending === undefined || record(data.pending))
    && (data.activeRequests === undefined || (Array.isArray(data.activeRequests)
      && data.activeRequests.every(row => record(row) && label(row.model) && label(row.provider) && label(row.account)
        && (row.count === undefined || count(row.count)))))
    && (data.recentRequests === undefined || (Array.isArray(data.recentRequests)
      && data.recentRequests.every(row => record(row) && label(row.model) && label(row.provider) && label(row.keyName) && label(row.keyId))));
}

function validReport(kind, data, period, keyId, startDate, endDate) {
  if (kind === "chart") return Array.isArray(data) && data.every(row => record(row) && typeof row.label === "string");
  const expected = startDate ? "custom" : period;
  if (!record(data) || (data.period !== undefined && data.period !== expected)) return false;
  if (kind === "keys") {
    if (data.period !== expected || !Array.isArray(data.keys)
        || (startDate && (data.startDate !== startDate || data.endDate !== endDate))) return false;
    const ids = new Set();
    for (const row of data.keys) {
      if (!record(row) || typeof row.keyId !== "string" || !row.keyId.trim() || ids.has(row.keyId)
          || !label(row.keyName) || !count(row.requests)) return false;
      ids.add(row.keyId);
    }
    return true;
  }
  if (!count(data.totalRequests) || !validActivity(data)) return false;
  for (const field of ["byModel", "byAccount", "byApiKey", "byEndpoint"]) {
    const rows = data[field];
    if (rows === undefined) continue;
    if (!record(rows)) return false;
    for (const id in rows) {
      const row = rows[id];
      if (!record(row) || !count(row.requests) || !label(row.provider) || !label(row.rawProvider) || !label(row.rawModel)
          || !label(row.accountName) || !label(row.connectionId) || !label(row.keyId)
          || !label(row.keyGroupId) || !label(row.keyName) || !label(row.endpoint)) return false;
      if (field === "byApiKey" && keyId !== null && row.keyId !== keyId) return false;
    }
  }
  // Never present an unscoped legacy response as a single key's history.
  return keyId === null || ((!data.totalRequests || Object.keys(data.byApiKey || {}).length > 0)
    && !data.recentRequests?.some(row => row.keyId !== keyId));
}

function failure(error) {
  if (error?.status === 401 || error?.status === 403) return "Your session may have expired. Sign in again and retry.";
  if (error?.name === "TimeoutError") return "The request timed out. Please retry.";
  return error?.status ? "The service returned an error. Please retry." : "Please check your connection and retry.";
}

// Separate gates keep a slow chart from blocking a committed statistics
// refresh (and vice versa). Activity bursts queue at most one trailing read.
export default function useUsageReport(kind, period, { keyId = null, enabled = true, range, live = true } = {}) {
  const { startDate, endDate } = range || {};
  const [state, setState] = useState(null);
  const refresh = useRef(null);
  const schedule = useCallback(() => refresh.current?.(false), []);
  const retry = useCallback(() => refresh.current?.(true), []);

  useEffect(() => {
    if (!enabled) return;
    const params = new URLSearchParams(startDate ? { startDate, endDate } : { period });
    if (keyId !== null) params.set("keyId", keyId);
    const url = `/api/usage/${kind}?${params}`;
    let timer = null;
    let controller = null;
    let dirty = false;

    async function load() {
      timer = null;
      controller = new AbortController();
      const { signal } = controller;
      const startedAt = performance.now();
      setState(previous => ({ period, keyId, pending: true, snapshot: previous?.keyId === keyId ? previous.snapshot : null }));
      try {
        const data = await readUsageJson(url, signal);
        if (signal.aborted) return;
        if (!validReport(kind, data, period, keyId, startDate, endDate)) throw new Error("Invalid usage response");
        setState({ period, keyId, pending: dirty, snapshot: { period, data, startedAt } });
      } catch (error) {
        if (signal.aborted) return;
        const message = failure(error);
        const pending = dirty;
        setState(previous => ({ ...previous, pending, error: { period, message } }));
      } finally {
        controller = null;
        if (!signal.aborted && dirty) {
          dirty = false;
          timer = setTimeout(load, REFRESH_DELAY_MS);
        }
      }
    }

    refresh.current = immediate => {
      if (!immediate && (!live || document.hidden)) return;
      if (controller) { dirty = true; return; }
      if (immediate) { clearTimeout(timer); void load(); }
      else if (!timer) timer = setTimeout(load, REFRESH_DELAY_MS);
    };
    const resume = () => { if (!document.hidden) schedule(); };
    document.addEventListener("visibilitychange", resume);
    void load();
    return () => {
      refresh.current = null;
      document.removeEventListener("visibilitychange", resume);
      clearTimeout(timer);
      controller?.abort();
    };
  }, [kind, period, keyId, enabled, startDate, endDate, live, schedule]);

  const current = enabled && state?.keyId === keyId;
  const selected = current && state.period === period;
  return {
    snapshot: current ? state.snapshot : null,
    error: selected ? state.error : null,
    fetching: enabled && (!selected || state.pending),
    schedule, retry,
  };
}
