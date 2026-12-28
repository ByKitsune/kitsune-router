"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import Card from "@/shared/components/Card";
import Button from "@/shared/components/Button";
import Drawer from "@/shared/components/Drawer";
import Pagination from "@/shared/components/Pagination";
import { formatTokens, formatMilliseconds, hasInvalidTokens, cacheWriteDetails } from "./requestDetailUsage";
import { readUsageJson } from "./useUsageReport";

const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const EXACT_FILTERS = ["provider", "model", "requestId", "connectionId", "status"];
const EMPTY_FILTERS = { provider: "", model: "", requestId: "", connectionId: "", status: "", httpStatus: "", minLatencyMs: "", startDate: "", endDate: "", nonZero: false };
const fieldStyle = "h-11 w-full min-w-0 rounded-lg border border-border-subtle bg-surface px-3 text-sm text-text-main focus-visible:outline-2 focus-visible:outline-primary";
const text = value => typeof value === "string" && value ? value : null;
const measured = value => Number.isFinite(value) && value >= 0;
const tier = value => text(value) && /^[a-z_0-9-]{1,40}$/i.test(value) ? value : null;
const modalities = { text_tokens: "Text", image_tokens: "Image", audio_tokens: "Audio", video_tokens: "Video", file_tokens: "File" };

function tokenBreakdown(tokens) {
  const prompt = tokens?.prompt_tokens_details;
  const input = tokens?.input_tokens_details;
  const completion = tokens?.completion_tokens_details;
  const output = tokens?.output_tokens_details;
  if (!prompt && !input && !completion && !output) return null;
  const rows = [];
  const read = (primary, alternate, field) => primary?.[field] === undefined ? alternate?.[field] : primary[field];
  for (const [field, label] of Object.entries(modalities)) {
    const counts = [read(prompt, input, field), read(prompt?.cached_tokens_details, input?.cached_tokens_details, field),
      read(completion, output, field)];
    if (counts.some(count => Number.isSafeInteger(count) && count >= 0)) {
      rows.push({ label, counts: counts.map(count => Number.isSafeInteger(count) && count >= 0 ? count.toLocaleString() : "—") });
    }
  }
  return rows.length ? rows : null;
}

// Even if an older gateway returns bodies, never retain them in the table,
// drawer state or button handlers. Render only known diagnostic metadata.
export function requestDetailMetadata(record) {
  const { latency, tokens, pxpipe } = record;
  const timestamp = text(record.timestamp) && new Date(record.timestamp);
  const input = formatTokens(tokens, "input");
  const output = formatTokens(tokens, "output");
  const total = formatTokens(tokens, "total");
  return {
    id: text(record.id),
    timestamp: timestamp && Number.isFinite(timestamp.getTime()) ? timestamp.toLocaleString() : "—",
    provider: text(record.provider), model: text(record.model), status: text(record.status), connectionId: text(record.connectionId),
    requestId: text(record.requestId) && REQUEST_ID.test(record.requestId) ? record.requestId : null,
    upstreamRequestId: text(record.upstreamRequestId) && REQUEST_ID.test(record.upstreamRequestId) ? record.upstreamRequestId : null,
    httpStatus: Number.isInteger(record.httpStatus) && record.httpStatus >= 100 && record.httpStatus <= 599 ? record.httpStatus : null,
    attempt: Number.isSafeInteger(record.attempt) && record.attempt > 0 ? record.attempt : null,
    comboPath: Array.isArray(record.comboPath) && record.comboPath.every(text) ? record.comboPath.join(" → ") : null,
    tokens: {
      input, output, total, cached: formatTokens(tokens, "cached"), creation: formatTokens(tokens, "creation"),
      reasoning: formatTokens(tokens, "reasoning"), toolInput: formatTokens(tokens, "toolInput"), cacheWrites: cacheWriteDetails(tokens),
      partial: tokens?.token_counts_partial === true || tokens?.token_counts_missing === true
        || (total !== "—" && (input === "—" || output === "—")),
      reportedCost: measured(tokens?.cost) ? tokens.cost : null,
      requestedTier: tier(tokens?.requestedServiceTier), reportedTier: tier(tokens?.actualServiceTier),
      breakdown: tokenBreakdown(tokens),
      estimated: tokens?.estimated === true, invalid: hasInvalidTokens(tokens),
    },
    latency: {
      ttft: formatMilliseconds(latency?.ttft), total: formatMilliseconds(latency?.total),
      prepare: measured(latency?.requestPrepareMs) ? formatMilliseconds(latency.requestPrepareMs) : null,
      headers: measured(latency?.upstreamHeadersMs) ? formatMilliseconds(latency.upstreamHeadersMs) : null,
    },
    pxpipe: typeof pxpipe?.applied === "boolean" ? {
      applied: pxpipe.applied,
      before: measured(pxpipe.tokensBeforeEst) ? pxpipe.tokensBeforeEst.toLocaleString() : "—",
      after: measured(pxpipe.tokensAfterEst) ? pxpipe.tokensAfterEst.toLocaleString() : "—",
      saved: measured(pxpipe.savedPct) ? `${pxpipe.savedPct}%` : "—",
      images: measured(pxpipe.imageCount) ? pxpipe.imageCount : "—",
      duration: formatMilliseconds(pxpipe.durationMs),
      reason: text(pxpipe.reason) && /^[a-z_]{1,60}$/.test(pxpipe.reason) ? pxpipe.reason : null,
    } : null,
  };
}

