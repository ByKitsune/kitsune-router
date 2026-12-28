"use client";

import withRuntimeI18nPage from "@/i18n/withRuntimeI18nPage";

import { memo, useCallback, useEffect, useRef, useState } from "react";
import { translate } from "@/i18n/runtime";
import { setRowsActive } from "@/shared/hooks/useVisibleSelection.js";
import { EMPTY_STATS, getStatusDisplay, providerToggleTargets, useProviderHealth } from "./components/ProviderHealth";
import { UPSTREAM_ACCOUNT_POLICY_DENIED } from "open-sse/config/errorConfig.js";
import { CONNECTIONS_PER_PAGE } from "./useConnectionMove";
import { ProviderPageHeader, ProviderLoadingState } from "./components/ProviderWorkspace";
import PropTypes from "prop-types";
import {
  Card,
  Badge,
  Button,
  Toggle,
  Modal,
  ConfirmModal,
} from "@/shared/components";
import ProviderIcon from "@/shared/components/ProviderIcon";
import { getProviderIconSrc } from "@/shared/utils/providerIcon";
import {
  OAUTH_PROVIDERS,
  APIKEY_PROVIDERS,
  FREE_PROVIDERS,
  FREE_TIER_PROVIDERS,
  OPENAI_COMPATIBLE_PREFIX,
  ANTHROPIC_COMPATIBLE_PREFIX,
} from "@/shared/constants/providers";
import Link from "next/link";
import { useNotificationStore } from "@/store/notificationStore";
import { useHeaderSearchStore } from "@/store/headerSearchStore";
import AddCompatibleModal from "./components/AddCompatibleModal";
import OfficialProvider from "./components/OfficialProvider";
import { STATUS_FILTER_OPTIONS, matchesStatusFilter, orderProviderCards } from "./utils";

const APIKEY_INITIAL_VISIBLE = 20;

const llmEntries = providers => Object.entries(providers).filter(([, info]) =>
  !info.hidden && (!info.serviceKinds || info.serviceKinds.includes("llm")));
const apiKeyEntries = llmEntries(APIKEY_PROVIDERS);
const catalogGroups = [
  { id: "oauth", section: "oauth-providers", label: "OAuth", title: "OAuth Providers", testLabel: "Test all OAuth connections", entries: Object.entries(OAUTH_PROVIDERS) },
  { id: "free", section: "free-providers", label: "Free Tier Providers", testLabel: "Test all Free provider connections", entries: [...Object.entries(FREE_PROVIDERS), ...llmEntries(FREE_TIER_PROVIDERS)] },
  { id: "apikey", section: "api-key-providers", label: "API Key Providers", testLabel: "Test all API Key connections", entries: apiKeyEntries },
];

function resultStatus(row) {
  if (row.skipped) return "skipped";
  if (row.inconclusive) return "inconclusive";
  return row.valid === true ? "passed" : "failed";
}

