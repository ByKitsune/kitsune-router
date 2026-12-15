"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import Card from "@/shared/components/Card";
import Button from "@/shared/components/Button";
import Drawer from "@/shared/components/Drawer";
import Pagination from "@/shared/components/Pagination";
import { cn } from "@/shared/utils/cn";
import { AI_PROVIDERS, getProviderByAlias } from "@/shared/constants/providers";
import { formatTokens, formatMilliseconds, hasInvalidTokens } from "./requestDetailUsage";

let providerNameCache = null;
let providerNodesCache = null;

async function fetchProviderNames() {
  if (providerNameCache && providerNodesCache) {
    return { providerNameCache, providerNodesCache };
  }

  const nodesRes = await fetch("/api/provider-nodes");
  const nodesData = await nodesRes.json();
  const nodes = nodesData.nodes || [];
  providerNodesCache = {};

  for (const node of nodes) {
    providerNodesCache[node.id] = node.name;
  }

  providerNameCache = {
    ...AI_PROVIDERS,
    ...providerNodesCache
  };

  return { providerNameCache, providerNodesCache };
}

function getProviderName(providerId, cache) {
  if (!providerId) return providerId;
  if (!cache) return providerId;

  const cached = cache[providerId];

  if (typeof cached === 'string') {
    return cached;
  }

  if (cached?.name) {
    return cached.name;
  }

  const providerConfig = getProviderByAlias(providerId) || AI_PROVIDERS[providerId];
  return providerConfig?.name || providerId;
}

function CollapsibleSection({ title, children, defaultOpen = false, icon = null }) {
  const [isOpen, setIsOpen] = useState(defaultOpen);
  
  return (
    <div className="overflow-hidden rounded-xl border border-border-subtle">
      <button 
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        aria-expanded={isOpen}
        className="flex min-h-12 w-full items-center justify-between gap-3 bg-surface-2/40 px-4 py-3 transition-colors hover:bg-surface-2"
      >
        <div className="flex items-center gap-2">
          {icon && <span className="material-symbols-outlined text-[18px] text-text-muted">{icon}</span>}
          <span className="font-semibold text-sm text-text-main">{title}</span>
        </div>
        <span className={cn(
          "material-symbols-outlined text-[20px] text-text-muted transition-transform duration-200",
          isOpen ? "rotate-90" : ""
        )}>
          chevron_right
        </span>
      </button>
      
      {isOpen && (
        <div className="min-w-0 overflow-x-auto border-t border-border-subtle p-4">
          {children}
        </div>
      )}
    </div>
  );
}

function UsageQuality({ tokens }) {
  const invalid = hasInvalidTokens(tokens);
  if (tokens?.estimated !== true && !invalid) return null;
  return (
    <div className="mt-1.5 flex flex-wrap gap-1.5 font-sans text-[10px] font-medium">
      {tokens?.estimated === true && (
        <span className="rounded-md bg-surface-2 px-1.5 py-1 text-text-muted" title="Token counts were estimated locally, not measured by the provider.">Estimated tokens</span>
      )}
      {invalid && (
        <span className="rounded-md bg-amber-500/10 px-1.5 py-1 text-amber-800 dark:text-amber-300" title="Some recorded usage counters are invalid or inconsistent.">Invalid usage</span>
      )}
    </div>
  );
}

function RequestDetailResponseContent({ response }) {
  let content = response?.content;
  if (response?.redacted === true) content = "Content redacted";
  else if (content == null) content = "[No content]";
  else if (typeof content === "object") {
    try { content = JSON.stringify(content, null, 2) ?? "[No content]"; }
    catch { content = "[Unable to display content]"; }
  } else content = String(content);

  return (
    <pre className="max-h-[300px] max-w-full overflow-auto rounded-lg border border-black/5 bg-black/5 p-3 font-mono text-xs text-text-main dark:border-white/5 dark:bg-white/5 sm:p-4">
      {content}
    </pre>
  );
}