function UsageQuality({ tokens }) {
  if (!tokens.estimated && !tokens.invalid && !tokens.partial) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5 font-sans text-[10px] font-medium">
      {tokens.partial && (
        <span className="rounded-md bg-surface-2 px-1.5 py-1 text-text-muted" title="The provider did not report the full input and output split.">
          Partial usage{tokens.total !== "—" && <> · <code>{tokens.total}</code> total</>}
        </span>
      )}
      {tokens.estimated && (
        <span className="rounded-md bg-surface-2 px-1.5 py-1 text-text-muted" title="Token counts were estimated locally, not measured by the provider.">Estimated tokens</span>
      )}
      {tokens.invalid && (
        <span className="rounded-md bg-amber-500/10 px-1.5 py-1 text-amber-800 dark:text-amber-300" title="Some recorded usage counters are invalid or inconsistent.">Invalid usage</span>
      )}
    </div>
  );
}

function Status({ status }) {
  const color = status === "success" ? "text-green-700 dark:text-green-300"
    : status === "error" || status === "failed" ? "text-red-700 dark:text-red-300" : "text-text-muted";
  return <span className={`font-medium ${color}`}>{status || "—"}</span>;
}

export function RequestDetailPanel({ detail, providerName }) {
  const { latency, tokens, pxpipe } = detail;
  return (
    <div className="usage-request-detail space-y-4">
      {(detail.requestId || detail.attempt || detail.comboPath || detail.upstreamRequestId || detail.httpStatus) && (
        <div className="space-y-2 text-sm [overflow-wrap:anywhere]">
          {detail.requestId && <div>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-text-muted">Request ID</span>
              <Link prefetch={false} href={`/dashboard/console-log?requestId=${encodeURIComponent(detail.requestId)}`}
                className="inline-flex items-center gap-1 text-xs font-semibold text-primary underline underline-offset-4">
                View in console <span aria-hidden="true" className="material-symbols-outlined text-[16px]">terminal</span>
              </Link>
            </div>
            <code>{detail.requestId}</code>
          </div>}
          {detail.upstreamRequestId && <div><span className="text-text-muted">Upstream request ID:</span> <code>{detail.upstreamRequestId}</code></div>}
          {detail.httpStatus && <div><span className="text-text-muted">HTTP status:</span> <code>{detail.httpStatus}</code></div>}
          {detail.attempt && <div><span className="text-text-muted">Attempt:</span> <code>{detail.attempt}</code></div>}
          {detail.comboPath && <div><span className="text-text-muted">Combo path:</span> <code>{detail.comboPath}</code></div>}
        </div>
      )}
      <div className="usage-detail-summary grid min-w-0 grid-cols-1 overflow-hidden rounded-xl border border-border-subtle text-sm sm:grid-cols-2">
        <div><span className="text-text-muted">ID:</span> <code>{detail.id || "—"}</code></div>
        <div><span className="text-text-muted">Timestamp:</span> <span>{detail.timestamp}</span></div>
        <div>
          <span className="text-text-muted">Provider:</span> <span data-i18n-skip>{providerName || detail.provider || "—"}</span>
          {providerName && detail.provider && providerName !== detail.provider && <code className="mt-1 block text-xs text-text-muted">{detail.provider}</code>}
        </div>
        {detail.connectionId && <div><span className="text-text-muted">Account ID</span> <code>{detail.connectionId}</code></div>}
        <div><span className="text-text-muted">Model:</span> <code>{detail.model || "—"}</code><UsageQuality tokens={tokens} /></div>
        <div><span className="text-text-muted">Status:</span> <Status status={detail.status} /></div>
        <div>
          <span className="text-text-muted">Latency:</span>{" "}
          <span className="font-mono">TTFT {latency.ttft} / Total {latency.total}</span>
          {latency.prepare && <div className="mt-1 text-xs"><span className="text-text-muted">Request preparation:</span> <code>{latency.prepare}</code></div>}
          {latency.headers && <div className="mt-1 text-xs"><span className="text-text-muted">Upstream headers:</span> <code>{latency.headers}</code></div>}
        </div>
        <div><span className="text-text-muted">Input Tokens:</span> <code>{tokens.input}</code></div>
        <div><span className="text-text-muted">Cached Tokens:</span> <code>{tokens.cached}</code></div>
        <div><span className="text-text-muted">Cache Creation:</span> <code>{tokens.creation}</code></div>
        {tokens.cacheWrites.map(({ label, value }) => <div key={label}><span className="text-text-muted">{label}</span> <code>{value}</code></div>)}
        <div><span className="text-text-muted">Output Tokens:</span> <code>{tokens.output}</code></div>
        {tokens.total !== "—" && !tokens.partial && <div><span className="text-text-muted">Total Tokens:</span> <code>{tokens.total}</code></div>}
        {tokens.reasoning !== "—" && <div><span className="text-text-muted">Reasoning</span> <code>{tokens.reasoning}</code></div>}
        {tokens.toolInput !== "—" && <div><span className="text-text-muted"><span>Tools</span> · <span>Input Tokens</span></span> <code>{tokens.toolInput}</code></div>}
        {tokens.reportedCost !== null && <div><span className="text-text-muted">Provider-reported cost</span> <code>{tokens.reportedCost}</code></div>}
      </div>
      {(tokens.requestedTier || tokens.reportedTier) && (
        <dl className="flex flex-wrap gap-x-6 gap-y-2 text-sm [overflow-wrap:anywhere]">
          <div><dt className="text-text-muted">Requested tier</dt><dd><code>{tokens.requestedTier || "—"}</code></dd></div>
          <div><dt className="text-text-muted">Provider-reported tier</dt><dd><code>{tokens.reportedTier || "—"}</code></dd></div>
        </dl>
      )}
      {tokens.breakdown && (
        <table className="w-full table-fixed text-right text-xs tabular-nums [overflow-wrap:anywhere]">
          <caption className="mb-2 text-left text-sm font-medium">Token breakdown</caption>
          <thead className="text-text-muted"><tr>
            <th scope="col" className="text-left">Type</th><th scope="col">Input Tokens</th>
            <th scope="col">Cached</th><th scope="col">Output Tokens</th>
          </tr></thead>
          <tbody>{tokens.breakdown.map(({ label, counts }) => (
            <tr key={label} className="border-t border-border-subtle">
              <th scope="row" className="py-2 text-left font-medium">{label}</th>
              {counts.map((count, index) => <td key={index}>{count}</td>)}
            </tr>
          ))}</tbody>
        </table>
      )}
      {pxpipe && (
        <div className="rounded-lg border border-border-subtle p-4">
          <div className="mb-2 flex items-center gap-2">
            <span className="material-symbols-outlined text-[18px] text-text-muted" aria-hidden="true">image</span>
            <span className="text-sm font-semibold">PXPIPE</span>
            <span className={`rounded px-2 py-0.5 text-xs ${pxpipe.applied ? "bg-green-500/15 text-green-700 dark:text-green-300" : "bg-amber-500/15 text-amber-800 dark:text-amber-300"}`}>
              {pxpipe.applied ? "Activated" : "Skipped"}
            </span>
          </div>
          {pxpipe.applied ? (
            <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
              <div><span className="block text-xs text-text-muted">Original (est.)</span><code>{pxpipe.before} tokens</code></div>
              <div><span className="block text-xs text-text-muted">Compressed (est.)</span><code>{pxpipe.after} tokens</code></div>
              <div><span className="block text-xs text-text-muted">Saved</span><code>{pxpipe.saved}</code></div>
              <div><span className="block text-xs text-text-muted">Images</span><code>{pxpipe.images} ({pxpipe.duration})</code></div>
            </div>
          ) : pxpipe.reason && <p className="text-sm text-text-muted">Reason: <code>{pxpipe.reason}</code></p>}
        </div>
      )}
      <p className="flex items-center gap-2 text-xs text-text-muted">
        <span aria-hidden="true" className="material-symbols-outlined text-[16px]">lock</span><span>Content redacted</span>
      </p>
    </div>
  );
}