function ProvidersPage() {
  const [connections, setConnections] = useState([]);
  const [providerNodes, setProviderNodes] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAllApikey, setShowAllApikey] = useState(false);
  const [showAddCompatibleModal, setShowAddCompatibleModal] = useState(false);
  const [showAddAnthropicCompatibleModal, setShowAddAnthropicCompatibleModal] =
    useState(false);
  const [testingMode, setTestingMode] = useState(null);
  const [testResults, setTestResults] = useState(null);
  const [statusFilter, setStatusFilter] = useState("all");
  const [category, setCategory] = useState("all");
  const [pendingProvider, setPendingProvider] = useState(null);
  const [enableRequest, setEnableRequest] = useState(null);
  const disabledHere = useRef(null);
  const [connectionsFailed, setConnectionsFailed] = useState(false);
  const [nodesFailed, setNodesFailed] = useState(false);
  const [updateError, setUpdateError] = useState("");
  const { stats, setNow } = useProviderHealth(connections);
  const session = useRef(null);
  const statusRef = useRef(null);
  const restoreFocus = useRef(null);
  const busy = !!testingMode || !!pendingProvider;
  useEffect(() => {
    if (busy || testResults || !restoreFocus.current) return;
    const trigger = restoreFocus.current;
    restoreFocus.current = null;
    if (document.activeElement === document.body) {
      (trigger.isConnected && !trigger.disabled ? trigger : statusRef.current)?.focus();
    }
  }, [busy, testResults]);
  const searchQuery = useHeaderSearchStore((s) => s.query);
  const registerSearch = useHeaderSearchStore((s) => s.register);
  const unregisterSearch = useHeaderSearchStore((s) => s.unregister);

  useEffect(() => {
    registerSearch("Search providers...");
    return () => unregisterSearch();
  }, [registerSearch, unregisterSearch]);

  const readConnections = useCallback((signal, denials) => {
    return fetch("/api/providers", { cache: "no-store", signal })
      .then(response => response.ok ? response.json() : null)
      .then(data => {
        if (signal.aborted) return;
        if (!Array.isArray(data?.connections)) {
          setConnectionsFailed(true);
          return;
        }
        // A read-only probe may report a confirmed policy denial without writing
        // health. Only project it onto the same observed account, never a new key.
        const rows = denials?.size ? data.connections.map(row => {
          const observed = denials.get(row.id);
          return observed && observed.provider === row.provider && observed.credentialEpoch === row.credentialEpoch
            && observed.updatedAt === row.updatedAt
            ? { ...row, testStatus: "restricted" } : row;
        }) : data.connections;
        disabledHere.current = new Map();
        setNow(Date.now());
        setConnections(rows);
        setConnectionsFailed(false);
      })
      .catch(() => { if (!signal.aborted) setConnectionsFailed(true); });
  }, [setNow]);

  const refresh = useCallback(signal => {
    const nodes = fetch("/api/provider-nodes", { cache: "no-store", signal })
      .then(response => response.ok ? response.json() : null)
      .then(data => {
        if (signal.aborted) return;
        if (Array.isArray(data?.nodes)) setProviderNodes(data.nodes);
        setNodesFailed(!Array.isArray(data?.nodes));
      })
      .catch(() => { if (!signal.aborted) setNodesFailed(true); });
    return Promise.all([readConnections(signal), nodes]).then(() => {
      if (!signal.aborted) setLoading(false);
    });
  }, [readConnections]);

  useEffect(() => {
    const controller = new AbortController();
    session.current = controller;
    refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);

  const updateProvider = useCallback(async (providerId, targets, isActive) => {
    const { signal } = session.current;
    setEnableRequest(null);
    setPendingProvider(providerId);
    setUpdateError("");
    const { updated, failed } = await setRowsActive("providers", targets, isActive, signal);
    if (signal.aborted) return;
    if (updated.size) {
      // Reversing a provider switch must not activate accounts which were
      // already off. Track only acknowledged changes in this library snapshot.
      if (isActive) disabledHere.current.delete(providerId);
      else {
        const disabled = disabledHere.current.get(providerId) || new Set();
        for (const id of updated) disabled.add(id);
        disabledHere.current.set(providerId, disabled);
      }
      setConnections(prev => prev.map(row => updated.has(row.id) ? { ...row, isActive } : row));
    }
    if (failed.size) setUpdateError(translate("Connections updated: {updated}. Failed: {failed}.", { updated: updated.size, failed: failed.size }));
    setPendingProvider(null);
  }, []);
  const handleToggleProvider = useCallback((providerId, isActive, name) => {
    const candidates = providerToggleTargets(connections, providerId, isActive);
    if (!candidates.length) return;
    const restore = isActive && disabledHere.current.get(providerId);
    const prior = restore && candidates.filter(row => restore.has(row.id));
    const targets = prior?.length ? prior : candidates;
    restoreFocus.current = document.activeElement;
    if (isActive && (targets.length > 1 || (restore && !prior.length))) {
      setEnableRequest({ providerId, name, targets });
      return;
    }
    void updateProvider(providerId, targets, isActive);
  }, [connections, updateProvider]);

  const handleBatchTest = async mode => {
    if (busy || connectionsFailed) return;
    const { signal } = session.current;
    restoreFocus.current = document.activeElement;
    setTestingMode(mode);
    setUpdateError("");
    try {
      const res = await fetch("/api/providers/test-batch", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: mode === "custom" ? "compatible" : mode }), signal,
      });
      const data = res.ok ? await res.json() : null;
      if (signal.aborted) return;
      if (!Array.isArray(data?.results)) throw new Error();
      const summary = { passed: 0, failed: 0, skipped: 0, inconclusive: 0 };
      const denied = new Set();
      for (const result of data.results) {
        summary[resultStatus(result)]++;
        if (result.code === UPSTREAM_ACCOUNT_POLICY_DENIED) denied.add(result.connectionId);
      }
      const denials = new Map();
      if (denied.size) for (const row of connections) {
        if (denied.has(row.id)) denials.set(row.id, row);
      }
      setTestResults({ results: data.results, mode, summary });
      await readConnections(signal, denials);
    } catch {
      if (!signal.aborted) {
        setTestResults({ error: "Test request failed" });
        useNotificationStore.getState().error("Provider test failed");
      }
    } finally {
      if (!signal.aborted) setTestingMode(null);
    }
  };

  if (loading) return <ProviderLoadingState />;

  const search = searchQuery.trim().toLowerCase();
  const cardStats = key => stats.get(key) || EMPTY_STATS;
  const match = ([key, info]) => {
    if (info.hidden || (search && ![info.name, key, info.alias].some(text => text?.toLowerCase().includes(search)))) return false;
    if (connectionsFailed) return true;
    const health = cardStats(key);
    if (statusFilter === "healthy") return health.connected > 0;
    if (statusFilter === "error") return health.error > 0 || health.reauth > 0 || health.restricted > 0;
    if (statusFilter === "unknown") return health.unknown > 0;
    if (statusFilter === "paused") return health.paused > 0;
    if (statusFilter === "restricted") return health.restricted > 0 || health.reauth > 0;
    if (statusFilter === "active" && !info.noAuth && !health.enabled) return false;
    return matchesStatusFilter(statusFilter, health, info.noAuth);
  };
  const custom = [];
  for (const node of providerNodes) {
    if (node.type === "openai-compatible") {
      custom.push([node.id, { id: node.id, name: node.name || "OpenAI Compatible", color: "#10A37F", textIcon: "OC", apiType: node.apiType }]);
    } else if (node.type === "anthropic-compatible") {
      custom.push([node.id, { id: node.id, name: node.name || "Anthropic Compatible", color: "#D97757", textIcon: "AC" }]);
    }
  }
  const groups = [
    { id: "custom", section: "custom-providers", label: "Custom endpoints", testLabel: "Test all custom connections (catalog only)", entries: custom },
    ...catalogGroups,
  ].map(group => ({ ...group, entries: group.entries.filter(match) }));
  const total = groups.reduce((count, group) => count + group.entries.length, 0);
  const categories = [
    { id: "all", label: "All", count: total },
    ...groups.map(({ id, label, entries }) => ({ id, label, count: entries.length })),
  ];
  const hasAnyResult = categories.find(item => item.id === category)?.count > 0;
  const filtering = !!search || statusFilter !== "all";

  return (
    <div className="provider-workspace provider-library-workspace">
      <ProviderPageHeader
        eyebrow="Provider library"
        icon="deployed_code"
        title="Providers"
        description="Connect the providers you choose. Keep accounts, compatible endpoints, and connection controls together in one place."
        metrics={[
          { label: "Saved connections", value: connectionsFailed ? "—" : connections.length },
          { label: "Custom endpoints", value: nodesFailed ? "—" : providerNodes.length },
          { label: "API key providers", value: apiKeyEntries.length },
        ]}
        actions={<>
          <Button size="sm" icon="add" onClick={() => setShowAddCompatibleModal(true)}>Add OpenAI Compatible</Button>
          <Button size="sm" variant="secondary" icon="add" onClick={() => setShowAddAnthropicCompatibleModal(true)}>Add Anthropic Compatible</Button>
        </>}
      />
      <OfficialProvider />
      {(connectionsFailed || nodesFailed) && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-red-600 dark:text-red-400">
          {connectionsFailed && <span>Could not load saved connections.</span>}
          {nodesFailed && <span>Could not load custom endpoints.</span>}
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => { setLoading(true); refresh(session.current.signal); }}>Retry</Button>
        </div>
      )}
      {updateError && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{updateError}</p>}
      <div className="provider-toolbar">
        <div className="provider-categories" role="group" aria-label="Provider library">
          {categories.map(item => <button key={item.id} type="button" aria-pressed={category === item.id} onClick={() => setCategory(item.id)}>
            {item.label}<span>{item.count}</span>
          </button>)}
        </div>
        <select ref={statusRef} value={connectionsFailed ? "all" : statusFilter} disabled={connectionsFailed} onChange={event => setStatusFilter(event.target.value)} aria-label="Filter providers by connection status">
          {STATUS_FILTER_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          <option value="healthy">Healthy</option>
          <option value="error">Error</option>
          <option value="unknown">Unverified</option>
          <option value="paused">Paused</option>
          <option value="restricted">Restricted or needs sign-in</option>
        </select>
      </div>

      {!hasAnyResult && !(category === "custom" && nodesFailed) && (
        <div className="provider-empty-state">
          <span aria-hidden="true" className="material-symbols-outlined text-[32px] text-text-muted mb-2">search_off</span>
          <p className="text-text-muted text-sm">
            {category === "custom" && !custom.length ? "No custom providers — use buttons above to add OpenAI/Anthropic compatible endpoints" : "No providers match your search or filters"}
          </p>
        </div>
      )}

      {groups.map(group => {
        if ((!group.entries.length) || (category !== "all" && category !== group.id)) return null;
        const ordered = orderProviderCards(group.entries, cardStats);
        const collapsed = group.id === "apikey" && !filtering && !showAllApikey && ordered.length > APIKEY_INITIAL_VISIBLE;
        const visible = collapsed ? ordered.slice(0, APIKEY_INITIAL_VISIBLE) : ordered;
        const canTest = group.testLabel && !connectionsFailed &&
          ordered.some(([key, info]) => !info.noAuth && cardStats(key).enabled > 0);
        return (
          <section key={group.id} id={group.section} className="provider-catalog-section">
            <div className="provider-section-header">
              <h2>{group.title || group.label}</h2>
              {group.testLabel ? (
                <Button size="sm" variant="secondary" icon="play_arrow" loading={testingMode === group.id}
                  disabled={busy || !canTest || filtering} onClick={() => handleBatchTest(group.id)}
                  title={filtering ? "Clear filters to test the whole group." : group.testLabel} aria-label={group.testLabel}>
                  {testingMode === group.id ? "Testing..." : "Test All"}
                </Button>
              ) : <span className="text-xs tabular-nums text-text-muted">{visible.length}</span>}
            </div>
            <div className="provider-card-grid">
              {visible.map(([key, info]) => (
                <ProviderLibraryCard key={key} providerId={key} provider={info} stats={cardStats(key)}
                  category={group.id} onToggle={stats.has(key) ? handleToggleProvider : undefined}
                  disabled={busy && stats.has(key)} unavailable={connectionsFailed} />
              ))}
            </div>
            {collapsed && (
              <button onClick={() => setShowAllApikey(true)}
                className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-primary/40 px-3 py-2.5 text-sm font-medium text-primary transition-colors hover:border-primary hover:bg-primary/5">
                <span aria-hidden="true" className="material-symbols-outlined text-[16px]">expand_more</span>
                Show all {ordered.length} providers
              </button>
            )}
          </section>
        );
      })}

      <ConfirmModal isOpen={!!enableRequest} title="Enable provider" variant="primary" confirmText="Enable"
        message={enableRequest && translate("Enable {count} connections for {provider}?", { count: enableRequest.targets.length, provider: enableRequest.name })}
        onClose={() => setEnableRequest(null)}
        onConfirm={() => updateProvider(enableRequest.providerId, enableRequest.targets, true)} />
      <AddCompatibleModal
        variant="openai"
        isOpen={showAddCompatibleModal}
        onClose={() => setShowAddCompatibleModal(false)}
        onCreated={(node) => {
          setProviderNodes((prev) => [...prev, node]);
          setShowAddCompatibleModal(false);
        }}
      />
      <AddCompatibleModal
        variant="anthropic"
        isOpen={showAddAnthropicCompatibleModal}
        onClose={() => setShowAddAnthropicCompatibleModal(false)}
        onCreated={(node) => {
          setProviderNodes((prev) => [...prev, node]);
          setShowAddAnthropicCompatibleModal(false);
        }}
      />

      <Modal isOpen={!!testResults} onClose={() => setTestResults(null)} title="Test Results" size="xl">
        {testResults && <ProviderTestResultsView results={testResults} />}
      </Modal>
    </div>
  );
}

