"use client";

import { memo, useState, useEffect, useMemo, useCallback, useRef } from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { FREE_PROVIDERS, AI_PROVIDERS } from "@/shared/constants/providers";
import { addNullableCost, mergeCostCoverage } from "@/shared/utils/cost.js";

function isLLMProvider(id) {
  const p = AI_PROVIDERS[id];
  return !p?.hidden && !p?.hiddenKinds?.includes("llm") && (!p?.serviceKinds || p.serviceKinds.includes("llm"));
}
import Badge from "./Badge";
import Card from "./Card";
import { Skeleton } from "./Loading";
import Tooltip from "./Tooltip";
import OverviewCards from "@/app/(dashboard)/dashboard/usage/components/OverviewCards";
import UsageCurrentPricing from "./UsageCurrentPricing";
import UsagePricingCoverage from "./UsagePricingCoverage";
import UsageTable, { fmt, fmtCompact, fmtTime } from "@/app/(dashboard)/dashboard/usage/components/UsageTable";
import dynamic from "next/dynamic";
const MemoizedUsageTable = memo(UsageTable);

// Lazy-load: keeps @xyflow/react out of the shared bundle until topology renders
const ProviderTopology = dynamic(() => import("@/app/(dashboard)/dashboard/usage/components/ProviderTopology"), {
  ssr: false,
  loading: () => <Skeleton className="h-[320px] w-full rounded-none" />,
});
import UsageChart from "@/app/(dashboard)/dashboard/usage/components/UsageChart";