function useHistoryContext(refresh) {
  const [providers, setProviders] = useState(new Map());
  const [observability, setObservability] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    // The distinct-provider endpoint already resolves custom node names.
    readUsageJson("/api/usage/providers", signal).then(data => {
      if (signal.aborted) return;
      const names = new Map();
      for (const row of data.providers) {
        if (text(row?.id)) names.set(row.id, text(row.name) || row.id);
      }
      setProviders(names);
    }).catch(() => { if (!signal.aborted) setProviders(null); });
    readUsageJson("/api/settings", signal).then(data => {
      if (signal.aborted) return;
      const enabled = data.observabilityEnabled ?? (data.enableRequestLogsDefined ? data.enableRequestLogs : data.enableObservability);
      const source = ["OBSERVABILITY_ENABLED", "ENABLE_REQUEST_LOGS"].includes(data.observabilitySource) ? data.observabilitySource : null;
      setObservability({ enabled, source });
    }).catch(() => { if (!signal.aborted) setObservability(null); });
    return () => controller.abort();
  }, [refresh]);
  return { providers, observability };
}

function RecordedFilter({ accounts = false, inputRef, value, provider, onChange }) {
  const field = accounts ? "accounts" : "models";
  const id = accounts ? "account-filter" : "model-filter";
  const [active, setActive] = useState(false);
  const [suggestions, setSuggestions] = useState(null);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      try {
        const params = new URLSearchParams({ provider, contains: value });
        const data = await readUsageJson(`/api/usage/request-details/${field}?${params}`, signal);
        if (signal.aborted || !Array.isArray(data[field])) return;
        const options = [];
        for (const row of data[field]) {
          if (!accounts && text(row)) options.push({ id: row });
          if (accounts && text(row?.id) && text(row.provider) && (!provider || row.provider === provider)) {
            options.push({ id: row.id, label: text(row.name) ? `${row.name} · ${row.provider}` : row.provider });
          }
        }
        setSuggestions({ value, provider, options });
      } catch { /* Optional suggestions: the exact-match field still works. */ }
    };
    const timer = setTimeout(load, value ? 250 : 0);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [accounts, active, field, provider, value]);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id}>{accounts ? "Account ID" : "Model"}</label>
      <input ref={inputRef} type="search" id={id} list={`recorded-${field}`} value={value} maxLength={200}
        placeholder={accounts ? "Exact account ID" : "Exact model ID"} autoComplete="off" spellCheck={false}
        onFocus={() => setActive(true)} onBlur={() => { setActive(false); setSuggestions(null); }}
        onChange={event => onChange(event.target.value)} className={fieldStyle} />
      <datalist id={`recorded-${field}`}>
        {suggestions?.value === value && suggestions.provider === provider &&
          suggestions.options.map(option => <option key={option.id} value={option.id} label={option.label} />)}
      </datalist>
    </div>
  );
}

