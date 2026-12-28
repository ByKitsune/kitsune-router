"use client";

import { memo, useState, useEffect, useMemo, useCallback } from "react";
import { useSearchParams } from "next/navigation";
import { selectTopology, topologyConnections } from "@/app/(dashboard)/dashboard/usage/components/providerTopologyLayout";
import { addNullableCost, mergeCostCoverage } from "@/shared/utils/cost.js";
import Badge from "./Badge";
import Card from "./Card";
import { Skeleton } from "./Loading";
import Tooltip from "./Tooltip";
import OverviewCards from "@/app/(dashboard)/dashboard/usage/components/OverviewCards";
import UsageCurrentPricing from "./UsageCurrentPricing";
import UsagePricingCoverage from "./UsagePricingCoverage";
import UsageTable, { fmt, fmtCompact, fmtTime } from "@/app/(dashboard)/dashboard/usage/components/UsageTable";
import dynamic from "next/dynamic";
import UsageChart from "@/app/(dashboard)/dashboard/usage/components/UsageChart";
import UsageKeyReport from "@/app/(dashboard)/dashboard/usage/components/UsageKeyReport";
import useUsageReport, { validActivity } from "@/app/(dashboard)/dashboard/usage/components/useUsageReport";

const MemoizedUsageTable = memo(UsageTable);

// Lazy-load: keeps @xyflow/react out of the shared bundle until topology renders
const ProviderTopology = dynamic(() => import("@/app/(dashboard)/dashboard/usage/components/ProviderTopology"), {
  ssr: false,
  loading: () => <Skeleton className="h-[320px] w-full rounded-none" />,
});