function timeAgo(timestamp) {
  const diff = Math.floor((Date.now() - new Date(timestamp)) / 1000);
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

// Auto-update time display every second without re-rendering parent
function TimeAgo({ timestamp }) {
  const [, setTick] = useState(0);
  
  useEffect(() => {
    const timer = setInterval(() => setTick(t => t + 1), 1000);
    return () => clearInterval(timer);
  }, []);
  
  return <>{timeAgo(timestamp)}</>;
}

const hasCount = n => Number.isSafeInteger(n) && n >= 0;
const exactCount = n => hasCount(n) ? fmt(n) : "Not specified";
const compactCount = n => hasCount(n) ? fmtCompact(n) : "—";

function RequestTokens({ request }) {
  const { promptTokens, completionTokens, cachedTokens, totalTokens } = request;
  const incomplete = !hasCount(promptTokens) || !hasCount(completionTokens);
  const rate = hasCount(cachedTokens) && cachedTokens > 0 && hasCount(promptTokens) && promptTokens > 0
    ? `${Math.min(100, Math.round(100 * cachedTokens / promptTokens))}%` : "—";
  return (
    <Tooltip position="left" text={
      <>
        <span>Input tokens</span>: {exactCount(promptTokens)} · <span>Cached tokens</span>: {exactCount(cachedTokens)}
        {" · "}<span>Output tokens</span>: {exactCount(completionTokens)}
        {hasCount(totalTokens) && <> · <span>Total tokens</span>: {fmt(totalTokens)}</>}
        {Number.isFinite(request.reportedCost) && <> · <span>Provider-reported cost</span>: {request.reportedCost}</>}
      </>
    }>
      <span className="flex shrink-0 flex-col items-end gap-1 text-[11px] tabular-nums">
        {incomplete && hasCount(totalTokens) && <span><span>Total tokens</span>: {fmtCompact(totalTokens)}</span>}
        <span className="text-primary">{compactCount(promptTokens)} ↑</span>
        <span className="text-info"><span>Cached</span>: {compactCount(cachedTokens)} · {rate}</span>
        <span className="text-text-muted">{compactCount(completionTokens)} ↓</span>
      </span>
    </Tooltip>
  );
}

function RecentRequests({ requests = [], connected = false }) {
  return (
    <Card className="flex min-w-0 flex-col overflow-hidden" padding="none">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border-subtle px-4 py-4 sm:px-5">
        <div>
          <h2 className="text-sm font-semibold">Recent requests</h2>
        </div>
        <span className="flex items-center gap-1.5 rounded-full bg-surface-2 px-2.5 py-1 text-[10px] font-medium text-text-muted"><span className={`size-1.5 rounded-full ${connected ? "bg-success" : "bg-text-subtle"}`} aria-hidden="true" />{connected ? "Live" : "Recent"}</span>
      </div>
      {!requests.length ? (
        <div className="flex min-h-60 flex-1 flex-col items-center justify-center gap-3 px-5 py-10 text-center">
          <span aria-hidden="true" className="material-symbols-outlined rounded-2xl bg-surface-2 p-3 text-2xl text-text-subtle">swap_vert</span>
          <p className="text-sm font-medium text-text-muted">No requests yet</p>
          <p className="max-w-xs text-xs leading-5 text-text-subtle">Your latest gateway requests will appear here automatically.</p>
        </div>
      ) : (
        <div className="max-h-[340px] min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-5">
          {requests.map((r) => {
            const ok = !r.status || r.status === "ok" || r.status === "success";
            return (
              <div key={r.id || r.requestId || `${r.timestamp}-${r.model}-${r.provider}`} className="usage-request-row flex min-w-0 items-start gap-3 border-b border-border-subtle py-3.5 last:border-0">
                <span aria-label={ok ? "Successful request" : "Request error"} className={`mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full ${ok ? "bg-success/10 text-success" : "bg-danger/10 text-danger"}`}><span aria-hidden="true" className="material-symbols-outlined text-[16px]">{ok ? "check" : "priority_high"}</span></span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-semibold text-text-main" title={r.model}>{r.model}</p>
                  <p className="mt-1 truncate text-[11px] text-text-subtle">{r.provider || "Gateway"} · <TimeAgo timestamp={r.timestamp} /></p>
                  {r.keyId && <p className="mt-1 truncate text-[11px] text-text-muted" title={r.keyId}>
                    <span>API key</span>: <span data-i18n-skip="true">{r.keyName || r.keyId}</span>
                  </p>}
                  {r.estimated && <p className="mt-1 text-[11px] text-text-muted">Estimated tokens</p>}
                </div>
                <RequestTokens request={r} />
              </div>
            );
          })}
        </div>
      )}
    </Card>
  );
}

function compareUsageData(a, b, sortBy, sortOrder) {
  let valA = a[sortBy];
  let valB = b[sortBy];
  if (sortBy === "cost" || sortBy.endsWith("Cost") || sortBy.endsWith("Tokens")) {
    if (valA === null && valB !== null) return 1;
    if (valB === null && valA !== null) return -1;
  }
  if (valA == null || valB == null) {
    if (valA == null && valB == null) return 0;
    return (valA == null ? -1 : 1) * (sortOrder === "asc" ? 1 : -1);
  }
  if (typeof valA === "string") valA = valA.toLowerCase();
  if (typeof valB === "string") valB = valB.toLowerCase();
  if (valA < valB) return sortOrder === "asc" ? -1 : 1;
  if (valA > valB) return sortOrder === "asc" ? 1 : -1;
  return 0;
}

function sortData(dataMap, pendingMap = {}, sortBy, sortOrder) {
  return Object.entries(dataMap || {})
    .map(([key, data]) => {
      const totalTokens = data.totalTokens !== undefined ? data.totalTokens : addNullableCost(data.promptTokens, data.completionTokens);
      const totalCost = data.totalCost !== undefined ? data.totalCost : data.cost === undefined ? null : data.cost;
      // Preserve every recorded component, including null and zero. Legacy
      // totals cannot recover input/output/cache-write/reasoning/media rates.
      // Only the isolated cache-read component has a measured unused zero.
      const inputCost = data.inputCost !== undefined ? data.inputCost : null;
      const cachedCost = data.cachedCost !== undefined
        ? data.cachedCost
        : data.cachedTokens === 0 ? 0 : null;
      const outputCost = data.outputCost !== undefined ? data.outputCost : null;
      return { ...data, key, totalTokens, cost: totalCost, totalCost, inputCost, cachedCost, outputCost, pending: pendingMap[key] || 0 };
    })
    .sort((a, b) => compareUsageData(a, b, sortBy, sortOrder));
}

function getGroupKey(item, keyField) {
  switch (keyField) {
    case "rawModel": return item.rawModel || "Unknown Model";
    case "accountName": return item.connectionId
      ? JSON.stringify(["account", item.connectionId])
      : JSON.stringify(["legacy-account", item.provider || "", item.accountName || ""]);
    case "keyName": return JSON.stringify(item.keyId ? ["key", item.keyId] : ["legacy-key", item.keyGroupId || item.keyName || ""]);
    case "endpoint": return item.endpoint || "Unknown Endpoint";
    default: return item[keyField] || "Unknown";
  }
}

function getGroupLabel(item, keyField) {
  if (keyField === "keyName") return item.keyName || "Unknown Key";
  if (keyField === "accountName") {
    return item.accountName || (item.connectionId ? `Account ${item.connectionId.slice(0, 8)}…` : "Unknown Account");
  }
  return getGroupKey(item, keyField);
}

function groupDataByKey(data, keyField, sortBy, sortOrder) {
  if (!Array.isArray(data)) return [];
  const groups = new Map();
  data.forEach((item) => {
    const gk = getGroupKey(item, keyField);
    if (!groups.has(gk)) {
      groups.set(gk, {
        groupKey: gk,
        groupLabel: getGroupLabel(item, keyField),
        groupDescription: keyField === "accountName" ? item.connectionId || item.provider || ""
          : keyField === "keyName" ? item.keyId || item.keyGroupId?.slice(0, 13) || "" : "",
        summary: { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, totalTokens: 0, cost: 0, totalCost: 0, inputCost: 0, cachedCost: 0, outputCost: 0, lastUsed: null, pending: 0 },
        items: [],
      });
    }
    const group = groups.get(gk);
    const s = group.summary;
    mergeCostCoverage(s, item);
    s.requests += item.requests || 0;
    s.promptTokens = addNullableCost(s.promptTokens, item.promptTokens);
    s.completionTokens = addNullableCost(s.completionTokens, item.completionTokens);
    s.cachedTokens = addNullableCost(s.cachedTokens, item.cachedTokens);
    s.totalTokens = addNullableCost(s.totalTokens, item.totalTokens);
    s.cost = addNullableCost(s.cost, item.totalCost);
    s.totalCost = s.cost;
    s.inputCost = addNullableCost(s.inputCost, item.inputCost);
    s.cachedCost = addNullableCost(s.cachedCost, item.cachedCost);
    s.outputCost = addNullableCost(s.outputCost, item.outputCost);
    s.pending += item.pending || 0;
    if (item.lastUsed && (!s.lastUsed || new Date(item.lastUsed) > new Date(s.lastUsed))) {
      s.lastUsed = item.lastUsed;
    }
    group.items.push(item);
  });
  const grouped = [...groups.values()];
  // Rank groups by the values displayed in their summary. Detail-only
  // columns retain the existing first-row ordering.
  if (sortBy === keyField) {
    grouped.sort((a, b) => compareUsageData(a, b, "groupLabel", sortOrder));
  } else if (grouped.length && Object.hasOwn(grouped[0].summary, sortBy)) {
    grouped.sort((a, b) => compareUsageData(a.summary, b.summary, sortBy, sortOrder));
  }
  return grouped;
}

const MODEL_COLUMNS = [
  { field: "rawModel", label: "Model" },
  { field: "provider", label: "Provider" },
  { field: "requests", label: "Requests", align: "right" },
  { field: "lastUsed", label: "Last Used", align: "right" },
];

const ACCOUNT_COLUMNS = [
  { field: "accountName", label: "Account" },
  { field: "rawModel", label: "Model" },
  { field: "provider", label: "Provider" },
  { field: "requests", label: "Requests", align: "right" },
  { field: "lastUsed", label: "Last Used", align: "right" },
];

const API_KEY_COLUMNS = [
  { field: "keyName", label: "API Key Name" },
  { field: "rawModel", label: "Model" },
  { field: "provider", label: "Provider" },
  { field: "requests", label: "Requests", align: "right" },
  { field: "lastUsed", label: "Last Used", align: "right" },
];

const ENDPOINT_COLUMNS = [
  { field: "endpoint", label: "Endpoint" },
  { field: "rawModel", label: "Model" },
  { field: "provider", label: "Provider" },
  { field: "requests", label: "Requests", align: "right" },
  { field: "lastUsed", label: "Last Used", align: "right" },
];

const GROUP_COLUMNS = { model: MODEL_COLUMNS, account: ACCOUNT_COLUMNS, apiKey: API_KEY_COLUMNS, endpoint: ENDPOINT_COLUMNS };
const METRIC_FIELDS = {
  costs: ["inputCost", "cachedCost", "outputCost", "cost"],
  tokens: ["promptTokens", "cachedTokens", "completionTokens", "totalTokens"],
};

// Use the visible column when the display mode changes. An inactive group or
// an unknown URL field falls back to the first label of the selected table.
function resolveUsageSort(field, tableView, viewMode) {
  const columns = GROUP_COLUMNS[tableView];
  if (columns.some(column => column.field === field)) return field;
  const index = Math.max(METRIC_FIELDS.costs.indexOf(field), METRIC_FIELDS.tokens.indexOf(field));
  return index >= 0 ? METRIC_FIELDS[viewMode][index] : columns[0].field;
}

const TABLE_OPTIONS = [
  { value: "model", label: "Usage by Model" },
  { value: "account", label: "Usage by Account" },
  { value: "apiKey", label: "Usage by API Key" },
  { value: "endpoint", label: "Usage by Endpoint" },
];

const PERIODS = [
  { value: "today", label: "Today" },
  { value: "24h", label: "24h" },
  { value: "7d", label: "7D" },
  { value: "30d", label: "30D" },
  { value: "60d", label: "60D" },
];

const USAGE_REFRESH_DELAY_MS = 400;
const USAGE_FETCH_TIMEOUT_MS = 15000;
const STREAM_BREAKDOWN_FIELDS = new Set(["byProvider", "byModel", "byAccount", "byApiKey", "byEndpoint"]);
const STREAM_COMMITTED_FIELDS = [
  "totalRequests", "totalPromptTokens", "totalCompletionTokens", "totalCachedTokens", "totalTokens", "totalCost",
  "inputCost", "cachedCost", "outputCost", "costCoverage", "latency", ...STREAM_BREAKDOWN_FIELDS,
];
const STREAM_VOLATILE_FIELDS = new Set(["pending", "activeRequests", "recentRequests", "errorProvider", "last10Minutes"]);

function committedBreakdown(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  let filtered = null;
  for (const [key, row] of Object.entries(value)) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    const fields = Object.keys(row);
    if (!fields.some((field) => STREAM_VOLATILE_FIELDS.has(field))) continue;
    if (!filtered) filtered = Object.assign(Object.create(null), value);
    const committedRow = Object.create(null);
    for (const field of fields) {
      if (!STREAM_VOLATILE_FIELDS.has(field)) committedRow[field] = row[field];
    }
    filtered[key] = committedRow;
  }
  return filtered || value;
}

