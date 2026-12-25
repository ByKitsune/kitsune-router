"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import Card from "@/shared/components/Card";
import Button from "@/shared/components/Button";
import Drawer from "@/shared/components/Drawer";
import Pagination from "@/shared/components/Pagination";
import { formatTokens, formatMilliseconds, hasInvalidTokens } from "./requestDetailUsage";

const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const EMPTY_FILTERS = { provider: "", model: "", requestId: "", startDate: "", endDate: "", nonZero: false };
const fieldStyle = "h-11 w-full min-w-0 rounded-lg border border-border-subtle bg-surface px-3 text-sm text-text-main focus-visible:outline-2 focus-visible:outline-primary";
const text = value => typeof value === "string" && value ? value : null;
const measured = value => Number.isFinite(value) && value >= 0;

// Even if an older gateway returns bodies, never retain them in the table,
// drawer state or button handlers. Render only known diagnostic metadata.
export function requestDetailMetadata(record) {
  const { latency, tokens, pxpipe } = record;
  const timestamp = text(record.timestamp) && new Date(record.timestamp);
  return {
    id: text(record.id),
    timestamp: timestamp && Number.isFinite(timestamp.getTime()) ? timestamp.toLocaleString() : "—",
    provider: text(record.provider), model: text(record.model), status: text(record.status),
    requestId: text(record.requestId) && REQUEST_ID.test(record.requestId) ? record.requestId : null,
    upstreamRequestId: text(record.upstreamRequestId) && REQUEST_ID.test(record.upstreamRequestId) ? record.upstreamRequestId : null,
    httpStatus: Number.isInteger(record.httpStatus) && record.httpStatus >= 100 && record.httpStatus <= 599 ? record.httpStatus : null,
    attempt: Number.isSafeInteger(record.attempt) && record.attempt > 0 ? record.attempt : null,
    comboPath: Array.isArray(record.comboPath) && record.comboPath.every(text) ? record.comboPath.join(" → ") : null,
    tokens: {
      input: formatTokens(tokens, "input"), cached: formatTokens(tokens, "cached"),
      creation: formatTokens(tokens, "creation"), output: formatTokens(tokens, "output"),
      total: formatTokens(tokens, "total"), partial: tokens?.token_counts_partial === true,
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
        <div><span className="text-text-muted">Provider:</span> <span data-i18n-skip>{providerName || detail.provider || "—"}</span></div>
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
        <div><span className="text-text-muted">Output Tokens:</span> <code>{tokens.output}</code></div>
        {tokens.total !== "—" && !tokens.partial && <div><span className="text-text-muted">Total Tokens:</span> <code>{tokens.total}</code></div>}
      </div>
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

async function readJson(url, signal) {
  const response = await fetch(url, { signal, cache: "no-store" });
  if (!response.ok) throw new Error();
  return response.json();
}

function useHistoryContext(refresh) {
  const [providers, setProviders] = useState(new Map());
  const [observability, setObservability] = useState(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    // The distinct-provider endpoint already resolves custom node names.
    readJson("/api/usage/providers", signal).then(data => {
      if (!signal.aborted) setProviders(new Map(data.providers.map(({ id, name }) => [id, name])));
    }).catch(() => { if (!signal.aborted) setProviders(null); });
    readJson("/api/settings", signal).then(data => {
      if (signal.aborted) return;
      const enabled = data.observabilityEnabled ?? (data.enableRequestLogsDefined ? data.enableRequestLogs : data.enableObservability);
      const source = ["OBSERVABILITY_ENABLED", "ENABLE_REQUEST_LOGS"].includes(data.observabilitySource) ? data.observabilitySource : null;
      setObservability({ enabled, source });
    }).catch(() => { if (!signal.aborted) setObservability(null); });
    return () => controller.abort();
  }, [refresh]);
  return { providers, observability };
}

function ModelFilter({ value, provider, onChange }) {
  const [active, setActive] = useState(false);
  const [suggestions, setSuggestions] = useState(null);
  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    const load = async () => {
      try {
        const params = new URLSearchParams({ provider, contains: value });
        const { models } = await readJson(`/api/usage/request-details/models?${params}`, signal);
        if (!signal.aborted && Array.isArray(models)) setSuggestions({ value, models });
      } catch { /* Optional suggestions: the exact-match field still works. */ }
    };
    const timer = setTimeout(load, value ? 250 : 0);
    return () => { controller.abort(); clearTimeout(timer); };
  }, [active, provider, value]);
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor="model-filter">Model</label>
      <input type="search" id="model-filter" list="recorded-models" value={value} placeholder="Exact model ID" autoComplete="off" spellCheck={false}
        onFocus={() => setActive(true)} onBlur={() => setActive(false)}
        onChange={event => onChange(event.target.value)} className={fieldStyle} />
      <datalist id="recorded-models">
        {suggestions?.value === value && suggestions.models.map(id => <option key={id} value={id} />)}
      </datalist>
    </div>
  );
}

export function requestDetailsUrl(query) {
  const { filters, page, pageSize } = query;
  const params = new URLSearchParams({ page, pageSize });
  for (const key of ["provider", "model", "requestId"]) {
    if (filters[key]) params.set(key, filters[key]);
  }
  if (filters.nonZero) params.set("nonZero", "1");
  // datetime-local refers to the operator's clock, not the server's timezone.
  if (filters.startDate) params.set("startDate", new Date(filters.startDate).toISOString());
  if (filters.endDate) params.set("endDate", new Date(filters.endDate).toISOString());
  return `/api/usage/request-details?${params}`;
}

