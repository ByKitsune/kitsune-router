"use client";

import { useState, useEffect, useLayoutEffect, useMemo, useCallback, useRef } from "react";
import PropTypes from "prop-types";
import { translate } from "@/i18n/runtime";
import { Card, Button, Input, Select, EditConnectionModal, ConfirmModal } from "@/shared/components";
import { AI_PROVIDERS } from "@/shared/constants/providers";
import { PROVIDER_ACCOUNT_STRATEGIES, updateAccountStrategy } from "@/shared/components/accountStrategies.js";
import { useVisibleSelection, setRowsActive } from "@/shared/hooks/useVisibleSelection.js";
import { getConnectionHoldStatus } from "@/shared/utils/connectionStatus";
import { CONNECTIONS_PER_PAGE, useConnectionMove } from "../useConnectionMove";
import ConnectionRow from "../[id]/ConnectionRow";
import AddApiKeyModal from "../[id]/AddApiKeyModal";

const statusOptions = [
  { value: "all", label: "All" },
  { value: "enabled", label: "Enabled" },
  { value: "disabled", label: "Disabled" },
];

export default function ConnectionsCard({ providerId, isOAuth }) {
  const [connections, setConnections] = useState([]);
  const [proxyPools, setProxyPools] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAddModal, setShowAddModal] = useState(false);
  const [addError, setAddError] = useState("");
  const [editor, setEditor] = useState(null);
  const [providerStrategy, setProviderStrategy] = useState(null);
  const [providerStickyLimit, setProviderStickyLimit] = useState("1");
  const [confirmId, setConfirmId] = useState(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [settingsFailed, setSettingsFailed] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const [savingStrategy, setSavingStrategy] = useState(false);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const headingRef = useRef(null);
  const rangeRef = useRef(null);
  const restoreFocus = useRef(null);
  const readRef = useRef(null);
  const session = useRef(null);
  const provider = AI_PROVIDERS[providerId];

  const fetchConnections = useCallback(() => {
    if (!session.current || session.current.signal.aborted) return;
    readRef.current?.abort();
    const controller = new AbortController();
    readRef.current = controller;
    return fetch("/api/providers", { cache: "no-store", signal: controller.signal })
      .then(res => res.ok ? res.json() : null)
      .then(data => {
        if (controller.signal.aborted) return;
        if (!Array.isArray(data?.connections)) {
          setLoadFailed(true);
          return;
        }
        setConnections(data.connections.filter(c => c.provider === providerId));
        setLoadFailed(false);
      })
      .catch(() => { if (!controller.signal.aborted) setLoadFailed(true); });
  }, [providerId]);

  const fetchSettings = useCallback(signal => {
    const options = { cache: "no-store", signal };
    return Promise.all(["/api/proxy-pools?isActive=true", "/api/settings"].map(async url => {
      const response = await fetch(url, options);
      return response.ok ? response.json() : null;
    })).then(([pools, settings]) => {
      if (signal.aborted) return;
      if (!Array.isArray(pools?.proxyPools) || !settings) {
        setSettingsFailed(true);
        return;
      }
      setProxyPools(pools.proxyPools);
      const override = settings.providerStrategies?.[providerId];
      setProviderStrategy(override?.fallbackStrategy || null);
      setProviderStickyLimit(String(override?.stickyRoundRobinLimit ?? 1));
      setSettingsFailed(false);
    }).catch(() => { if (!signal.aborted) setSettingsFailed(true); });
  }, [providerId]);

  useEffect(() => {
    const controller = new AbortController();
    session.current = controller;
    Promise.all([fetchConnections(), fetchSettings(controller.signal)]).then(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => {
      controller.abort();
      readRef.current?.abort();
    };
  }, [fetchConnections, fetchSettings]);

  const saveStrategy = async (strategy, stickyLimit) => {
    const { signal } = session.current;
    setSavingStrategy(true);
    setSaveError("");
    try {
      const res = await fetch("/api/settings", { cache: "no-store", signal });
      if (!res.ok) throw new Error();
      const data = await res.json();
      const updated = updateAccountStrategy(data.providerStrategies, providerId, strategy, stickyLimit);
      const saved = await fetch("/api/settings", {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ providerStrategies: updated }), signal,
      });
      if (!saved.ok) throw new Error();
      setProviderStrategy(strategy);
      setProviderStickyLimit(String(updated[providerId]?.stickyRoundRobinLimit ?? 1));
    } catch {
      if (signal.aborted) return;
      setSaveError("Failed to save");
      await fetchSettings(signal);
    } finally {
      if (!signal.aborted) setSavingStrategy(false);
    }
  };

  const { handleSwapPriority, listRef, moving, moveFailed } = useConnectionMove(
    providerId, connections, setConnections, fetchConnections
  );
  const busy = moving || saving;
  const search = query.trim().toLowerCase();
  const filtered = !!search || status !== "all";
  const matches = useMemo(() => {
    if (!filtered) return connections;
    return connections.filter(row => {
      if (status !== "all" && (row.isActive !== false) !== (status === "enabled")) return false;
      return !search || [row.name, row.displayName, row.email].some(name => name?.toLowerCase().includes(search));
    });
  }, [connections, filtered, search, status]);
  const selection = useVisibleSelection(matches, CONNECTIONS_PER_PAGE);
  const { rows, selected, selectAllRef, pageIndex, pageStart, lastPage } = selection;
  const toEnable = selected.filter(c => c.isActive === false && !getConnectionHoldStatus(c));
  const toDisable = selected.filter(c => c.isActive !== false);

  const beginChange = useCallback(() => {
    restoreFocus.current = document.activeElement;
    setSaveError("");
    setSaving(true);
  }, []);
  useLayoutEffect(() => {
    if (saving || !restoreFocus.current) return;
    const trigger = restoreFocus.current;
    restoreFocus.current = null;
    if (document.activeElement === document.body) {
      (trigger.isConnected && !trigger.disabled ? trigger : headingRef.current)?.focus();
    }
  }, [saving]);

  const handleDelete = useCallback(id => setConfirmId(id), []);
  const deleteConnection = async () => {
    const id = confirmId;
    setConfirmId(null);
    if (!rows.some(row => row.id === id)) return;
    const { signal } = session.current;
    beginChange();
    try {
      const res = await fetch(`/api/providers/${encodeURIComponent(id)}`, { method: "DELETE", signal });
      if (!res.ok) throw new Error();
      // The database renumbers surviving priorities, including formerly tied rows.
      await fetchConnections();
    } catch {
      if (!signal.aborted) setSaveError("Failed to save");
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  };

  const setActive = useCallback(async (targets, isActive, retainSelection) => {
    if (!targets.length) return;
    const { signal } = session.current;
    beginChange();
    const { updated, failed } = await setRowsActive("providers", targets, isActive, signal);
    if (signal.aborted) return;
    if (updated.size) setConnections(prev => prev.map(c => updated.has(c.id) ? { ...c, isActive } : c));
    if (failed.size) setSaveError(translate("Connections updated: {updated}. Failed: {failed}.", { updated: updated.size, failed: failed.size }));
    retainSelection?.(failed);
    setSaving(false);
  }, [beginChange]);
  const handleToggleActive = useCallback((id, isActive) => setActive([{ id }], isActive), [setActive]);
  const handleUpdateProxy = useCallback(async (id, proxyPoolId) => {
    const { signal } = session.current;
    beginChange();
    try {
      const response = await fetch(`/api/providers/${encodeURIComponent(id)}`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ proxyPoolId }), signal,
      });
      const data = response.ok ? await response.json() : null;
      if (signal.aborted) return;
      if (data?.connection?.id !== id || (data.connection.providerSpecificData?.proxyPoolId ?? null) !== proxyPoolId) {
        setSaveError("Failed to save");
        return;
      }
      setConnections(prev => prev.map(c => c.id === id ? data.connection : c));
    } catch {
      if (!signal.aborted) setSaveError("Failed to save");
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }, [beginChange]);
  const handleMoveUp = useCallback((index) => handleSwapPriority(index, index - 1), [handleSwapPriority]);
  const handleMoveDown = useCallback((index) => handleSwapPriority(index, index + 1), [handleSwapPriority]);
  const handleEditConnection = useCallback(connection => setEditor({ connection, open: true }), []);
  const closeEditor = () => setEditor(current => current === editor && current?.open ? { ...current, open: false } : current);

  const openAdd = () => {
    setAddError("");
    setShowAddModal(true);
  };
  const handleSaveApiKey = async formData => {
    const { signal } = session.current;
    setSaving(true);
    setAddError("");
    try {
      const res = await fetch("/api/providers", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ provider: providerId, ...formData }), signal,
      });
      if (res.ok) {
        await fetchConnections();
        return true;
      }
    } catch {
      if (signal.aborted) return false;
    } finally {
      if (!signal.aborted) setSaving(false);
    }
    setAddError("Failed to save connection");
    return false;
  };
  const handleUpdateConnection = async formData => {
    const { signal } = session.current;
    setSaving(true);
    try {
      const res = await fetch(`/api/providers/${encodeURIComponent(editor.connection.id)}`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(formData), signal,
      });
      if (!res.ok || signal.aborted) return false;
      await fetchConnections();
      closeEditor();
      return true;
    } catch {
      return false;
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  };

  if (loading) return <Card><div role="status" aria-label="Loading..." className="h-20 animate-pulse bg-surface-2 rounded-lg" /></Card>;
  const goToPage = page => {
    selection.goToPage(page);
    if (page === 0 || page === lastPage) rangeRef.current?.focus();
  };
  const resetFilters = () => {
    setQuery("");
    setStatus("all");
    selection.goToPage(0);
    headingRef.current?.focus();
  };

  return (
    <>
      <Card className="provider-detail-section">
        <div className="provider-detail-toolbar mb-4">
          <h2 ref={headingRef} tabIndex={-1} className="text-lg font-semibold">Connections</h2>
          <div className="flex flex-wrap items-center gap-2">
            <Select aria-label="Account selection" options={PROVIDER_ACCOUNT_STRATEGIES} disabled={settingsFailed || savingStrategy}
              value={providerStrategy || "inherit"} selectClassName="min-h-9 sm:text-xs"
              onChange={event => saveStrategy(event.target.value === "inherit" ? null : event.target.value, providerStickyLimit)} />
            {providerStrategy === "round-robin" && (
              <label className="flex items-center gap-1.5 text-xs text-text-muted">Sticky:
                <input type="number" min={1} value={providerStickyLimit} disabled={settingsFailed || savingStrategy}
                  onChange={event => setProviderStickyLimit(event.target.value)}
                  onBlur={event => saveStrategy("round-robin", event.target.value || "1")}
                  onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }}
                  className="w-16 rounded-md border border-border bg-surface px-2 py-1 text-xs focus:border-primary" />
              </label>
            )}
          </div>
        </div>
        {settingsFailed && <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 text-sm text-red-600 dark:text-red-400">
          Could not load proxy pools or account settings.
          <Button size="sm" variant="secondary" onClick={() => fetchSettings(session.current.signal)}>Retry</Button>
        </div>}
        {(moveFailed || saveError) && <p role="alert" className="pb-2 text-sm text-red-600 dark:text-red-400">{saveError || "Failed to save"}</p>}
        {loadFailed ? (
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-red-500">
            Could not load
            <Button size="sm" variant="secondary" onClick={() => fetchConnections()}>Retry</Button>
          </div>
        ) : connections.length === 0 ? (
          <div className="provider-empty-state">
            <span aria-hidden="true" className="material-symbols-outlined text-[28px] text-text-muted/60">link</span>
            <p className="text-sm text-text-muted">No connections yet</p>
            <Button size="sm" icon="add" disabled={busy || settingsFailed} onClick={openAdd}>Add Connection</Button>
          </div>
        ) : (
          <>
            {(connections.length > 1 || filtered) && (
              <div className="mb-2 flex min-w-0 flex-wrap items-center gap-2">
                <Input type="search" icon="search" aria-label="Search connections" placeholder="Search connections" className="flex-[1_1_12rem]"
                  inputClassName="sm:min-h-9 sm:py-1.5" value={query} disabled={busy}
                  onChange={event => { setQuery(event.target.value); selection.goToPage(0); }} />
                <Select aria-label="Filter connections by status" options={statusOptions} selectClassName="sm:min-h-9 sm:py-1.5"
                  value={status} disabled={busy} onChange={event => { setStatus(event.target.value); selection.goToPage(0); }} />
                {filtered && <Button size="sm" variant="ghost" disabled={busy} onClick={resetFilters}>Clear filters</Button>}
              </div>
            )}
            {filtered && <p className="mb-2 text-xs text-text-muted">{rows.length ? "Clear filters to change priority." : "No connections match your filters."}</p>}
            {rows.length > 0 && <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border-subtle pb-2">
              <label className="flex min-h-9 cursor-pointer items-center gap-2 pl-1 text-xs text-text-muted sm:pl-2">
                <input ref={selectAllRef} type="checkbox" checked={selection.allSelected} disabled={busy}
                  onChange={selection.selectAll} className="size-4 accent-primary" />
                {lastPage > 0 ? "Select page" : "Select all"}
              </label>
              <div className="flex flex-wrap items-center gap-x-2">
                <span ref={rangeRef} tabIndex={-1} className="text-xs tabular-nums text-text-muted" aria-live="polite" aria-atomic="true">
                  {pageStart + 1}–{pageStart + rows.length} / {matches.length}
                </span>
                {lastPage > 0 && <div className="flex items-center">
                  {lastPage > 1 && <Button variant="ghost" size="sm" icon="first_page" className="w-11" aria-label="First Page" disabled={busy || !pageIndex} onClick={() => goToPage(0)} />}
                  <Button variant="ghost" size="sm" icon="chevron_left" className="w-11" aria-label="Previous page" disabled={busy || !pageIndex} onClick={() => goToPage(pageIndex - 1)} />
                  <Button variant="ghost" size="sm" icon="chevron_right" className="w-11" aria-label="Next page" disabled={busy || pageIndex === lastPage} onClick={() => goToPage(pageIndex + 1)} />
                  {lastPage > 1 && <Button variant="ghost" size="sm" icon="last_page" className="w-11" aria-label="Last Page" disabled={busy || pageIndex === lastPage} onClick={() => goToPage(lastPage)} />}
                </div>}
              </div>
            </div>}
            {selected.length > 0 && <div className="flex min-w-0 flex-wrap items-center gap-2 border-b border-border-subtle py-2">
              <span role="status" className="mr-auto text-xs tabular-nums text-text-muted">{translate("{count} selected", { count: selected.length })}</span>
              <Button size="sm" variant="secondary" disabled={busy || !toEnable.length} onClick={() => setActive(toEnable, true, selection.retainSelection)}>Enable Selected</Button>
              <Button size="sm" variant="secondary" disabled={busy || !toDisable.length} onClick={() => setActive(toDisable, false, selection.retainSelection)}>Disable Selected</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={selection.clearSelection}>Clear</Button>
            </div>}
            <fieldset key={pageIndex} ref={listRef} disabled={busy} aria-busy={busy} aria-label="Connections" tabIndex={-1}
              className="flex min-w-0 flex-col divide-y divide-border-subtle max-h-[min(500px,65dvh)] overflow-y-auto pr-1">
              {rows.map((conn, offset) => (
                <div key={conn.id} className="flex min-w-0 items-center gap-1 pl-1 sm:pl-2">
                  <input type="checkbox" aria-label={translate("Select {name}", { name: conn.name || conn.email || conn.displayName || `#${conn.priority}` })}
                    {...selection.checkboxProps(conn.id)} className="size-4 shrink-0 accent-primary" />
                  <div className="min-w-0 flex-1">
                    <ConnectionRow connection={conn} proxyPools={proxyPools} isOAuth={isOAuth}
                      isFirst={filtered || pageStart + offset === 0} isLast={filtered || pageStart + offset === connections.length - 1}
                      index={pageStart + offset} onMoveUp={handleMoveUp} onMoveDown={handleMoveDown}
                      onToggleActive={handleToggleActive} onUpdateProxy={settingsFailed ? null : handleUpdateProxy}
                      onEdit={handleEditConnection} onDelete={handleDelete} />
                  </div>
                </div>
              ))}
            </fieldset>
            <div className="mt-4 flex justify-stretch sm:justify-start">
              <Button size="sm" icon="add" disabled={busy || settingsFailed} onClick={openAdd}>Add</Button>
            </div>
          </>
        )}
      </Card>
      <AddApiKeyModal isOpen={showAddModal} provider={providerId} providerName={provider?.name} authType={provider?.authType}
        authHint={provider?.authHint} website={provider?.website} proxyPools={proxyPools}
        error={addError} existingNames={showAddModal ? connections.map(c => c.name).filter(Boolean) : undefined}
        onSave={handleSaveApiKey} onBulkDone={fetchConnections} onClose={() => { setAddError(""); setShowAddModal(false); }} />
      <EditConnectionModal isOpen={!!editor?.open} connection={editor?.connection} proxyPools={proxyPools}
        onSave={handleUpdateConnection} onClose={closeEditor} />
      <ConfirmModal isOpen={!!confirmId} onClose={() => setConfirmId(null)} onConfirm={deleteConnection}
        title="Delete Connection" message="Delete this connection?" variant="danger" />
    </>
  );
}

ConnectionsCard.propTypes = {
  providerId: PropTypes.string.isRequired,
  isOAuth: PropTypes.bool,
};