function committedStreamSnapshot(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const snapshot = {};
  let hasCommittedField = false;
  for (const field of STREAM_COMMITTED_FIELDS) {
    if (!Object.hasOwn(data, field)) continue;
    hasCommittedField = true;
    snapshot[field] = STREAM_BREAKDOWN_FIELDS.has(field) ? committedBreakdown(data[field]) : data[field];
  }
  return hasCommittedField ? snapshot : null;
}

// Compare JSON values without sorting or retaining an extra serialized copy.
function sameStreamSnapshot(previous, next) {
  const pending = [[previous, next]];
  while (pending.length) {
    const [left, right] = pending.pop();
    if (left === right) continue;
    if (!left || !right || typeof left !== "object" || typeof right !== "object" || Array.isArray(left) !== Array.isArray(right)) return false;
    const keys = Object.keys(left);
    if (keys.length !== Object.keys(right).length) return false;
    for (const key of keys) {
      if (!Object.hasOwn(right, key)) return false;
      if (left[key] !== right[key]) pending.push([left[key], right[key]]);
    }
  }
  return true;
}

function periodLabel(period) {
  return PERIODS.find((item) => item.value === period)?.label || period;
}

export default function UsageStats({ period: periodProp, setPeriod: setPeriodProp, hidePeriodSelector = false } = {}) {
  const router = useRouter();
  const searchParams = useSearchParams();

  const [statsSnapshot, setStatsSnapshot] = useState(null);
  const [chartSnapshot, setChartSnapshot] = useState(null);
  const [statsError, setStatsError] = useState(null);
  const [chartError, setChartError] = useState(null);
  const [live, setLive] = useState(null);
  const [streamDisconnected, setStreamDisconnected] = useState(false);
  const [streamConnected, setStreamConnected] = useState(false);
  const [fetching, setFetching] = useState(true);
  const [tableView, setTableView] = useState("model");
  const [viewMode, setViewMode] = useState("costs");
  const sortBy = resolveUsageSort(searchParams.get("sortBy"), tableView, viewMode);
  const sortOrder = searchParams.get("sortOrder") === "desc" ? "desc" : "asc";
  const [connections, setConnections] = useState([]);
  const [periodLocal, setPeriodLocal] = useState("today");
  const refreshRef = useRef(null);
  const period = periodProp ?? periodLocal;
  const setPeriod = setPeriodProp ?? setPeriodLocal;
  const stats = statsSnapshot?.data;
  // Request activity changes far more often than a selected period's totals.
  // Only model and account breakdowns display pending highlights.
  const pending = tableView === "model" || tableView === "account" ? live?.pending ?? stats?.pending : null;

  // Only retain the public display fields needed by the routing map.
  useEffect(() => {
    const controller = new AbortController();
    const load = async path => {
      const response = await fetch(path, { signal: controller.signal });
      return response.ok ? response.json() : null;
    };
    Promise.allSettled([load("/api/providers"), load("/api/provider-nodes")])
      .then(([data, nodesData]) => {
        if (controller.signal.aborted) return;
        const nodes = new Map((nodesData.value?.nodes || []).map(node => [node.id, node]));
        const unique = new Map();
        for (const c of data.value?.connections || []) {
          if (c.isActive === false || unique.has(c.provider) || !isLLMProvider(c.provider)) continue;
          const node = nodes.get(c.provider);
          unique.set(c.provider, {
            provider: c.provider, name: c.name, nodeName: node?.name,
            apiType: node?.apiType ?? c.providerSpecificData?.apiType,
          });
        }
        setConnections([...unique.values()]);
      });
    return () => controller.abort();
  }, []);

  // Merely being in the free catalog doesn't mean the provider is connected.
  // Use the displayed snapshot, not the all-time activity stream.
  const providers = useMemo(() => {
    const extras = Object.values(FREE_PROVIDERS).filter(p =>
      p.noAuth && isLLMProvider(p.id) && stats?.byProvider?.[p.id]?.requests > 0 &&
      !connections.some(c => c.provider === p.id)
    );
    return extras.length ? [...connections, ...extras.map(p => ({ provider: p.id, name: p.name }))] : connections;
  }, [connections, stats?.byProvider]);

  // Both endpoints always use the selected period. Keep the last successful
  // snapshots (and their period labels) if a refresh fails or a period changes.
  useEffect(() => {
    let active = true;
    let inFlight = false;
    let dirty = false;
    let debounceTimer = null;
    let timeoutTimer = null;
    let controller = null;

    const schedule = () => {
      if (!active) return;
      if (inFlight) { dirty = true; return; }
      if (debounceTimer) return;
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        refresh();
      }, USAGE_REFRESH_DELAY_MS);
    };

    const refresh = async () => {
      if (!active) return;
      if (inFlight) { dirty = true; return; }
      inFlight = true;
      dirty = false;
      controller = new AbortController();
      const signal = controller.signal;
      let timedOut = false;
      timeoutTimer = setTimeout(() => { timedOut = true; controller.abort(); }, USAGE_FETCH_TIMEOUT_MS);
      setFetching(true);

      const load = async (kind) => {
        try {
          const response = await fetch(`/api/usage/${kind}?period=${encodeURIComponent(period)}`, { signal, cache: "no-store" });
          if (!response.ok) throw Object.assign(new Error("Usage request failed"), { status: response.status });
          const data = await response.json();
          if (kind === "stats" ? !data || typeof data !== "object" || !Number.isFinite(data.totalRequests) : !Array.isArray(data)) {
            throw new Error("Invalid usage response");
          }
          if (!active) return;
          if (signal.aborted) {
            if (timedOut) throw new Error("Usage request timed out");
            return;
          }
          if (kind === "stats") {
            setStatsSnapshot({ period, data });
            setStatsError(null);
          } else {
            setChartSnapshot({ period, data });
            setChartError(null);
          }
        } catch (error) {
          if (!active || (signal.aborted && !timedOut)) return;
          const message = error?.status === 401 || error?.status === 403
            ? "Your session may have expired. Sign in again and retry."
            : timedOut ? "The request timed out. Please retry."
              : error?.status ? "The service returned an error. Please retry." : "Please check your connection and retry.";
          if (kind === "stats") setStatsError({ period, message });
          else setChartError({ period, message });
        }
      };

      await Promise.all([load("stats"), load("chart")]);
      clearTimeout(timeoutTimer);
      if (!active) return;
      inFlight = false;
      controller = null;
      if (dirty) schedule();
      else {
        setFetching(false);
      }
    };

    const retry = () => {
      if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
      void refresh();
    };
    refreshRef.current = { schedule, retry };
    void refresh();

    return () => {
      active = false;
      if (debounceTimer) clearTimeout(debounceTimer);
      if (timeoutTimer) clearTimeout(timeoutTimer);
      controller?.abort();
      refreshRef.current = null;
    };
  }, [period]);

  // Live fields are independent of period totals, so they remain useful even
  // when the stats endpoint fails. Pending-only messages do not trigger a refetch.
  useEffect(() => {
    const es = new EventSource("/api/usage/stream?mode=activity");
    let supportsNamedUpdates = false;
    let lastStreamSnapshot = null;
    const onUsageUpdated = () => {
      supportsNamedUpdates = true;
      lastStreamSnapshot = null;
      refreshRef.current?.schedule();
    };
    es.addEventListener("usage-updated", onUsageUpdated);

    // Catch commits that occurred before subscription, including on reconnect.
    es.onopen = () => {
      supportsNamedUpdates = false;
      lastStreamSnapshot = null;
      setStreamDisconnected(false);
      setStreamConnected(true);
      refreshRef.current?.schedule();
    };
    es.onerror = () => {
      setStreamConnected(false);
      setStreamDisconnected(true);
    };

    es.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data);
        // Older servers only send all-time snapshots. Committed aggregates and
        // breakdowns are invalidation hints, never selected-period totals.
        // Pending-only messages leave the committed snapshot unchanged.
        if (!supportsNamedUpdates) {
          const snapshot = committedStreamSnapshot(data);
          if (snapshot) {
            if (lastStreamSnapshot === null || !sameStreamSnapshot(lastStreamSnapshot, snapshot)) refreshRef.current?.schedule();
            lastStreamSnapshot = snapshot;
          }
        }
        const fields = {};
        for (const key of ["activeRequests", "recentRequests", "errorProvider", "pending"]) {
          if (Object.hasOwn(data, key)) fields[key] = data[key];
        }
        setLive((prev) => {
          const next = { ...prev, ...fields };
          if (sameStreamSnapshot(prev?.pending, next.pending)) next.pending = prev?.pending;
          return next;
        });
      } catch {
        console.error("[SSE CLIENT] Could not parse usage stream message.");
      }
    };

    return () => {
      es.removeEventListener("usage-updated", onUsageUpdated);
      es.onopen = null;
      es.onmessage = null;
      es.onerror = null;
      es.close();
    };
  }, []);

  // Keep the chart's retry prop stable when only streamed activity changes.
  const retry = useCallback(() => refreshRef.current?.retry(), []);

  const toggleSort = useCallback((tableType, field) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set("sortBy", field);
    params.set("sortOrder", sortBy === field && sortOrder === "asc" ? "desc" : "asc");
    router.replace(`?${params.toString()}`, { scroll: false });
  }, [searchParams, router, sortBy, sortOrder]);

  // Compute active table data
  const activeTableConfig = useMemo(() => {
    if (!stats) return null;
    switch (tableView) {
      case "model": {
        const pendingMap = pending?.byModel || {};
        return {
          columns: MODEL_COLUMNS,
          groupedData: groupDataByKey(sortData(stats.byModel, pendingMap, sortBy, sortOrder), "rawModel", sortBy, sortOrder),
          storageKey: "usage-stats:expanded-models",
          emptyMessage: "No usage recorded yet.",
          renderSummaryCells: (group) => (
            <>
              <td className="px-6 py-3 text-text-muted">—</td>
              <td className="px-6 py-3 text-right">{fmt(group.summary.requests)}</td>
              <td className="px-6 py-3 text-right text-text-muted whitespace-nowrap">{fmtTime(group.summary.lastUsed)}</td>
            </>
          ),
          renderDetailCells: (item) => (
            <>
              <td className={`px-6 py-3 font-medium transition-colors ${item.pending > 0 ? "text-primary" : ""}`}>{item.rawModel}</td>
              <td className="px-6 py-3"><Badge variant={item.pending > 0 ? "primary" : "neutral"} size="sm">{item.provider}</Badge></td>
              <td className="px-6 py-3 text-right">{fmt(item.requests)}</td>
              <td className="px-6 py-3 text-right text-text-muted whitespace-nowrap">{fmtTime(item.lastUsed)}</td>
            </>
          ),
        };
      }
      case "account": {
        const pendingMap = {};
        if (pending?.byAccount) {
          Object.entries(stats.byAccount || {}).forEach(([accountKey, data]) => {
            const connPending = pending.byAccount[data.connectionId];
            if (connPending) {
              const modelKey = data.provider ? `${data.rawModel} (${data.provider})` : data.rawModel;
              pendingMap[accountKey] = connPending[modelKey] || 0;
            }
          });
        }
        return {
          columns: ACCOUNT_COLUMNS,
          groupedData: groupDataByKey(sortData(stats.byAccount, pendingMap, sortBy, sortOrder), "accountName", sortBy, sortOrder),
          storageKey: "usage-stats:expanded-accounts",
          emptyMessage: "No account-specific usage recorded yet.",
          renderSummaryCells: (group) => (
            <>
              <td className="px-6 py-3 text-text-muted">—</td>
              <td className="px-6 py-3 text-text-muted">—</td>
              <td className="px-6 py-3 text-right">{fmt(group.summary.requests)}</td>
              <td className="px-6 py-3 text-right text-text-muted whitespace-nowrap">{fmtTime(group.summary.lastUsed)}</td>
            </>
          ),
          renderDetailCells: (item) => (
            <>
              <td className={`px-6 py-3 font-medium transition-colors ${item.pending > 0 ? "text-primary" : ""}`}>{item.accountName || `Account ${item.connectionId?.slice(0, 8)}...`}</td>
              <td className={`px-6 py-3 font-medium transition-colors ${item.pending > 0 ? "text-primary" : ""}`}>{item.modelAllocationUnknown ? "Model allocation unavailable" : item.rawModel}</td>
              <td className="px-6 py-3"><Badge variant={item.pending > 0 ? "primary" : "neutral"} size="sm">{item.provider}</Badge></td>
              <td className="px-6 py-3 text-right">{fmt(item.requests)}</td>
              <td className="px-6 py-3 text-right text-text-muted whitespace-nowrap">{fmtTime(item.lastUsed)}</td>
            </>
          ),
        };
      }
      case "apiKey": {
        return {
          columns: API_KEY_COLUMNS,
          groupedData: groupDataByKey(sortData(stats.byApiKey, {}, sortBy, sortOrder), "keyName", sortBy, sortOrder),
          storageKey: "usage-stats:expanded-apikeys",
          emptyMessage: "No API key usage recorded yet.",
          renderSummaryCells: (group) => (
            <>
              <td className="px-6 py-3 text-text-muted">—</td>
              <td className="px-6 py-3 text-text-muted">—</td>
              <td className="px-6 py-3 text-right">{fmt(group.summary.requests)}</td>
              <td className="px-6 py-3 text-right text-text-muted whitespace-nowrap">{fmtTime(group.summary.lastUsed)}</td>
            </>
          ),
          renderDetailCells: (item) => (
            <>
              <td className="px-6 py-3 font-medium">{item.keyName}</td>
              <td className="px-6 py-3">{item.rawModel}</td>
              <td className="px-6 py-3"><Badge variant="neutral" size="sm">{item.provider}</Badge></td>
              <td className="px-6 py-3 text-right">{fmt(item.requests)}</td>
              <td className="px-6 py-3 text-right text-text-muted whitespace-nowrap">{fmtTime(item.lastUsed)}</td>
            </>
          ),
        };
      }
      case "endpoint":
      default: {
        return {
          columns: ENDPOINT_COLUMNS,
          groupedData: groupDataByKey(sortData(stats.byEndpoint, {}, sortBy, sortOrder), "endpoint", sortBy, sortOrder),
          storageKey: "usage-stats:expanded-endpoints",
          emptyMessage: "No endpoint usage recorded yet.",
          renderSummaryCells: (group) => (
            <>
              <td className="px-6 py-3 text-text-muted">—</td>
              <td className="px-6 py-3 text-text-muted">—</td>
              <td className="px-6 py-3 text-right">{fmt(group.summary.requests)}</td>
              <td className="px-6 py-3 text-right text-text-muted whitespace-nowrap">{fmtTime(group.summary.lastUsed)}</td>
            </>
          ),
          renderDetailCells: (item) => (
            <>
              <td className="px-6 py-3 font-medium font-mono text-sm">{item.endpoint}</td>
              <td className="px-6 py-3">{item.rawModel}</td>
              <td className="px-6 py-3"><Badge variant="neutral" size="sm">{item.provider}</Badge></td>
              <td className="px-6 py-3 text-right">{fmt(item.requests)}</td>
              <td className="px-6 py-3 text-right text-text-muted whitespace-nowrap">{fmtTime(item.lastUsed)}</td>
            </>
          ),
        };
      }
    }
  }, [stats, pending, tableView, sortBy, sortOrder]);

  const spinner = (
    <div className="grid grid-cols-2 gap-3 xl:grid-cols-5" role="status" aria-label="Loading...">
      {Array.from({ length: 5 }, (_, index) => <Skeleton key={index} className="h-28 w-full last:col-span-2 xl:last:col-span-1" />)}
    </div>
  );
  const currentStatsError = statsError?.period === period ? statsError : null;
  const liveStats = live ? { ...stats, ...live } : stats;

  return (
    <div className="usage-analysis flex min-w-0 flex-col gap-5 sm:gap-6">
      {/* Period selector (hidden when controlled by parent) */}
      {!hidePeriodSelector && (
        <div className="flex w-full items-center gap-2 sm:w-auto sm:self-end">
          <div className="grid flex-1 grid-cols-5 items-center gap-1 rounded-lg border border-border bg-bg-subtle p-1 sm:flex sm:flex-none">
            {PERIODS.map((p) => (
              <button
                key={p.value}
                onClick={() => setPeriod(p.value)}
                className={`rounded-md px-3 py-1 text-sm font-medium transition-colors ${period === p.value ? "bg-primary text-white shadow-sm" : "text-text-muted hover:bg-bg-hover hover:text-text"}`}
              >
                {p.label}
              </button>
            ))}
          </div>
          {fetching && (
            <span className="material-symbols-outlined text-[16px] text-text-muted animate-spin">progress_activity</span>
          )}
        </div>
      )}

      {streamDisconnected && (
        <p role="status" className="text-sm text-text-muted">
          Live updates disconnected. Reconnecting automatically.{' '}
          <button type="button" onClick={retry} className="font-semibold text-primary underline">Refresh now</button>
        </p>
      )}

      {currentStatsError ? (
        <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-warning/40 bg-bg-subtle p-3 text-sm text-text-main">
          <span>
            Could not load {periodLabel(period)} usage statistics. {currentStatsError.message}
            {statsSnapshot && ` Showing last successful ${periodLabel(statsSnapshot.period)} data.`}
          </span>
          <button type="button" onClick={retry} className="font-semibold text-primary underline">Retry statistics</button>
        </div>
      ) : statsSnapshot && statsSnapshot.period !== period ? (
        <p role="status" className="text-sm text-text-muted">
          Showing {periodLabel(statsSnapshot.period)} data while {periodLabel(period)} loads.
        </p>
      ) : null}

      {/* Overview cards */}
      {stats ? <OverviewCards stats={stats} /> : fetching ? spinner : null}
      <UsageCurrentPricing period={period} onRepriced={retry} recordedUsage={statsSnapshot?.period === period ? statsSnapshot.data : null} />

      {/* Keep period-specific charts separate from independently streamed activity. */}
      <div className="usage-chart-activity grid min-w-0 grid-cols-1 items-stretch gap-4 xl:grid-cols-[minmax(0,2.2fr)_minmax(280px,1fr)]">
        <UsageChart
          period={period}
          periodLabel={periodLabel(period)}
          snapshot={chartSnapshot}
          snapshotPeriodLabel={chartSnapshot ? periodLabel(chartSnapshot.period) : ""}
          error={chartError?.period === period ? chartError : null}
          fetching={fetching}
          onRetry={retry}
        />
        <RecentRequests requests={liveStats?.recentRequests || []} connected={streamConnected} />
      </div>


      {/* Table with dropdown selector */}
      {stats && <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
          <div>
            <h2 className="text-base font-semibold tracking-tight">Consumption breakdown</h2>
          </div>
          <div className="flex flex-col gap-2 min-[440px]:flex-row">
          <select
            aria-label="Group usage by"
            value={tableView}
            onChange={(e) => setTableView(e.target.value)}
            className="min-h-10 w-full min-w-0 rounded-lg border border-border-subtle bg-surface px-3 text-xs font-medium text-text-main focus:outline-none focus:ring-2 focus:ring-primary/50 min-[440px]:w-auto"
            style={{ colorScheme: 'auto' }}
          >
            {TABLE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
          <div className="grid grid-cols-2 items-center gap-1 rounded-lg border border-border-subtle bg-surface-2 p-1">
            <button
              onClick={() => setViewMode("costs")}
              aria-pressed={viewMode === "costs"}
              className={`min-h-8 rounded-md px-4 text-xs font-semibold transition-colors ${viewMode === "costs" ? "bg-surface text-text-main shadow-sm" : "text-text-muted hover:text-text-main"}`}
            >
              Costs
            </button>
            <button
              onClick={() => setViewMode("tokens")}
              aria-pressed={viewMode === "tokens"}
              className={`min-h-8 rounded-md px-4 text-xs font-semibold transition-colors ${viewMode === "tokens" ? "bg-surface text-text-main shadow-sm" : "text-text-muted hover:text-text-main"}`}
            >
              Tokens
            </button>
          </div>
        </div>
        </div>
        {viewMode === "costs" && <UsagePricingCoverage stats={stats} />}
        {fetching && <p role="status" className="text-xs text-text-muted">Updating selected period…</p>}
        {activeTableConfig && (
          <MemoizedUsageTable
            title=""
            columns={activeTableConfig.columns}
            groupedData={activeTableConfig.groupedData}
            tableType={tableView}
            sortBy={sortBy}
            sortOrder={sortOrder}
            onToggleSort={toggleSort}
            viewMode={viewMode}
            storageKey={activeTableConfig.storageKey}
            renderSummaryCells={activeTableConfig.renderSummaryCells}
            renderDetailCells={activeTableConfig.renderDetailCells}
            emptyMessage={activeTableConfig.emptyMessage}
          />
        )}
      </div>}

      {/* Routing context follows the measurable traffic and breakdown. */}
      {liveStats ? (
        <Card padding="none" className="usage-routing-panel min-w-0 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle px-4 py-4 sm:px-5">
            <div>
              <h2 className="text-sm font-semibold">Your connected workspace</h2>
            </div>
            <span className="rounded-full bg-surface-2 px-3 py-1.5 text-xs text-text-muted">{providers.length} {providers.length === 1 ? "provider" : "providers"}</span>
          </div>
          <div className="p-0">
            <ProviderTopology providers={providers} activeRequests={liveStats.activeRequests || []} lastProvider={liveStats.recentRequests?.[0]?.provider || ""} errorProvider={liveStats.errorProvider || ""} />
          </div>
        </Card>
      ) : fetching ? spinner : null}
    </div>
  );
}