const ProviderLibraryCard = memo(function ProviderLibraryCard({ providerId, provider, stats, category, onToggle, disabled, unavailable }) {
  const isCompatible = providerId.startsWith(OPENAI_COMPATIBLE_PREFIX);
  const isAnthropicCompatible = providerId.startsWith(ANTHROPIC_COMPATIBLE_PREFIX);
  const iconSrc = isCompatible && provider.apiType
    ? provider.apiType === "responses" ? "/providers/oai-r.png" : "/providers/oai-cc.png"
    : isAnthropicCompatible ? "/providers/anthropic-m.png" : getProviderIconSrc(provider.id);
  const protocol = isCompatible ? provider.apiType === "responses" ? "Responses" : "Chat" : isAnthropicCompatible ? "Messages" : null;
  const { errorTime, allDisabled } = stats;
  const kind = protocol || (provider.noAuth || Object.hasOwn(FREE_PROVIDERS, providerId) ? "Free"
    : category === "oauth" || provider.hasOAuth || provider.authType === "oauth" ? "OAuth" : "API Key");
  return (
    <Card padding="none" className={`provider-library-card ${allDisabled ? "opacity-70" : ""}`}>
      <div className="provider-card-row">
        <Link href={`/dashboard/providers/${encodeURIComponent(providerId)}`} prefetch={false} className="provider-card-link group">
          <div className="provider-card-logo" style={{ backgroundColor: provider.color?.length > 7 ? provider.color : `${provider.color || "#888888"}15` }}>
            <ProviderIcon src={iconSrc} alt={provider.name} size={32} className="max-h-8 max-w-8 rounded-lg object-contain" fallbackText={provider.textIcon || provider.id.slice(0, 2).toUpperCase()} fallbackColor={provider.color} />
          </div>
          <div className="min-w-0 flex-1">
            <h3 data-i18n-skip className="provider-card-name">{provider.name}</h3>
            <div className="provider-card-status">
              {provider.official && <Badge variant="primary" size="sm" icon="verified">Official</Badge>}
              {provider.noAuth ? <Badge variant="success" size="sm" dot>Ready</Badge>
                : unavailable ? <Badge variant="default" size="sm">Unknown</Badge> : getStatusDisplay(stats)}
              {errorTime && !unavailable && <span className="text-text-muted">{errorTime}</span>}
            </div>
            <div className="provider-card-kind">
              {kind}
              <span aria-hidden="true" className="material-symbols-outlined text-[13px] opacity-50 transition-colors group-hover:text-primary">arrow_forward</span>
            </div>
          </div>
        </Link>
        {!provider.noAuth && !unavailable && stats.total > 0 && <div className="provider-card-toggle">
          <Toggle size="sm" checked={!allDisabled} disabled={disabled || (allDisabled && !stats.canEnable)}
            onChange={active => onToggle(providerId, active, provider.name)} aria-label={`${allDisabled ? "Enable provider" : "Disable provider"}: ${provider.name}`} />
        </div>}
      </div>
    </Card>
  );
});