export function requestDetailsUrl(query) {
  const { filters, page, pageSize } = query;
  const params = new URLSearchParams({ page, pageSize, totals: "1" });
  for (const key of EXACT_FILTERS) {
    if (filters[key]) params.set(key, filters[key]);
  }
  if (filters.httpStatus) params.set("httpStatus", filters.httpStatus);
  if (filters.minLatencyMs === 0 || filters.minLatencyMs) params.set("minLatencyMs", filters.minLatencyMs);
  if (filters.nonZero) params.set("nonZero", "1");
  // datetime-local refers to the operator's clock, not the server's timezone.
  if (filters.startDate) params.set("startDate", new Date(filters.startDate).toISOString());
  if (filters.endDate) params.set("endDate", new Date(filters.endDate).toISOString());
  return `/api/usage/request-details?${params}`;
}

const totalFields = ["input", "cached", "creation", "output", "total"];

function historyTotals(value, requests) {
  if (!value || value.requests !== requests) return null;
  const tokens = {};
  for (const field of totalFields) {
    const entry = value.tokens?.[field];
    if (!Number.isSafeInteger(entry?.unknownRequests) || entry.unknownRequests < 0 || entry.unknownRequests > requests) return null;
    const measured = entry.unknownRequests ? entry.knownTokens : entry.total;
    tokens[field] = {
      value: Number.isSafeInteger(measured) && measured >= 0 && entry.unknownRequests < requests ? measured.toLocaleString() : null,
      partial: entry.unknownRequests > 0,
    };
  }
  const latency = {};
  for (const field of ["ttft", "total"]) {
    const point = value.latency?.[field];
    if (!Number.isSafeInteger(point?.samples) || point.samples < 0 || point.samples > requests) return null;
    latency[field] = { samples: point.samples, mean: point.samples ? formatMilliseconds(point.meanMs) : "—" };
  }
  const duration = value.latency.total.knownMs;
  if (latency.total.samples && measured(duration)) {
    const minutes = Math.floor(duration / 60_000);
    latency.total.duration = minutes >= 60
      ? `${Math.floor(minutes / 60).toLocaleString()}h ${minutes % 60}m`
      : minutes > 0 ? `${minutes}m ${Math.floor(duration / 1000) % 60}s` : formatMilliseconds(duration);
  }
  return { requests, tokens, latency };
}