function timeAgo(timestamp) {
  const time = timestamp && Date.parse(timestamp);
  if (!Number.isFinite(time)) return "—";
  const diff = Math.max(0, Math.floor((Date.now() - time) / 1000));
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
  const rate = hasCount(cachedTokens) && hasCount(promptTokens) && promptTokens > 0
    ? `${Math.min(100, Math.round(100 * cachedTokens / promptTokens))}%` : "—";
  return (
    <Tooltip position="left" text={
      <>
        <span>Input tokens</span>: {exactCount(promptTokens)} · <span>Cached tokens</span>: {exactCount(cachedTokens)}
        {" · "}<span>Output tokens</span>: {exactCount(completionTokens)}
        {hasCount(totalTokens) && <> · <span>Total tokens</span>: {fmt(totalTokens)}</>}
        {Number.isFinite(request.reportedCost) && request.reportedCost >= 0 && <> · <span>Provider-reported cost</span>: {request.reportedCost}</>}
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

function RecentRequests({ requests, connected, fetching, filtered }) {
  return (
    <Card className="flex min-w-0 flex-col overflow-hidden" padding="none">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border-subtle px-4 py-4 sm:px-5">
        <div>
          <h2 className="text-sm font-semibold">Recent requests</h2>
        </div>
        <span className="flex items-center gap-1.5 rounded-full bg-surface-2 px-2.5 py-1 text-[10px] font-medium text-text-muted"><span className={`size-1.5 rounded-full ${connected ? "bg-success" : "bg-text-subtle"}`} aria-hidden="true" />{connected ? "Live" : "Recent"}</span>
      </div>
      {!requests ? (
        <p role="status" className="m-auto py-10 text-sm text-text-muted">{fetching ? "Loading your activity…" : "Unavailable"}</p>
      ) : !requests.length ? (
        <div className="flex min-h-60 flex-1 flex-col items-center justify-center gap-3 px-5 py-10 text-center">
          <span aria-hidden="true" className="material-symbols-outlined rounded-2xl bg-surface-2 p-3 text-2xl text-text-subtle">swap_vert</span>
          <p className="text-sm font-medium text-text-muted">{filtered ? "No requests match these filters." : "No requests yet"}</p>
          {!filtered && <p className="max-w-xs text-xs leading-5 text-text-subtle">Your latest gateway requests will appear here automatically.</p>}
        </div>
      ) : (
        <div className="max-h-[340px] min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-5">
          {requests.map((r) => {
            const ok = !r.status || r.status === "ok" || r.status === "success";
            return (
              <div key={r.id || r.requestId || `${r.timestamp}-${r.model}-${r.provider}`} className="usage-request-row flex min-w-0 items-start gap-3 border-b border-border-subtle py-3.5 last:border-0">
                <span aria-label={ok ? "Successful request" : "Request error"} className={`mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full ${ok ? "bg-success/10 text-success" : "bg-danger/10 text-danger"}`}><span aria-hidden="true" className="material-symbols-outlined text-[16px]">{ok ? "check" : "priority_high"}</span></span>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-semibold text-text-main" data-i18n-skip title={r.model}>{r.model}</p>
                  <p className="mt-1 truncate text-[11px] text-text-subtle">{r.provider || "Gateway"} · <TimeAgo timestamp={r.timestamp} /></p>
                  {r.keyId && <p className="mt-1 text-[11px] text-text-muted">
                    <span>API key</span>: <span className="break-all" data-i18n-skip>{r.keyName || r.keyId}</span>
                    {r.keyName && r.keyName !== r.keyId && <code className="block break-all text-[10px]">{r.keyId}</code>}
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

function usageRows(dataMap, pendingMap = {}) {
  return Object.entries(dataMap || {})
    .map(([key, data]) => {
      // Legacy rows may omit counters altogether. An absent component cannot
      // contribute a measured zero to a group, nor complete a partial split.
      const promptTokens = hasCount(data.promptTokens) ? data.promptTokens : null;
      const completionTokens = hasCount(data.completionTokens) ? data.completionTokens : null;
      const cachedTokens = hasCount(data.cachedTokens) ? data.cachedTokens : null;
      const totalTokens = data.totalTokens === undefined
        ? addNullableCost(promptTokens, completionTokens) : hasCount(data.totalTokens) ? data.totalTokens : null;
      const totalCost = data.totalCost !== undefined ? data.totalCost : data.cost === undefined ? null : data.cost;
      // Preserve every recorded component, including null and zero. Legacy
      // totals cannot recover input/output/cache-write/reasoning/media rates.
      // Only the isolated cache-read component has a measured unused zero.
      const inputCost = data.inputCost !== undefined ? data.inputCost : null;
      const cachedCost = data.cachedCost !== undefined
        ? data.cachedCost
        : data.cachedTokens === 0 ? 0 : null;
      const outputCost = data.outputCost !== undefined ? data.outputCost : null;
      return { ...data, key, promptTokens, completionTokens, cachedTokens, totalTokens,
        cost: totalCost, totalCost, inputCost, cachedCost, outputCost, pending: hasCount(pendingMap[key]) ? pendingMap[key] : 0 };
    });
}

function getGroupKey(item, keyField, index) {
  switch (keyField) {
    case "rawModel": return item.rawModel || "Unknown Model";
    case "accountName": return item.connectionId
      ? JSON.stringify(["account", item.connectionId])
      : JSON.stringify(["legacy-account", item.provider || "", item.accountName || ""]);
    case "keyName":
      if (item.keyId) return JSON.stringify(["key", item.keyId]);
      if (item.keyGroupId) return JSON.stringify(["legacy-key", item.keyGroupId]);
      if (item.apiKeyKey === "local-no-key") return "local-no-key";
      // A legacy display mask isn't an identity. Keep each reported bucket
      // separate without placing an opaque (possibly raw) map key in storage.
      return JSON.stringify(["unidentified", index]);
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
  data.forEach((item, index) => {
    const gk = getGroupKey(item, keyField, index);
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
  // Sum in the snapshot's order, not the selected column's order. Even a
  // cent can change at a rounding boundary if we add floating costs in a
  // different order on each click. Only sort the display rows afterwards.
  const compare = (a, b) => compareUsageData(a, b, sortBy, sortOrder);
  for (const group of grouped) {
    if (group.items.length > 1) group.items.sort(compare);
  }
  if (sortBy === keyField) {
    grouped.sort((a, b) => compareUsageData(a, b, "groupLabel", sortOrder));
  } else if (grouped.length && Object.hasOwn(grouped[0].summary, sortBy)) {
    grouped.sort((a, b) => compare(a.summary, b.summary));
  } else {
    grouped.sort((a, b) => compare(a.items[0], b.items[0]));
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

// All of these controls are client-owned. A pending router navigation with a
// captured query could otherwise roll back a period or key picked since then.
function replaceUsageOption(name, value) {
  const url = new URL(window.location.href);
  if (value === null) url.searchParams.delete(name);
  else url.searchParams.set(name, value);
  window.history.replaceState(null, "", url);
}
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

export default function UsageStats({ period: periodProp, setPeriod: setPeriodProp, hidePeriodSelector = false, range = null } = {}) {
  const searchParams = useSearchParams();
  const [live, setLive] = useState(null);
  const [stream, setStream] = useState("connecting");
  const [generation, setGeneration] = useState(0);
  const [showKeys, setShowKeys] = useState(false);
  const [tableView, setTableView] = useState(() => {
    const view = searchParams.get("groupBy");
    return Object.hasOwn(GROUP_COLUMNS, view) ? view : "model";
  });
  const [viewMode, setViewMode] = useState(() => searchParams.get("metric") === "tokens" ? "tokens" : "costs");
  const sortBy = resolveUsageSort(searchParams.get("sortBy"), tableView, viewMode);
  const sortOrder = searchParams.get("sortOrder") === "desc" ? "desc" : "asc";
  const [connections, setConnections] = useState([]);
  const [periodLocal, setPeriodLocal] = useState("today");
  const historical = Boolean(range);
  const period = historical ? `${range.startDate} – ${range.endDate}` : periodProp ?? periodLocal;
  const setPeriod = setPeriodProp ?? setPeriodLocal;
  const scoped = searchParams.has("keyId");
  const keyId = scoped && searchParams.getAll("keyId").length === 1 ? searchParams.get("keyId") : null;
  const keys = useUsageReport("keys", period, { enabled: showKeys || scoped, range, live: showKeys });
  // Validate bookmarked identities against the configured-key projection.
  // Missing/duplicate IDs must not silently become an all-traffic report.
  const selected = scoped ? keys.snapshot?.data.keys.find(row => row.keyId === keyId) : null;
  const enabled = !scoped || Boolean(selected);
  const options = { keyId, enabled, range };
  const { snapshot: statsSnapshot, error: statsError, fetching, schedule: scheduleStats, retry: retryStats } =
    useUsageReport("stats", period, options);
  const { snapshot: chartSnapshot, error: chartError, fetching: chartFetching, schedule: scheduleChart, retry: retryChart } =
    useUsageReport("chart", period, options);
  const stats = statsSnapshot?.data;
  const globalView = !scoped && !historical;
  const activity = !historical && live?.keyId === keyId ? live : null;
  const streamConnected = !historical && stream === "open";
  const pending = globalView && streamConnected && (tableView === "model" || tableView === "account") ? activity?.pending : null;
  const { schedule: scheduleKeys, retry: retryKeys } = keys;
  const retry = useCallback(() => { retryStats(); retryChart(); retryKeys(); }, [retryStats, retryChart, retryKeys]);
  const toggleKeys = useCallback(() => setShowKeys(open => !open), []);
  const selectKey = useCallback(id => replaceUsageOption("keyId", id), []);

  // The routing map is global, not attributable to a selected client key.
  useEffect(() => {
    if (!globalView) return;
    const controller = new AbortController();
    const load = async path => {
      const response = await fetch(path, { signal: controller.signal });
      return response.ok ? response.json() : null;
    };
    Promise.allSettled([load("/api/providers"), load("/api/provider-nodes")])
      .then(([data, nodesData]) => {
        if (controller.signal.aborted) return;
        setConnections(topologyConnections(data.value?.connections || [], nodesData.value?.nodes || []));
      });
    return () => controller.abort();
  }, [globalView]);

  // Custom days have a bounded recent tail, not today's live activity. For
  // a selected key, subscribe only to that key's stream and never overlay
  // global pending/account data, including from older servers.
  useEffect(() => {
    if (!enabled || historical) return;
    const schedule = () => { scheduleStats(); scheduleChart(); scheduleKeys(); };
    const params = new URLSearchParams({ mode: "activity" });
    if (keyId !== null) params.set("keyId", keyId);
    const es = new EventSource(`/api/usage/stream?${params}`);
    let supportsNamedUpdates = false;
    let lastStreamSnapshot = null;
    const onUsageUpdated = () => {
      supportsNamedUpdates = true;
      lastStreamSnapshot = null;
      schedule();
    };
    es.addEventListener("usage-updated", onUsageUpdated);

    // Catch commits that occurred before subscription, including on reconnect.
    es.onopen = () => {
      supportsNamedUpdates = false;
      lastStreamSnapshot = null;
      setStream("open");
      schedule();
    };
    es.onerror = () => {
      setStream(es.readyState === EventSource.CLOSED ? "closed" : "retrying");
      // A disconnected stream cannot vouch for in-flight work. A later
      // buffered refresh must also be able to replace its frozen recent tail.
      setLive(previous => previous?.keyId === keyId && previous.recentRequests
        ? { keyId, recentRequests: previous.recentRequests, received: previous.received } : null);
    };

    es.onmessage = (e) => {
      try {
        const data = JSON.parse(e.data);
        if (!validActivity(data)) throw new Error("Invalid activity");
        // Older servers only send all-time snapshots. Committed aggregates and
        // breakdowns are invalidation hints, never selected-period totals.
        // Pending-only messages leave the committed snapshot unchanged.
        if (!supportsNamedUpdates) {
          const snapshot = committedStreamSnapshot(data);
          if (snapshot) {
            if (lastStreamSnapshot === null || !sameStreamSnapshot(lastStreamSnapshot, snapshot)) schedule();
            lastStreamSnapshot = snapshot;
          }
        }
        if (keyId !== null && data.recentRequests?.some(row => row.keyId !== keyId)) return;
        const fields = {};
        if (data.recentRequests) {
          fields.recentRequests = data.recentRequests;
          fields.received = performance.now();
        }
        if (keyId === null) {
          for (const key of ["activeRequests", "errorProvider", "pending"]) {
            if (Object.hasOwn(data, key)) fields[key] = data[key];
          }
        }
        if (!Object.keys(fields).length) return;
        setLive(previous => {
          const prev = previous?.keyId === keyId ? previous : null;
          const next = { ...prev, ...fields, keyId };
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
      setLive(null);
      setStream("connecting");
    };
  }, [generation, enabled, historical, keyId, scheduleStats, scheduleChart, scheduleKeys]);

  const toggleSort = useCallback((tableType, field) => {
    const url = new URL(window.location.href);
    const current = resolveUsageSort(url.searchParams.get("sortBy"), tableType, viewMode);
    const descending = url.searchParams.get("sortOrder") === "desc";
    url.searchParams.set("sortBy", field);
    url.searchParams.set("sortOrder", current === field && !descending ? "desc" : "asc");
    window.history.replaceState(null, "", url);
  }, [viewMode]);

  const chooseMetric = value => {
    setViewMode(value);
    replaceUsageOption("metric", value);
  };

  // Compute active table data
  const activeTableConfig = useMemo(() => {
    if (!stats) return null;
    switch (tableView) {
      case "model": {
        const pendingMap = pending?.byModel || {};
        return {
          columns: MODEL_COLUMNS,
          groupedData: groupDataByKey(usageRows(stats.byModel, pendingMap), "rawModel", sortBy, sortOrder),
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
              <td data-i18n-skip className={`px-6 py-3 font-medium transition-colors ${item.pending > 0 ? "text-primary" : ""}`}>{item.rawModel}</td>
              <td data-i18n-skip className="px-6 py-3"><Badge variant={item.pending > 0 ? "primary" : "neutral"} size="sm">{item.provider}</Badge></td>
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
            if (connPending && !data.modelAllocationUnknown) {
              const provider = data.rawProvider ?? data.provider;
              const modelKey = provider ? `${data.rawModel} (${provider})` : data.rawModel;
              pendingMap[accountKey] = connPending[modelKey] || 0;
            }
          });
        }
        return {
          columns: ACCOUNT_COLUMNS,
          groupedData: groupDataByKey(usageRows(stats.byAccount, pendingMap), "accountName", sortBy, sortOrder),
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
              <td data-i18n-skip className={`px-6 py-3 font-medium transition-colors ${item.pending > 0 ? "text-primary" : ""}`}>{item.accountName || `Account ${item.connectionId?.slice(0, 8)}...`}</td>
              <td data-i18n-skip={item.modelAllocationUnknown ? undefined : true} className={`px-6 py-3 font-medium transition-colors ${item.pending > 0 ? "text-primary" : ""}`}>{item.modelAllocationUnknown ? "Model allocation unavailable" : item.rawModel}</td>
              <td data-i18n-skip className="px-6 py-3"><Badge variant={item.pending > 0 ? "primary" : "neutral"} size="sm">{item.provider}</Badge></td>
              <td className="px-6 py-3 text-right">{fmt(item.requests)}</td>
              <td className="px-6 py-3 text-right text-text-muted whitespace-nowrap">{fmtTime(item.lastUsed)}</td>
            </>
          ),
        };
      }
      case "apiKey": {
        return {
          columns: API_KEY_COLUMNS,
          groupedData: groupDataByKey(usageRows(stats.byApiKey), "keyName", sortBy, sortOrder),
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
              <td data-i18n-skip className="px-6 py-3 font-medium">{item.keyName}</td>
              <td data-i18n-skip className="px-6 py-3">{item.rawModel}</td>
              <td data-i18n-skip className="px-6 py-3"><Badge variant="neutral" size="sm">{item.provider}</Badge></td>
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
          groupedData: groupDataByKey(usageRows(stats.byEndpoint), "endpoint", sortBy, sortOrder),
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
              <td data-i18n-skip className="px-6 py-3">{item.rawModel}</td>
              <td data-i18n-skip className="px-6 py-3"><Badge variant="neutral" size="sm">{item.provider}</Badge></td>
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
  const recentRequests = activity?.recentRequests && (streamConnected || !statsSnapshot || activity.received > statsSnapshot.startedAt)
    ? activity.recentRequests : statsSnapshot?.period === period ? stats?.recentRequests : null;
  const lastProvider = recentRequests?.[0]?.provider || "";
  const activeRequests = streamConnected ? activity?.activeRequests : undefined;
  const errorProvider = streamConnected ? activity?.errorProvider || "" : "";
  const topology = useMemo(() => globalView
    ? selectTopology(connections, stats?.byProvider, activeRequests, lastProvider, errorProvider) : null,
  [globalView, connections, stats?.byProvider, activeRequests, lastProvider, errorProvider]);
  const keyReport = (
    <UsageKeyReport open={showKeys} onToggle={toggleKeys} scoped={scoped} historical={historical} selected={selected}
      rows={keys.snapshot?.period === period ? keys.snapshot.data.keys : null}
      periodLabel={periodLabel(period)} error={keys.error} fetching={keys.fetching} onSelect={selectKey} onRefresh={retry} />
  );
  if (!enabled) return keyReport;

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

      {keyReport}
      {!historical && (stream === "closed" || stream === "retrying") && (
        <p role="status" className="flex flex-wrap gap-2 text-sm text-text-muted">
          <span>{stream === "closed" ? "Disconnected" : "Live updates disconnected. Reconnecting automatically."}</span>
          {stream === "closed" && <button type="button" onClick={() => setGeneration(value => value + 1)} className="font-semibold text-primary underline">Reconnect</button>}
          <button type="button" onClick={retry} className="font-semibold text-primary underline">Refresh now</button>
        </p>
      )}

      {statsError ? (
        <div role="alert" className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-warning/40 bg-bg-subtle p-3 text-sm text-text-main">
          <span>
            Could not load {periodLabel(period)} usage statistics. {statsError.message}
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
      {globalView && <UsageCurrentPricing period={period} onRepriced={retry} recordedUsage={statsSnapshot?.period === period ? statsSnapshot.data : null} />}

      {/* Keep period-specific charts separate from independently streamed activity. */}
      <div className="usage-chart-activity grid min-w-0 grid-cols-1 items-stretch gap-4 xl:grid-cols-[minmax(0,2.2fr)_minmax(280px,1fr)]">
        <UsageChart
          period={period}
          periodLabel={periodLabel(period)}
          snapshot={chartSnapshot}
          snapshotPeriodLabel={chartSnapshot ? periodLabel(chartSnapshot.period) : ""}
          error={chartError}
          fetching={chartFetching}
          onRetry={retry}
        />
        <RecentRequests requests={recentRequests} connected={streamConnected} fetching={fetching} filtered={!globalView} />
      </div>


      {/* Table with dropdown selector */}
      {stats && <div className="flex min-w-0 flex-col gap-4">
        <div className="flex flex-col gap-4 xl:flex-row xl:items-end xl:justify-between">
          <div>
            <h2 className="text-base font-semibold tracking-tight">Consumption breakdown</h2>
            <p className="mt-1 break-all text-xs text-text-muted">
              <span>{periodLabel(statsSnapshot.period)}</span>
              {selected && <> · <code>{selected.keyId}</code></>}
            </p>
          </div>
          <div className="flex flex-col gap-2 min-[440px]:flex-row">
          <select
            aria-label="Group usage by"
            value={tableView}
            onChange={event => { setTableView(event.target.value); replaceUsageOption("groupBy", event.target.value); }}
            className="min-h-10 w-full min-w-0 rounded-lg border border-border-subtle bg-surface px-3 text-xs font-medium text-text-main focus:outline-none focus:ring-2 focus:ring-primary/50 min-[440px]:w-auto"
            style={{ colorScheme: 'auto' }}
          >
            {TABLE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>{opt.label}</option>
            ))}
          </select>
          <div className="grid grid-cols-2 items-center gap-1 rounded-lg border border-border-subtle bg-surface-2 p-1">
            <button
              onClick={() => chooseMetric("costs")}
              aria-pressed={viewMode === "costs"}
              className={`min-h-8 rounded-md px-4 text-xs font-semibold transition-colors ${viewMode === "costs" ? "bg-surface text-text-main shadow-sm" : "text-text-muted hover:text-text-main"}`}
            >
              Costs
            </button>
            <button
              onClick={() => chooseMetric("tokens")}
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
      {globalView && (stats || activity ? (
        <Card padding="none" className="usage-routing-panel min-w-0 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle px-4 py-4 sm:px-5">
            <div>
              <h2 className="text-sm font-semibold">Your connected workspace</h2>
            </div>
            <span className="rounded-full bg-surface-2 px-3 py-1.5 text-xs text-text-muted">{topology.providers.length} {topology.providers.length === 1 ? "provider" : "providers"}</span>
          </div>
          <div className="p-0">
            <ProviderTopology {...topology} />
          </div>
        </Card>
      ) : fetching ? spinner : null)}
    </div>
  );
}