ProviderLibraryCard.propTypes = {
  providerId: PropTypes.string.isRequired,
  provider: PropTypes.object.isRequired,
  stats: PropTypes.object.isRequired,
  category: PropTypes.string.isRequired,
  onToggle: PropTypes.func,
  disabled: PropTypes.bool,
  unavailable: PropTypes.bool,
};

function ProviderTestResultsView({ results }) {
  const [page, setPage] = useState(0);
  if (results.error && !results.results) {
    return (
      <div className="text-center py-6">
        <span className="material-symbols-outlined text-red-500 text-[32px] mb-2 block">
          error
        </span>
        <p className="text-sm text-red-400">{results.error}</p>
      </div>
    );
  }

  const { summary, mode } = results;
  const items = results.results || [];
  const start = page * CONNECTIONS_PER_PAGE;
  const end = Math.min(start + CONNECTIONS_PER_PAGE, items.length);
  const modeLabel =
    {
      oauth: "OAuth",
      free: "Free",
      apikey: "API Key",
      provider: "Provider",
      custom: "Custom endpoints",
      all: "All",
    }[mode] || mode;

  return (
    <div className="flex min-w-0 flex-col gap-3">
      {items.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-text-muted">{modeLabel} Test</span>
          {summary.passed > 0 && <Badge variant="success">{translate("{count} passed", { count: summary.passed })}</Badge>}
          {summary.failed > 0 && <Badge variant="error">{translate("{count} failed", { count: summary.failed })}</Badge>}
          {summary.inconclusive > 0 && <Badge variant="warning">{translate("{count} inconclusive", { count: summary.inconclusive })}</Badge>}
          {summary.skipped > 0 && <Badge>{translate("{count} skipped", { count: summary.skipped })}</Badge>}
          {items.length > CONNECTIONS_PER_PAGE && (
            <div className="ml-auto flex items-center">
              <span className="pr-2 tabular-nums" aria-live="polite">{start + 1}–{end} / {items.length}</span>
              <Button variant="ghost" size="sm" icon="chevron_left" aria-label="Previous page" disabled={!page} onClick={() => setPage(page - 1)} />
              <Button variant="ghost" size="sm" icon="chevron_right" aria-label="Next page" disabled={end === items.length} onClick={() => setPage(page + 1)} />
            </div>
          )}
        </div>
      )}
      {mode === "custom" && items.length > 0 && (
        <p className="text-xs text-text-muted">Catalog access only. No model requests were sent.</p>
      )}
      {items.slice(start, end).map(r => {
        const status = resultStatus(r);
        const variant = { passed: "success", failed: "error", skipped: "default", inconclusive: "warning" }[status];
        return (
          <div key={r.connectionId} className="flex min-w-0 flex-wrap items-center gap-2 rounded-lg bg-surface-2 px-3 py-2 text-xs sm:flex-nowrap">
            <div data-i18n-skip className="min-w-0 flex-[1_1_160px]">
              <span className="block truncate font-medium">{r.connectionName}</span>
              <span className="block truncate text-text-muted">{r.provider}</span>
            </div>
            {status !== "skipped" && Number.isFinite(r.latencyMs) && <span className="text-text-muted tabular-nums">{r.latencyMs} ms</span>}
            <Badge variant={variant} size="sm">
              {r.code === UPSTREAM_ACCOUNT_POLICY_DENIED ? "restricted" : status === "failed" ? r.diagnosis?.type || "failed" : status}
            </Badge>
          </div>
        );
      })}
      {items.length === 0 && (
        <div className="text-center py-4 text-text-muted text-sm">
          No active connections found for this group.
        </div>
      )}
    </div>
  );
}

ProviderTestResultsView.propTypes = {
  results: PropTypes.shape({
    mode: PropTypes.string,
    results: PropTypes.array,
    summary: PropTypes.shape({
      passed: PropTypes.number,
      failed: PropTypes.number,
      inconclusive: PropTypes.number,
      skipped: PropTypes.number,
    }),
    error: PropTypes.string,
  }).isRequired,
};

export default withRuntimeI18nPage(ProvidersPage);