function TotalTokens({ metric }) {
  return (
    <>
      <span>{metric.value ?? "Not specified"}</span>
      {metric.partial && metric.value !== null && <span className="block text-[10px] font-normal text-text-muted">known subtotal</span>}
    </>
  );
}

function HistoryFooter({ totals }) {
  const { requests, tokens, latency } = totals;
  return (
    <tfoot className="border-t border-border-subtle bg-surface-2/60 font-medium">
      <tr>
        <th scope="row" colSpan={2} className="py-3 text-left">
          <span>All pages</span>
          <div className="mt-1 font-normal text-text-muted"><span>Total requests</span>: {requests.toLocaleString()}</div>
        </th>
        <td><span className="block text-text-muted">Total Tokens</span><TotalTokens metric={tokens.total} /></td>
        {["input", "cached", "creation", "output"].map(field => (
          <td key={field} className="text-right"><TotalTokens metric={tokens[field]} /></td>
        ))}
        <td colSpan={2} className="whitespace-nowrap py-3">
          {latency.total.duration && <div className="mb-1">
            <span>Total duration</span>: {latency.total.duration}
            {latency.total.samples < requests && <span className="block text-[10px] font-normal text-text-muted">known subtotal</span>}
          </div>}
          <span className="text-text-muted">Average</span>
          <div>TTFT: {latency.ttft.mean} ({latency.ttft.samples.toLocaleString()}/{requests.toLocaleString()})</div>
          <div><span>Total:</span> {latency.total.mean} ({latency.total.samples.toLocaleString()}/{requests.toLocaleString()})</div>
        </td>
      </tr>
    </tfoot>
  );
}

function queueNotice(queue) {
  const pending = queue?.pending;
  const dropped = queue?.dropped;
  if (!Number.isSafeInteger(pending) || pending < 0 || !Number.isSafeInteger(dropped) || dropped < 0 || (!pending && !dropped)) return null;
  return { pending, dropped, retrying: queue.retrying === true };
}