export default function RequestDetailsTab() {
  const [details, setDetails] = useState([]);
  const [pagination, setPagination] = useState({
    page: 1,
    pageSize: 20,
    totalItems: 0,
    totalPages: 0
  });
  const [loading, setLoading] = useState(false);
  const [selectedDetail, setSelectedDetail] = useState(null);
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [providers, setProviders] = useState([]);
  const [providerNameCache, setProviderNameCache] = useState(null);
  const [observabilityEnabled, setObservabilityEnabled] = useState(null);
  const [filters, setFilters] = useState({
    provider: "",
    startDate: "",
    endDate: "",
    nonZero: false
  });

  const fetchProviders = useCallback(async () => {
    try {
      const res = await fetch("/api/usage/providers");
      const data = await res.json();
      setProviders(data.providers || []);

      const cache = await fetchProviderNames();
      setProviderNameCache(cache.providerNameCache);
    } catch (error) {
      console.error("Failed to fetch providers:", error);
    }
  }, []);

  const fetchObservability = useCallback(async () => {
    try {
      const res = await fetch("/api/settings");
      const data = await res.json();
      if (typeof data.observabilityEnabled === "boolean") {
        setObservabilityEnabled(data.observabilityEnabled);
      } else {
        const disabled = data.enableRequestLogsDefined
          ? data.enableRequestLogs !== true
          : data.enableObservability !== true;
        setObservabilityEnabled(!disabled);
      }
    } catch {
      setObservabilityEnabled(false);
    }
  }, []);

  const fetchDetails = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({
        page: pagination.page.toString(),
        pageSize: pagination.pageSize.toString()
      });
      if (filters.provider) params.append("provider", filters.provider);
      if (filters.nonZero) params.append("nonZero", "1");
      if (filters.startDate) params.append("startDate", filters.startDate);
      if (filters.endDate) params.append("endDate", filters.endDate);

      const res = await fetch(`/api/usage/request-details?${params}`);
      const data = await res.json();

      setDetails(data.details || []);
      setPagination(prev => ({ ...prev, ...data.pagination }));
    } catch (error) {
      console.error("Failed to fetch request details:", error);
    } finally {
      setLoading(false);
    }
  }, [pagination.page, pagination.pageSize, filters]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await Promise.all([fetchProviders(), fetchObservability()]);
      if (cancelled) return;
    })();
    return () => { cancelled = true; };
  }, [fetchProviders, fetchObservability]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await fetchDetails();
      if (cancelled) return;
    })();
    return () => { cancelled = true; };
  }, [fetchDetails]);

  const handleViewDetail = (detail) => {
    setSelectedDetail(detail);
    setIsDrawerOpen(true);
  };

  const handlePageChange = (newPage) => {
    setPagination(prev => ({ ...prev, page: newPage }));
  };

  const handlePageSizeChange = (newPageSize) => {
    setPagination(prev => ({ ...prev, pageSize: newPageSize, page: 1 }));
  };

  const handleClearFilters = () => {
    setFilters({ provider: "", startDate: "", endDate: "", nonZero: false });
  };

  return (
    <div className="usage-request-workspace flex min-w-0 flex-col gap-5">
      <section className="workspace-toolbar usage-request-filters min-w-0" aria-label="Filter your activity">
        <div className="mb-4">
          <h2 className="text-sm font-semibold">Filter your activity</h2>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div className="flex min-w-0 flex-col gap-2">
            <label htmlFor="provider-filter" className="text-sm font-medium text-text-main">Provider</label>
            <select
              id="provider-filter"
              value={filters.provider}
              onChange={(e) => setFilters({ ...filters, provider: e.target.value })}
              className={cn(
                "h-11 px-3 rounded-lg border border-border-subtle bg-surface",
                "text-sm text-text-main focus:outline-none focus:ring-2 focus:ring-primary/20",
                "w-full min-w-0 cursor-pointer"
              )}
              style={{ colorScheme: 'auto' }}
            >
              <option value="">All Providers</option>
              {providers.map((provider) => (
                <option key={provider.id} value={provider.id}>
                  {provider.name}
                </option>
              ))}
            </select>
            <label className="flex items-center gap-2 text-sm text-text-main cursor-pointer">
              <input
                type="checkbox"
                checked={filters.nonZero}
                onChange={(e) => setFilters({ ...filters, nonZero: e.target.checked })}
                className="h-4 w-4 accent-primary"
              />
              Only non-zero usage
            </label>
          </div>
          
          <div className="flex min-w-0 flex-col gap-2">
            <label htmlFor="start-date-filter" className="text-sm font-medium text-text-main">Start Date</label>
            <input
              id="start-date-filter"
              type="datetime-local"
              value={filters.startDate}
              onChange={(e) => setFilters({ ...filters, startDate: e.target.value })}
              className={cn(
                "h-11 px-3 rounded-lg border border-border-subtle bg-surface",
                "w-full min-w-0 text-sm text-text-main focus:outline-none focus:ring-2 focus:ring-primary/20"
              )}
            />
          </div>

          <div className="flex min-w-0 flex-col gap-2">
            <label htmlFor="end-date-filter" className="text-sm font-medium text-text-main">End Date</label>
            <input
              id="end-date-filter"
              type="datetime-local"
              value={filters.endDate}
              onChange={(e) => setFilters({ ...filters, endDate: e.target.value })}
              className={cn(
                "h-11 px-3 rounded-lg border border-border-subtle bg-surface",
                "w-full min-w-0 text-sm text-text-main focus:outline-none focus:ring-2 focus:ring-primary/20"
              )}
            />
          </div>
          
          <div className="flex min-w-0 flex-col gap-2 sm:col-span-2 lg:col-span-1">
            <span className="hidden text-sm font-medium text-text-main opacity-0 lg:block" aria-hidden="true">Clear</span>
            <Button 
              variant="ghost" 
              onClick={handleClearFilters}
              disabled={!filters.provider && !filters.startDate && !filters.endDate && !filters.nonZero}
              className="w-full"
            >
              Clear Filters
            </Button>
          </div>
        </div>
      </section>

      <Card padding="none" className="usage-history-panel min-w-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle px-4 py-4 sm:px-5">
          <h2 className="text-sm font-semibold">Request history</h2>
          <span className="rounded-full bg-surface-2 px-3 py-1.5 text-xs text-text-muted">{filters.nonZero ? `Showing ${pagination.totalItems.toLocaleString()} non-zero` : `${pagination.totalItems.toLocaleString()} recorded`}</span>
        </div>
        <div className="overflow-x-auto overscroll-x-contain" role="region" aria-label="Request history table" tabIndex={0}>
          <table className="usage-data-table w-full min-w-[880px] text-xs">
            <thead className="bg-surface-2/60">
              <tr className="border-b border-black/5 dark:border-white/5">
                <th className="text-left px-4 py-3 text-[11px] font-medium text-text-muted">Timestamp</th>
                <th className="text-left px-4 py-3 text-[11px] font-medium text-text-muted">Model</th>
                <th className="text-left px-4 py-3 text-[11px] font-medium text-text-muted">Provider</th>
                <th className="text-right px-4 py-3 text-[11px] font-medium text-text-muted">Input Tokens</th>
                <th className="text-right px-4 py-3 text-[11px] font-medium text-text-muted">Cached</th>
                <th className="text-right px-4 py-3 text-[11px] font-medium text-text-muted">Cache Creation</th>
                <th className="text-right px-4 py-3 text-[11px] font-medium text-text-muted">Output Tokens</th>
                <th className="text-left px-4 py-3 text-[11px] font-medium text-text-muted">Latency</th>
                <th className="text-center px-4 py-3 text-[11px] font-medium text-text-muted">Action</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan="9" className="p-8 text-center text-text-muted">
                    <div className="flex items-center justify-center gap-2">
                      <span className="material-symbols-outlined animate-spin text-[20px]">progress_activity</span>
                      Loading...
                    </div>
                  </td>
                </tr>
              ) : details.length === 0 ? (
                <tr>
                  <td colSpan="9" className="p-8 text-center text-text-muted">
                    {observabilityEnabled === false ? (
                      <div className="flex flex-col items-center gap-2">
                        <span>Observability is disabled — request details are not recorded.</span>
                        <span className="text-xs">Enable it in <Link href="/dashboard/profile" className="underline text-primary">Profile → Observability</Link> or set <code className="px-1 py-0.5 rounded bg-black/5 dark:bg-white/5">OBSERVABILITY_ENABLED=true</code></span>
                      </div>
                    ) : (
                      "No request details found"
                    )}
                  </td>
                </tr>
              ) : (
                details.map((detail, index) => (
                  <tr
                    key={`${detail.id}-${index}`}
                    className="border-b border-black/5 dark:border-white/5 last:border-b-0 hover:bg-black/[0.02] dark:hover:bg-white/[0.02] transition-colors"
                  >
                    <td className="whitespace-nowrap p-4 text-sm text-text-main">
                      {new Date(detail.timestamp).toLocaleString()}
                    </td>
                    <td className="max-w-[260px] p-4 text-sm text-text-main">
                      <div className="truncate font-mono" data-i18n-skip>{detail.model}</div>
                      <UsageQuality tokens={detail.tokens} />
                    </td>
                    <td className="max-w-[180px] truncate p-4 text-sm text-text-main">
                       <span className="font-medium">
                         {getProviderName(detail.provider, providerNameCache)}
                       </span>
                     </td>
                    <td className="p-4 text-sm text-text-main text-right font-mono">
                      {formatTokens(detail.tokens, "input")}
                    </td>
                    <td className="p-4 text-sm text-text-main text-right font-mono">
                      {formatTokens(detail.tokens, "cached")}
                    </td>
                    <td className="p-4 text-sm text-text-main text-right font-mono">
                      {formatTokens(detail.tokens, "creation")}
                    </td>
                    <td className="p-4 text-sm text-text-main text-right font-mono">
                      {formatTokens(detail.tokens, "output")}
                    </td>
                    <td className="p-4 text-sm text-text-muted">
                      <div className="flex flex-col gap-0.5">
                        <div>TTFT: <span className="font-mono">{formatMilliseconds(detail.latency?.ttft)}</span></div>
                        <div>Total: <span className="font-mono">{formatMilliseconds(detail.latency?.total)}</span></div>
                      </div>
                    </td>
                    <td className="p-4 text-center">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleViewDetail(detail)}
                      >
                        Detail
                      </Button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {!loading && details.length > 0 && (
          <div className="border-t border-black/5 dark:border-white/5">
            <Pagination
              currentPage={pagination.page}
              pageSize={pagination.pageSize}
              totalItems={pagination.totalItems}
              onPageChange={handlePageChange}
              onPageSizeChange={handlePageSizeChange}
            />
          </div>
        )}
      </Card>

      <Drawer
        isOpen={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
        title="Request Details"
        width="lg"
      >
        {selectedDetail && (
          <div className="usage-request-detail space-y-6">
            <div className="usage-detail-summary grid min-w-0 grid-cols-1 gap-0 overflow-hidden rounded-xl border border-border-subtle text-sm sm:grid-cols-2">
              <div>
                <span className="text-text-muted">ID:</span>{" "}
                <span className="break-all font-mono text-text-main">{selectedDetail.id}</span>
              </div>
              <div>
                <span className="text-text-muted">Timestamp:</span>{" "}
                <span className="text-text-main">{new Date(selectedDetail.timestamp).toLocaleString()}</span>
              </div>
              <div>
                 <span className="text-text-muted">Provider:</span>{" "}
                 <span className="text-text-main font-medium">{getProviderName(selectedDetail.provider, providerNameCache)}</span>
               </div>
              <div>
                <span className="text-text-muted">Model:</span>{" "}
                <span className="break-all font-mono text-text-main" data-i18n-skip>{selectedDetail.model}</span>
                <UsageQuality tokens={selectedDetail.tokens} />
              </div>
              <div>
                <span className="text-text-muted">Status:</span>{" "}
                <span className={cn(
                  "font-medium",
                  selectedDetail.status === "success" ? "text-green-600"
                    : selectedDetail.status === "streaming" ? "text-text-muted" : "text-red-600"
                )}>
                  {selectedDetail.status}
                </span>
              </div>
              <div>
                <span className="text-text-muted">Latency:</span>{" "}
                <span className="text-text-main font-mono">
                  TTFT {formatMilliseconds(selectedDetail.latency?.ttft)} / Total {formatMilliseconds(selectedDetail.latency?.total)}
                </span>
              </div>
              <div>
                <span className="text-text-muted">Input Tokens:</span>{" "}
                <span className="text-text-main font-mono">
                  {formatTokens(selectedDetail.tokens, "input")}
                </span>
              </div>
              <div>
                <span className="text-text-muted">Cached Tokens:</span>{" "}
                <span className="text-text-main font-mono">{formatTokens(selectedDetail.tokens, "cached")}</span>
              </div>
              <div>
                <span className="text-text-muted">Cache Creation:</span>{" "}
                <span className="text-text-main font-mono">{formatTokens(selectedDetail.tokens, "creation")}</span>
              </div>
              <div>
                <span className="text-text-muted">Output Tokens:</span>{" "}
                <span className="text-text-main font-mono">
                  {formatTokens(selectedDetail.tokens, "output")}
                </span>
              </div>
            </div>

            {selectedDetail.pxpipe && (
              <div className="rounded-lg border border-black/5 dark:border-white/5 p-4">
                <div className="flex items-center gap-2 mb-2">
                  <span className="material-symbols-outlined text-[18px] text-text-muted">image</span>
                  <span className="font-semibold text-sm text-text-main">PXPIPE</span>
                  <span className={cn(
                    "text-xs px-2 py-0.5 rounded",
                    selectedDetail.pxpipe.applied
                      ? "bg-green-500/15 text-green-600"
                      : "bg-amber-500/15 text-amber-600"
                  )}>
                    {selectedDetail.pxpipe.applied ? "Activated" : "Skipped"}
                  </span>
                </div>
                {selectedDetail.pxpipe.applied ? (
                  <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
                    <div>
                      <span className="text-text-muted block text-xs">Original (est.)</span>
                      <span className="font-mono">{(selectedDetail.pxpipe.tokensBeforeEst || 0).toLocaleString()} tokens</span>
                    </div>
                    <div>
                      <span className="text-text-muted block text-xs">Compressed (est.)</span>
                      <span className="font-mono">{(selectedDetail.pxpipe.tokensAfterEst || 0).toLocaleString()} tokens</span>
                    </div>
                    <div>
                      <span className="text-text-muted block text-xs">Saved</span>
                      <span className="font-mono text-green-600">{selectedDetail.pxpipe.savedPct || 0}%</span>
                    </div>
                    <div>
                      <span className="text-text-muted block text-xs">Images</span>
                      <span className="font-mono">{selectedDetail.pxpipe.imageCount || 0} ({selectedDetail.pxpipe.durationMs || 0}ms)</span>
                    </div>
                  </div>
                ) : (
                  <p className="text-sm text-text-muted">
                    Reason: <span className="font-mono">{selectedDetail.pxpipe.reason}</span>
                    {selectedDetail.pxpipe.detail ? ` — ${selectedDetail.pxpipe.detail}` : ""}
                  </p>
                )}
              </div>
            )}

            <div className="space-y-4">
              <CollapsibleSection title="1. Client Request (Input)" defaultOpen={true} icon="input">
                <pre className="max-h-[300px] max-w-full overflow-auto rounded-lg border border-black/5 bg-black/5 p-3 font-mono text-xs text-text-main dark:border-white/5 dark:bg-white/5 sm:p-4">
                  {JSON.stringify(selectedDetail.request, null, 2)}
                </pre>
              </CollapsibleSection>

              {selectedDetail.providerRequest && (
                <CollapsibleSection title="2. Provider Request (Translated)" icon="translate">
                  <pre className="max-h-[300px] max-w-full overflow-auto rounded-lg border border-black/5 bg-black/5 p-3 font-mono text-xs text-text-main dark:border-white/5 dark:bg-white/5 sm:p-4">
                    {JSON.stringify(selectedDetail.providerRequest, null, 2)}
                  </pre>
                </CollapsibleSection>
              )}

              {selectedDetail.providerResponse && (
                <CollapsibleSection title="3. Provider Response (Raw)" icon="data_object">
                  <pre className="max-h-[300px] max-w-full overflow-auto rounded-lg border border-black/5 bg-black/5 p-3 font-mono text-xs text-text-main dark:border-white/5 dark:bg-white/5 sm:p-4">
                    {typeof selectedDetail.providerResponse === 'object'
                      ? JSON.stringify(selectedDetail.providerResponse, null, 2)
                      : selectedDetail.providerResponse
                    }
                  </pre>
                </CollapsibleSection>
              )}
              
              <CollapsibleSection title="4. Client Response (Final)" defaultOpen={true} icon="output">
                {selectedDetail.response?.thinking && (
                  <div className="mb-4">
                    <h4 className="font-semibold text-text-main mb-2 flex items-center gap-2 text-xs uppercase tracking-wide opacity-70">
                      <span className="material-symbols-outlined text-[16px]">psychology</span>
                      Thinking Process
                    </h4>
                    <pre className="max-h-[200px] max-w-full overflow-auto rounded-lg border border-amber-200 bg-amber-50 p-3 font-mono text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100 sm:p-4">
                      {selectedDetail.response.thinking}
                    </pre>
                  </div>
                )}
                
                <h4 className="font-semibold text-text-main mb-2 text-xs uppercase tracking-wide opacity-70">
                  Content
                </h4>
                <RequestDetailResponseContent response={selectedDetail.response} />
              </CollapsibleSection>
            </div>
          </div>
        )}
      </Drawer>
    </div>
  );
}