export default function RequestDetailsTab() {
  const linkedId = useSearchParams().get("requestId");
  const [lastLink, setLastLink] = useState(linkedId);
  const [query, setQuery] = useState(() => ({
    filters: { ...EMPTY_FILTERS, requestId: linkedId ?? "" },
    page: 1, pageSize: 20, refresh: 0,
  }));
  const [result, setResult] = useState(null);
  const [selected, setSelected] = useState(null);
  const { providers, observability } = useHistoryContext(query.refresh);
  const { filters, page, pageSize } = query;
  const filtered = Object.values(filters).some(Boolean);
  const invalidId = (filters.requestId !== "" || linkedId === "") && !REQUEST_ID.test(filters.requestId);
  const invalidRange = filters.startDate && filters.endDate && new Date(filters.startDate) > new Date(filters.endDate);
  const invalid = Boolean(invalidId || invalidRange);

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
        const { details, pagination } = await readJson(requestDetailsUrl(query), signal);
        if (signal.aborted) return;
        if (!Array.isArray(details) || !Number.isSafeInteger(pagination?.totalItems) || pagination.totalItems < 0) throw new Error();
        const records = details.map(requestDetailMetadata);
        // A legacy server ignoring the ID filter cannot provide exact totals.
        if (query.filters.requestId && records.some(record => record.requestId !== query.filters.requestId)) throw new Error();
        setResult({ query, details: records, totalItems: pagination.totalItems, beforeTokens: pagination.beforeTokens });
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
  const providerName = id => providers?.get(id) || id || "—";

  return (
    <div className="usage-request-workspace flex min-w-0 flex-col gap-5">
      <section className="workspace-toolbar usage-request-filters min-w-0" aria-label="Filter your activity">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold">Filter your activity</h2>
          <Button variant="ghost" size="sm" onClick={() => changeFilters(EMPTY_FILTERS)} disabled={!filtered && linkedId === null}>Clear Filters</Button>
        </div>
        <div className="grid grid-cols-1 gap-3 text-sm font-medium text-text-main sm:grid-cols-2 xl:grid-cols-3">
          <label className="flex min-w-0 flex-col gap-1.5" htmlFor="provider-filter">Provider
            <select id="provider-filter" value={filters.provider} onChange={event => changeFilters({ provider: event.target.value, model: "" })} className={fieldStyle}>
              <option value="">All Providers</option>
              {filters.provider && !providers?.has(filters.provider) && <option data-i18n-skip value={filters.provider}>{filters.provider}</option>}
              {providers && Array.from(providers, ([id, name]) => <option data-i18n-skip key={id} value={id}>{name}</option>)}
            </select>
          </label>
          <ModelFilter key={filters.provider} value={filters.model} provider={filters.provider} onChange={model => changeFilters({ model }, true)} />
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
          <label className="flex min-h-11 cursor-pointer items-center gap-2 self-end">
            <input type="checkbox" checked={filters.nonZero} onChange={event => changeFilters({ nonZero: event.target.checked })} className="size-4 accent-primary" />
            Only non-zero usage
          </label>
        </div>
        {invalidId && <p role="alert" id="request-id-error" className="mt-2 text-sm text-red-700 dark:text-red-300">Enter a valid request ID.</p>}
        {invalidRange && <p role="alert" id="date-range-error" className="mt-2 text-sm text-red-700 dark:text-red-300">End date must not precede the start date.</p>}
        {!providers && <p role="status" className="mt-2 text-xs text-text-muted">Provider names are unavailable. Refresh to try again.</p>}
      </section>

      <Card padding="none" className="usage-history-panel min-w-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle px-4 py-3 sm:px-5">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-semibold">Request history</h2>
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
        {invalid ? null : loading ? (
          <div role="status" className="flex items-center justify-center gap-2 p-8 text-sm text-text-muted">
            <span aria-hidden="true" className="material-symbols-outlined animate-spin text-[20px] motion-reduce:animate-none">progress_activity</span>Loading...
          </div>
        ) : current.failed ? (
          <p role="alert" className="p-6 text-center text-sm text-red-700 dark:text-red-300">Could not load request history. Refresh to try again.</p>
        ) : current.details.length === 0 ? (
          <div className="space-y-2 p-6 text-center text-sm text-text-muted">
            <p role="status">{filtered ? "No requests match these filters." : "No request details found"}</p>
            {page > 1 && <Button size="sm" variant="outline" onClick={() => setQuery({ ...query, page: 1, delay: false })}>First page</Button>}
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
                          {detail.attempt && <span>Attempt: <code>{detail.attempt}</code></span>}
                        </div>
                        <UsageQuality tokens={detail.tokens} />
                      </td>
                      <td className="max-w-[180px] truncate py-3 font-medium" data-i18n-skip>{providerName(detail.provider)}</td>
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
              </table>
            </div>
            <div className="border-t border-border-subtle">
              <Pagination currentPage={page} pageSize={pageSize} totalItems={current.totalItems}
                onPageChange={next => setQuery({ ...query, page: next, delay: false })}
                onPageSizeChange={next => setQuery({ ...query, page: 1, pageSize: next, delay: false })} />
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