export default function RequestDetailsTab() {
  const links = useSearchParams().getAll("requestId");
  const linkedId = links.length > 1 ? "" : links[0] ?? null;
  const [lastLink, setLastLink] = useState(linkedId);
  const [query, setQuery] = useState(() => ({
    filters: { ...EMPTY_FILTERS, requestId: linkedId ?? "" },
    page: 1, pageSize: 20, refresh: 0,
  }));
  const [result, setResult] = useState(null);
  const [selected, setSelected] = useState(null);
  const accountFilter = useRef(null);
  const historyHeading = useRef(null);
  const { providers, observability } = useHistoryContext(query.refresh);
  const { filters, page, pageSize } = query;
  const filtered = Object.values(filters).some(Boolean);
  const invalidId = (filters.requestId !== "" || linkedId === "") && !REQUEST_ID.test(filters.requestId);
  const invalidRange = filters.startDate && filters.endDate && new Date(filters.startDate) > new Date(filters.endDate);
  const invalidStatus = filters.httpStatus !== "" && !/^[1-5][0-9]{2}$/.test(filters.httpStatus);
  const invalidLatency = filters.minLatencyMs !== "" && (!/^[0-9]+$/.test(filters.minLatencyMs) || !Number.isSafeInteger(Number(filters.minLatencyMs)));
  const invalid = Boolean(invalidId || invalidRange || invalidStatus || invalidLatency);

  // The parent Usage page owns a Suspense boundary and can navigate between
  // two request URLs without remounting this tab.
  if (linkedId !== lastLink) {
    setLastLink(linkedId);
    if (linkedId !== null || filters.requestId === lastLink) {
      setQuery({ ...query, page: 1, delay: false, filters: { ...EMPTY_FILTERS, requestId: linkedId ?? "" } });
    }
  }

  useEffect(() => {
    if (invalid) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const { details, pagination, totals, localQueue } = await readUsageJson(requestDetailsUrl(query), signal);
        if (signal.aborted) return;
        // Do not silently filter a page locally. Its totals would still
        // describe a different scope, even if the remaining rows matched.
        const { totalItems, beforeTokens } = pagination;
        const remaining = Math.max(0, totalItems - (query.page - 1) * query.pageSize);
        if (!Array.isArray(details) || !Number.isSafeInteger(totalItems) || totalItems < 0
            || pagination.page !== query.page || pagination.pageSize !== query.pageSize
            || details.length > Math.min(query.pageSize, remaining)
            || (!details.length && remaining > 0)
            || (query.filters.nonZero && (!Number.isSafeInteger(beforeTokens) || beforeTokens < totalItems))) throw new Error();
        const records = details.map(requestDetailMetadata);
        for (const key of EXACT_FILTERS) {
          if (query.filters[key] && records.some(row => row[key] !== query.filters[key])) throw new Error();
        }
        const { httpStatus, minLatencyMs } = query.filters;
        if (httpStatus && records.some(row => row.httpStatus !== Number(httpStatus))) throw new Error();
        if (minLatencyMs && details.some(row => row.status === "streaming" || !measured(row.latency?.total)
          || row.latency.total < Number(minLatencyMs))) throw new Error();
        setResult({ query, details: records, totalItems, beforeTokens, totals: historyTotals(totals, totalItems), queue: queueNotice(localQueue) });
      } catch {
        if (!signal.aborted) setResult({ query, failed: true });
      }
    }
    const timer = query.delay ? setTimeout(load, 250) : null;
    if (!query.delay) load();
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, invalid]);

  // Key both rows and totals to the exact request, including manual retries.
  const current = result?.query === query ? result : null;
  const loading = !invalid && !current;
  const selectedDetail = current?.details?.includes(selected) ? selected : null;
  function changeFilters(patch, delay = false) {
    setQuery({ ...query, filters: { ...filters, ...patch }, page: 1, delay });
    if (linkedId !== null && Object.hasOwn(patch, "requestId")) {
      const url = new URL(window.location.href);
      url.searchParams.delete("requestId");
      window.history.replaceState(null, "", url);
    }
  }
  const refresh = () => setQuery({ ...query, delay: false, refresh: query.refresh + 1 });
  function changePage(page, nextSize = pageSize) {
    historyHeading.current?.focus();
    setQuery({ ...query, page, pageSize: nextSize, delay: false });
  }
  const providerName = id => providers?.get(id) || id || "—";

  return (
    <div className="usage-request-workspace flex min-w-0 flex-col gap-5">
      <section className="workspace-toolbar usage-request-filters min-w-0" aria-label="Filter your activity">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Filter your activity</h2>
          <Button variant="ghost" size="sm" onClick={() => changeFilters(EMPTY_FILTERS)} disabled={!filtered && linkedId === null}>Clear Filters</Button>
        </div>
        <div className="grid grid-cols-1 gap-3 text-sm font-medium text-text-main sm:grid-cols-2 xl:grid-cols-4">
          <div className="flex min-w-0 flex-col gap-1.5">
            <label htmlFor="provider-filter">Provider</label>
            <select id="provider-filter" value={filters.provider} onChange={event => changeFilters({ provider: event.target.value, model: "", connectionId: "" })} className={fieldStyle}>
              <option value="">All Providers</option>
              {filters.provider && !providers?.has(filters.provider) && <option data-i18n-skip value={filters.provider}>{filters.provider}</option>}
              {providers && Array.from(providers, ([id, name]) => <option data-i18n-skip key={id} value={id}>{name}</option>)}
            </select>
          </div>
          <RecordedFilter value={filters.model} provider={filters.provider} onChange={model => changeFilters({ model }, true)} />
          <RecordedFilter accounts inputRef={accountFilter} value={filters.connectionId} provider={filters.provider}
            onChange={connectionId => changeFilters({ connectionId }, true)} />
          <label className="flex min-w-0 flex-col gap-1.5" htmlFor="request-id-filter">Request ID
            <input type="search" id="request-id-filter" value={filters.requestId} placeholder="Exact request ID" autoComplete="off" spellCheck={false}
              aria-invalid={Boolean(invalidId)} aria-describedby={invalidId ? "request-id-error" : undefined}
              onChange={event => changeFilters({ requestId: event.target.value }, true)} className={fieldStyle} />
          </label>
          <label className="flex min-w-0 flex-col gap-1.5" htmlFor="start-date-filter">Start Date
            <input id="start-date-filter" type="datetime-local" value={filters.startDate} onChange={event => changeFilters({ startDate: event.target.value })} className={fieldStyle} />
          </label>
          <label className="flex min-w-0 flex-col gap-1.5" htmlFor="end-date-filter">End Date
            <input id="end-date-filter" type="datetime-local" value={filters.endDate} onChange={event => changeFilters({ endDate: event.target.value })}
              aria-invalid={Boolean(invalidRange)} aria-describedby={invalidRange ? "date-range-error" : undefined} className={fieldStyle} />
          </label>
          <label className="flex min-w-0 flex-col gap-1.5" htmlFor="status-filter">Status
            <input type="search" id="status-filter" list="recorded-statuses" value={filters.status} maxLength={200} autoComplete="off" spellCheck={false}
              onChange={event => changeFilters({ status: event.target.value }, true)} className={fieldStyle} />
            <datalist id="recorded-statuses">{["success", "error", "failed", "aborted", "streaming", "ok"].map(status => <option key={status} value={status} />)}</datalist>
          </label>
          <div className="grid min-w-0 grid-cols-2 gap-3">
            <label className="flex min-w-0 flex-col justify-end gap-1.5" htmlFor="http-status-filter">HTTP status
              <input type="text" id="http-status-filter" inputMode="numeric" autoComplete="off" value={filters.httpStatus}
                aria-invalid={invalidStatus} aria-describedby={invalidStatus ? "http-status-error" : undefined}
                onChange={event => changeFilters({ httpStatus: event.target.value }, true)} className={fieldStyle} />
            </label>
            <label className="flex min-w-0 flex-col justify-end gap-1.5" htmlFor="min-latency-filter">Min. total (ms)
              <input type="text" id="min-latency-filter" inputMode="numeric" autoComplete="off" value={filters.minLatencyMs}
                aria-invalid={invalidLatency} aria-describedby={invalidLatency ? "min-latency-error" : undefined}
                onChange={event => changeFilters({ minLatencyMs: event.target.value }, true)} className={fieldStyle} />
            </label>
          </div>
          <label className="flex min-h-11 cursor-pointer items-center gap-2 self-end">
            <input type="checkbox" checked={filters.nonZero} onChange={event => changeFilters({ nonZero: event.target.checked })} className="size-4 accent-primary" />
            Only non-zero usage
          </label>
        </div>
        {invalidId && <p role="alert" id="request-id-error" className="mt-2 text-sm text-red-700 dark:text-red-300">Enter a valid request ID.</p>}
        {invalidStatus && <p role="alert" id="http-status-error" className="mt-2 text-sm text-red-700 dark:text-red-300">Enter an HTTP status from 100 to 599.</p>}
        {invalidLatency && <p role="alert" id="min-latency-error" className="mt-2 text-sm text-red-700 dark:text-red-300">Enter a non-negative whole number of milliseconds.</p>}
        {invalidRange && <p role="alert" id="date-range-error" className="mt-2 text-sm text-red-700 dark:text-red-300">End date must not precede the start date.</p>}
        {!providers && <p role="status" className="mt-2 text-xs text-text-muted">Provider names are unavailable. Refresh to try again.</p>}
      </section>

      <Card padding="none" className="usage-history-panel min-w-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle px-4 py-3 sm:px-5">
          <div className="flex flex-wrap items-center gap-3">
            <h2 ref={historyHeading} tabIndex={-1} className="scroll-mt-20 text-sm font-semibold">Request history</h2>
            {current?.details && <span className="text-xs tabular-nums text-text-muted">
              {filters.nonZero ? `Showing ${current.totalItems.toLocaleString()} non-zero` : `${current.totalItems.toLocaleString()} recorded`}
              {filters.nonZero && Number.isSafeInteger(current.beforeTokens) && <> / {current.beforeTokens.toLocaleString()} recorded</>}
            </span>}
          </div>
          <Button variant="outline" size="sm" icon="refresh" onClick={refresh} disabled={loading || invalid}>Refresh</Button>
        </div>
        {observability?.enabled === false && (
          <div role="status" className="space-y-1 border-b border-border-subtle bg-surface-2/50 px-4 py-3 text-sm text-text-muted [overflow-wrap:anywhere] sm:px-5">
            <p>Observability is disabled — request details are not recorded.</p>
            {observability.source
              ? <p>Managed by environment variable <code>{observability.source}</code>.</p>
              : <Link href="/dashboard/profile#observability" className="text-primary underline">Profile → Observability</Link>}
          </div>
        )}
        {current?.queue && (
          <div role="status" className="flex flex-wrap gap-x-5 gap-y-1 border-b border-border-subtle px-4 py-3 text-xs text-text-muted sm:px-5">
            {current.queue.pending > 0 && <span>
              <span>Pending detail writes on this instance:</span> {current.queue.pending.toLocaleString()}
              {current.queue.retrying && <> · <span>Retry pending</span></>}
            </span>}
            {current.queue.dropped > 0 && <span className="text-amber-800 dark:text-amber-300">
              <span>Detail writes dropped on this instance:</span> {current.queue.dropped.toLocaleString()}
            </span>}
          </div>
        )}
        {invalid ? null : loading ? (
          <div role="status" className="flex items-center justify-center gap-2 p-8 text-sm text-text-muted">
            <span aria-hidden="true" className="material-symbols-outlined animate-spin text-[20px] motion-reduce:animate-none">progress_activity</span>Loading...
          </div>
        ) : current.failed ? (
          <p role="alert" className="p-6 text-center text-sm text-red-700 dark:text-red-300">Could not load request history. Refresh to try again.</p>
        ) : current.details.length === 0 ? (
          <div className="space-y-2 p-6 text-center text-sm text-text-muted">
            <p role="status">{current.totalItems > 0 ? "This page is no longer available."
              : filtered ? "No requests match these filters." : "No request details found"}</p>
            {page > 1 && <Button size="sm" variant="outline" onClick={() => changePage(1)}>First page</Button>}
          </div>
        ) : (
          <>
            <div className="overflow-x-auto overscroll-x-contain" role="region" aria-label="Request history table" tabIndex={0}>
              <table className="usage-data-table w-full min-w-[880px] text-xs">
                <thead className="bg-surface-2/60">
                  <tr className="border-b border-black/5 text-left text-[11px] text-text-muted dark:border-white/5">
                    <th className="py-3 font-medium">Timestamp</th>
                    <th className="py-3 font-medium">Model</th>
                    <th className="py-3 font-medium">Provider</th>
                    <th className="py-3 text-right font-medium">Input Tokens</th>
                    <th className="py-3 text-right font-medium">Cached</th>
                    <th className="py-3 text-right font-medium">Cache Creation</th>
                    <th className="py-3 text-right font-medium">Output Tokens</th>
                    <th className="py-3 font-medium">Latency</th>
                    <th className="py-3 text-center font-medium">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {current.details.map((detail, index) => (
                    <tr key={`${detail.id}:${index}`} className="border-b border-border-subtle text-sm text-text-main last:border-b-0 hover:bg-surface-2/50">
                      <td className="max-w-[240px] whitespace-nowrap py-3">
                        {detail.timestamp}
                        {detail.requestId && <code className="mt-1 block truncate text-xs text-text-muted" title={detail.requestId}>{detail.requestId}</code>}
                      </td>
                      <td className="max-w-[260px] py-3">
                        <div className="truncate font-mono" data-i18n-skip>{detail.model || "—"}</div>
                        <div className="mt-1 flex flex-wrap gap-x-2 text-xs text-text-muted">
                          <Status status={detail.status} />
                          {detail.httpStatus && <code>HTTP {detail.httpStatus}</code>}
                          {detail.attempt && <span>Attempt: <code>{detail.attempt}</code></span>}
                        </div>
                        <UsageQuality tokens={detail.tokens} />
                      </td>
                      <td className="max-w-[180px] py-3 font-medium">
                        <div className="truncate" data-i18n-skip>{providerName(detail.provider)}</div>
                        {detail.connectionId && <button type="button" className="mt-1 block min-h-8 max-w-full truncate text-left text-xs text-primary underline"
                          onClick={() => { changeFilters({ connectionId: detail.connectionId }); accountFilter.current?.focus(); }}>
                          <span className="sr-only">Account ID</span> <code title={detail.connectionId}>{detail.connectionId}</code>
                        </button>}
                      </td>
                      <td className="py-3 text-right font-mono">{detail.tokens.input}</td>
                      <td className="py-3 text-right font-mono">{detail.tokens.cached}</td>
                      <td className="py-3 text-right font-mono">{detail.tokens.creation}</td>
                      <td className="py-3 text-right font-mono">{detail.tokens.output}</td>
                      <td className="whitespace-nowrap py-3 text-xs text-text-muted">
                        <div>TTFT: <span className="font-mono">{detail.latency.ttft}</span></div>
                        <div>Total: <span className="font-mono">{detail.latency.total}</span></div>
                      </td>
                      <td className="py-3 text-center"><Button variant="outline" size="sm" onClick={() => setSelected(detail)}>Detail</Button></td>
                    </tr>
                  ))}
                </tbody>
                {current.totals && <HistoryFooter totals={current.totals} />}
              </table>
            </div>
            <div className="border-t border-border-subtle">
              <Pagination currentPage={page} pageSize={pageSize} totalItems={current.totalItems}
                onPageChange={changePage}
                onPageSizeChange={next => changePage(1, next)} />
            </div>
          </>
        )}
      </Card>
      <Drawer isOpen={Boolean(selectedDetail)} onClose={() => setSelected(null)} title="Request Details" width="lg">
        {selectedDetail && <RequestDetailPanel detail={selectedDetail} providerName={providerName(selectedDetail.provider)} />}
      </Drawer>
    </div>
  );
}
