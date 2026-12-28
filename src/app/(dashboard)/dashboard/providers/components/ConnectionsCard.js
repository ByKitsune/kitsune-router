"use client";

import { useState, useEffect, useLayoutEffect, useCallback, useRef } from "react";
import PropTypes from "prop-types";
import { translate } from "@/i18n/runtime";
import { Card, Button, Select, EditConnectionModal, ConfirmModal } from "@/shared/components";
import { AI_PROVIDERS } from "@/shared/constants/providers";
import { PROVIDER_ACCOUNT_STRATEGIES, updateAccountStrategy } from "@/shared/components/accountStrategies.js";
import { setRowsActive } from "@/shared/hooks/useVisibleSelection.js";
import { getConnectionHoldStatus } from "@/shared/utils/connectionStatus";
import { useConnectionMove } from "../useConnectionMove";
import { ConnectionRows, ConnectionTools, useConnectionView } from "./ConnectionView";
import AddApiKeyModal from "../[id]/AddApiKeyModal";

export default function ConnectionsCard({ providerId, isOAuth, serviceRetired = false }) {
  const [connections, setConnections] = useState([]);
  const [proxyPools, setProxyPools] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAddModal, setShowAddModal] = useState(false);
  const [addError, setAddError] = useState("");
  const [editor, setEditor] = useState(null);
  const [providerStrategy, setProviderStrategy] = useState(null);
  const [providerStickyLimit, setProviderStickyLimit] = useState("1");
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [settingsFailed, setSettingsFailed] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saving, setSaving] = useState(false);
  const [savingStrategy, setSavingStrategy] = useState(false);
  const view = useConnectionView(connections);
  const { headingRef, selection } = view;
  const { rows, selected } = selection;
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
    Promise.all([fetchConnections(), !serviceRetired && fetchSettings(controller.signal)]).then(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => {
      controller.abort();
      readRef.current?.abort();
    };
  }, [fetchConnections, fetchSettings, serviceRetired]);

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
    providerId, connections, setConnections, fetchConnections, view.canMove && !serviceRetired && !saving && !loadFailed
  );
  const busy = moving || saving;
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
  }, [saving, headingRef]);

  const deleteConnection = async () => {
    setDeleteTarget(null);
    if (busy || !rows.includes(deleteTarget)) {
      setSaveError("Failed to save");
      return;
    }
    const { id } = deleteTarget;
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

  return (
    <>
      <Card className="provider-detail-section">
        <div className="provider-detail-toolbar mb-4">
          <h2 ref={headingRef} tabIndex={-1} className="text-lg font-semibold">Connections</h2>
          {!serviceRetired && <div className="flex flex-wrap items-center gap-2">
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
          </div>}
        </div>
        {settingsFailed && !serviceRetired && <div role="alert" className="mb-3 flex flex-wrap items-center gap-2 text-sm text-red-600 dark:text-red-400">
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
            {!serviceRetired && <Button size="sm" icon="add" disabled={busy || settingsFailed} onClick={openAdd}>Add Connection</Button>}
          </div>
        ) : (
          <>
            <ConnectionTools view={view} busy={busy} serviceRetired={serviceRetired}>
              <Button size="sm" variant="secondary" disabled={busy || !toEnable.length} onClick={() => setActive(toEnable, true, selection.retainSelection)}>Enable Selected</Button>
              <Button size="sm" variant="secondary" disabled={busy || !toDisable.length} onClick={() => setActive(toDisable, false, selection.retainSelection)}>Disable Selected</Button>
            </ConnectionTools>
            <ConnectionRows view={view} listRef={listRef} busy={busy} serviceRetired={serviceRetired}
              proxyPools={proxyPools} isOAuth={isOAuth} onMoveUp={handleMoveUp} onMoveDown={handleMoveDown}
              onToggleActive={handleToggleActive} onUpdateProxy={settingsFailed ? null : handleUpdateProxy}
              onEdit={handleEditConnection} onDelete={setDeleteTarget} />
            {!serviceRetired && <div className="mt-4 flex justify-stretch sm:justify-start">
              <Button size="sm" icon="add" disabled={busy || settingsFailed} onClick={openAdd}>Add</Button>
            </div>}
          </>
        )}
      </Card>
      {!serviceRetired && <AddApiKeyModal isOpen={showAddModal} provider={providerId} providerName={provider?.name} authType={provider?.authType}
        authHint={provider?.authHint} website={provider?.website} proxyPools={proxyPools}
        error={addError} existingNames={showAddModal ? connections.map(c => c.name).filter(Boolean) : undefined}
        onSave={handleSaveApiKey} onBulkDone={fetchConnections} onClose={() => { setAddError(""); setShowAddModal(false); }} />}
      {!serviceRetired && <EditConnectionModal isOpen={!!editor?.open} connection={editor?.connection} proxyPools={proxyPools}
        onSave={handleUpdateConnection} onClose={closeEditor} />}
      <ConfirmModal isOpen={!!deleteTarget} onClose={() => setDeleteTarget(null)} onConfirm={deleteConnection}
        title="Delete Connection" message="Delete this connection?" variant="danger" />
    </>
  );
}

ConnectionsCard.propTypes = {
  providerId: PropTypes.string.isRequired,
  isOAuth: PropTypes.bool,
  serviceRetired: PropTypes.bool,
};
