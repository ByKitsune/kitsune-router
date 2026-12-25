"use client";

import { translate } from "@/i18n/runtime";
import withRuntimeI18nPage from "@/i18n/withRuntimeI18nPage";

import "../profile/operations.css";

import { useCallback, useEffect, useLayoutEffect, useMemo, useState, useRef } from "react";
import { Badge, Button, Card, CardSkeleton, Input, Modal, Select, Toggle, ConfirmModal } from "@/shared/components";
import { useNotificationStore } from "@/store/notificationStore";
import { forEachRow, setRowsActive, useVisibleSelection } from "@/shared/hooks/useVisibleSelection.js";
import { adminErrorMessage } from "@/shared/utils/adminError.js";

const POOLS_PER_PAGE = 40;
const statusOptions = [
  { value: "all", label: "All" },
  { value: "enabled", label: "Enabled" },
  { value: "disabled", label: "Disabled" },
];

// The stored URL is needed for editing and duplicate detection only. Neither
// credentials, paths nor arbitrary query parameters belong in the list.
function displayEndpoint(value) {
  try {
    const url = new URL(value.includes("://") ? value : `http://${value}`);
    if (url.host) return `${url.protocol}//${url.host}`;
  } catch { /* Do not echo malformed private input. */ }
  return "Invalid proxy URL";
}

function getStatusVariant(status) {
  if (status === "active") return "success";
  if (status === "error") return "error";
  return "default";
}

function formatDateTime(value) {
  if (!value) return "Never";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "Never";
  return date.toLocaleString();
}

function normalizeFormData(data = {}) {
  return {
    name: data.name || "",
    proxyUrl: data.proxyUrl || "",
    noProxy: data.noProxy || "",
    isActive: data.isActive !== false,
    strictProxy: data.strictProxy === true,
  };
}

const relayDefaults = {
  vercel: { vercelToken: "", projectName: "", originMode: "providers", allowedOrigins: "" },
  cloudflare: { accountId: "", apiToken: "", projectName: "", originMode: "providers", allowedOrigins: "" },
  deno: { denoToken: "", orgDomain: "", projectName: "", originMode: "providers", allowedOrigins: "" },
};

const relayOriginModes = [
  { value: "providers", label: "Provider catalog (automatic)" },
  { value: "manual", label: "Custom origins only" },
];

function hasRelayDestinations(form) {
  return form.originMode === "providers" || Boolean(form.allowedOrigins.trim());
}

function RelayDestinations({ form, setForm, disabled }) {
  const automatic = form.originMode === "providers";
  return (
    <>
      <Select
        label="Relay destinations"
        options={relayOriginModes}
        value={form.originMode}
        onChange={(event) => setForm((previous) => ({ ...previous, originMode: event.target.value }))}
        disabled={disabled}
      />
      <Input
        label={automatic ? "Additional HTTPS origins (optional)" : "Allowed HTTPS Origins"}
        value={form.allowedOrigins}
        onChange={(event) => setForm((previous) => ({ ...previous, allowedOrigins: event.target.value }))}
        required={!automatic}
        disabled={disabled}
        placeholder={automatic ? "https://api.example.com" : "https://api.openai.com, https://api.anthropic.com"}
        hint={automatic
          ? "Kitsune includes known provider API and token refresh hosts. Add up to 32 extra HTTPS origins, separated by commas."
          : "Enter up to 32 HTTPS origins separated by commas, including token refresh hosts. Omit paths."}
      />
    </>
  );
}

function ProxyPoolsPage() {
  const [proxyPools, setProxyPools] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showFormModal, setShowFormModal] = useState(false);
  const [showBatchImportModal, setShowBatchImportModal] = useState(false);
  const [showVercelModal, setShowVercelModal] = useState(false);
  const [showCloudflareModal, setShowCloudflareModal] = useState(false);
  const [showDenoModal, setShowDenoModal] = useState(false);
  const [showRelayMenu, setShowRelayMenu] = useState(false);
  const [editingProxyPool, setEditingProxyPool] = useState(null);
  const [formData, setFormData] = useState(normalizeFormData());
  const [batchImportText, setBatchImportText] = useState("");
  const [vercelForm, setVercelForm] = useState(relayDefaults.vercel);
  const [cloudflareForm, setCloudflareForm] = useState(relayDefaults.cloudflare);
  const [denoForm, setDenoForm] = useState(relayDefaults.deno);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [deploying, setDeploying] = useState(false);
  const [testingId, setTestingId] = useState(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [loadFailed, setLoadFailed] = useState(false);
  const [report, setReport] = useState(null);
  const session = useRef(null);
  const readRef = useRef(null);
  const rangeRef = useRef(null);
  const headingRef = useRef(null);
  const restoreFocus = useRef(null);
  const [healthChecking, setHealthChecking] = useState(false);
  const [healthProgress, setHealthProgress] = useState({ current: 0, total: 0 });
  const [bulkBusy, setBulkBusy] = useState(false);
  const [confirmState, setConfirmState] = useState(null);
  const relayMenuRef = useRef(null);
  const notify = useNotificationStore();
  const busy = healthChecking || bulkBusy || testingId !== null || saving || deploying || importing;
  const search = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    if (!search && status === "all") return proxyPools;
    return proxyPools.filter(pool => (status === "all" || (status === "enabled") === (pool.isActive === true))
      && (!search || pool.name.toLowerCase().includes(search)));
  }, [proxyPools, search, status]);
  const selection = useVisibleSelection(filtered, POOLS_PER_PAGE);
  const { rows, selected, allSelected, selectAllRef, pageStart, pageIndex, lastPage } = selection;
  const toEnable = selected.filter(pool => !pool.isActive);
  const toDisable = selected.filter(pool => pool.isActive);
  const canDelete = pool => !pool.boundConnectionCount;
  const toDelete = selected.filter(canDelete);

  // Re-check the live page at confirmation. Deletions, a health refresh or
  // changes to the status filter must never leave hidden IDs queued for writes.
  const confirmingDisable = confirmState?.kind === "disable";
  const confirmTargets = confirmState ? (confirmState.single ? rows : selected).filter(pool => {
    if (!confirmState.ids.has(pool.id)) return false;
    if (!confirmingDisable) return canDelete(pool);
    const checked = confirmState.ids.get(pool.id);
    return pool.isActive && pool.proxyUrl === checked.url &&
      (!checked.testedAt || (pool.lastTestedAt === checked.testedAt && pool.testStatus === "error"));
  }) : [];
  if (confirmState && !confirmTargets.length) setConfirmState(null);

  const goToPage = index => {
    selection.goToPage(index);
    setReport(null);
    if (index === 0 || index === lastPage) rangeRef.current?.focus();
  };
  const beginAction = () => {
    restoreFocus.current = document.activeElement;
    setReport(null);
  };
  useLayoutEffect(() => {
    if (busy || !restoreFocus.current) return;
    const trigger = restoreFocus.current;
    restoreFocus.current = null;
    if (document.activeElement === document.body && !confirmState) {
      (trigger.isConnected && !trigger.disabled ? trigger : rangeRef.current || headingRef.current)?.focus();
    }
  }, [busy, confirmState]);

  useEffect(() => {
    const handleClickOutside = (e) => {
      if (relayMenuRef.current && !relayMenuRef.current.contains(e.target)) {
        setShowRelayMenu(false);
      }
    };
    if (showRelayMenu) {
      document.addEventListener("mousedown", handleClickOutside);
    }
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, [showRelayMenu]);

  const fetchProxyPools = useCallback(() => {
    if (session.current.signal.aborted) return false;
    readRef.current?.abort();
    const controller = new AbortController();
    readRef.current = controller;
    return fetch("/api/proxy-pools?includeUsage=true", { cache: "no-store", signal: controller.signal })
      .then(res => res.ok ? res.json() : null)
      .then(data => {
        if (controller.signal.aborted) return false;
        if (!Array.isArray(data?.proxyPools)) {
          setLoadFailed(true);
          return false;
        }
        setProxyPools(data.proxyPools);
        setLoadFailed(false);
        return true;
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoadFailed(true);
        return false;
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    session.current = controller;
    fetchProxyPools();
    return () => {
      controller.abort();
      readRef.current?.abort();
    };
  }, [fetchProxyPools]);

  const resetForm = () => {
    setEditingProxyPool(null);
    setFormData(normalizeFormData());
  };

  const openCreateModal = () => {
    resetForm();
    setShowFormModal(true);
  };

  const openEditModal = (proxyPool) => {
    setEditingProxyPool(proxyPool);
    setFormData(normalizeFormData(proxyPool));
    setShowFormModal(true);
  };

  const closeFormModal = () => {
    if (saving) return;
    setShowFormModal(false);
    resetForm();
  };

  const handleSave = async () => {
    const payload = {
      name: formData.name.trim(),
      proxyUrl: formData.proxyUrl.trim(),
      noProxy: formData.noProxy.trim(),
      isActive: formData.isActive === true,
      strictProxy: formData.strictProxy === true,
    };

    if (!payload.name || !payload.proxyUrl) return;

    setSaving(true);
    try {
      const isEdit = !!editingProxyPool;
      const res = await fetch(isEdit ? `/api/proxy-pools/${encodeURIComponent(editingProxyPool.id)}` : "/api/proxy-pools", {
        method: isEdit ? "PUT" : "POST",
        signal: session.current.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });

      if (session.current.signal.aborted) return;
      if (res.ok) {
        await fetchProxyPools();
        if (session.current.signal.aborted) return;
        closeFormModal();
        notify.success(editingProxyPool ? "Proxy pool updated" : "Proxy pool created");
      } else {
        const data = await res.json();
        if (!session.current.signal.aborted) notify.error(adminErrorMessage(data.error, "Failed to save proxy pool"));
      }
    } catch {
      if (!session.current.signal.aborted) notify.error("Failed to save proxy pool");
    } finally {
      setSaving(false);
    }
  };

  const requestDelete = (targets, single = false) => {
    if (!targets.length || busy) return;
    setConfirmState({ kind: "delete", ids: new Set(targets.map(pool => pool.id)), single });
  };

  const deletePools = async () => {
    if (!confirmTargets.length || busy) return;
    const { signal } = session.current;
    setConfirmState(null);
    beginAction();
    setBulkBusy(true);
    const deleted = new Set();
    const failed = new Set();
    let bound = 0;
    await forEachRow(confirmTargets, signal, async ({ id }) => {
      try {
        const response = await fetch(`/api/proxy-pools/${encodeURIComponent(id)}`, { method: "DELETE", signal });
        if (response.status === 409) bound++;
        if (response.ok && (await response.json()).success === true) {
          deleted.add(id);
          return;
        }
      } catch { /* Never replay a DELETE after an ambiguous response. */ }
      failed.add(id);
    });
    if (signal.aborted) return;
    setProxyPools(prev => prev.filter(pool => !deleted.has(pool.id)));
    if (!confirmState.single) selection.retainSelection(failed);
    if (failed.size) await fetchProxyPools();
    if (signal.aborted) return;
    setReport({
      error: failed.size > 0,
      text: translate("Proxy pools deleted: {deleted}. In use: {bound}. Failed: {failed}.", {
        deleted: deleted.size, bound, failed: failed.size - bound,
      }),
    });
    setBulkBusy(false);
  };

  const handleTest = async proxyPoolId => {
    const { signal } = session.current;
    beginAction();
    setTestingId(proxyPoolId);
    try {
      const res = await fetch(`/api/proxy-pools/${encodeURIComponent(proxyPoolId)}/test`, { method: "POST", signal });
      const data = await res.json();
      if (signal.aborted) return;
      if (!res.ok || typeof data?.ok !== "boolean") {
        notify.error("Failed to test proxy");
        return;
      }
      await fetchProxyPools();
      if (signal.aborted) return;
      if (data.ok) notify.success("Proxy test passed");
      else notify.error(adminErrorMessage(data.error, translate("Proxy test returned HTTP {status}", { status: data.status })));
    } catch {
      if (!signal.aborted) notify.error("Failed to test proxy");
    } finally {
      if (!signal.aborted) setTestingId(null);
    }
  };

  const setActive = async (targets, isActive, single = false) => {
    if (!targets.length || busy) return;
    const { signal } = session.current;
    setConfirmState(null);
    beginAction();
    setBulkBusy(true);
    const { updated, failed } = await setRowsActive("proxy-pools", targets, isActive, signal);
    if (signal.aborted) return;
    if (updated.size) setProxyPools(prev => prev.map(pool => updated.has(pool.id) ? { ...pool, isActive } : pool));
    if (!single) selection.retainSelection(failed);
    if (failed.size) await fetchProxyPools();
    if (signal.aborted) return;
    if (!single || failed.size) setReport({
      error: failed.size > 0,
      text: translate("Proxy pools updated: {updated}. Failed: {failed}.", { updated: updated.size, failed: failed.size }),
    });
    setBulkBusy(false);
  };

  const handleHealthCheck = async () => {
    if (!selected.length || busy) return;
    const { signal } = session.current;
    beginAction();
    setHealthChecking(true);
    setHealthProgress({ current: 0, total: selected.length });
    let passed = 0;
    let failed = 0;
    let unchecked = 0;
    let done = 0;
    const disable = new Map();
    await forEachRow(selected, signal, async pool => {
      try {
        const response = await fetch(`/api/proxy-pools/${encodeURIComponent(pool.id)}/test`, { method: "POST", signal });
        const data = response.ok ? await response.json() : null;
        if (data?.ok === true) passed++;
        else if (data?.ok === false) {
          failed++;
          if (pool.isActive) disable.set(pool.id, { url: pool.proxyUrl, testedAt: data.testedAt });
        } else unchecked++;
      } catch {
        unchecked++;
      } finally {
        if (!signal.aborted) setHealthProgress({ current: ++done, total: selected.length });
      }
    }, 10);
    if (signal.aborted) return;
    const refreshed = await fetchProxyPools();
    if (signal.aborted) return;
    setHealthChecking(false);
    const summary = translate("Health checks: {passed} passed, {failed} failed, {unchecked} unavailable.", { passed, failed, unchecked });
    setReport({ text: summary, error: unchecked > 0 || failed > 0 });
    if (refreshed && disable.size) setConfirmState({ kind: "disable", ids: disable, summary });
  };

  const openBatchImportModal = () => {
    setBatchImportText("");
    setShowBatchImportModal(true);
  };

  const closeBatchImportModal = () => {
    if (importing) return;
    setShowBatchImportModal(false);
  };

  const openVercelModal = () => {
    setVercelForm(relayDefaults.vercel);
    setShowVercelModal(true);
  };

  const closeVercelModal = () => {
    if (deploying) return;
    setShowVercelModal(false);
  };

  const openCloudflareModal = () => {
    setCloudflareForm(relayDefaults.cloudflare);
    setShowCloudflareModal(true);
  };

  const closeCloudflareModal = () => {
    if (deploying) return;
    setShowCloudflareModal(false);
  };

  const openDenoModal = () => {
    setDenoForm(relayDefaults.deno);
    setShowDenoModal(true);
  };

  const closeDenoModal = () => {
    if (deploying) return;
    setShowDenoModal(false);
  };

  const handleVercelDeploy = async () => {
    if (!vercelForm.vercelToken.trim() || !hasRelayDestinations(vercelForm)) return;
    setDeploying(true);
    try {
      const res = await fetch("/api/proxy-pools/vercel-deploy", {
        signal: session.current.signal,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(vercelForm),
      });
      const data = await res.json();
      if (session.current.signal.aborted) return;
      if (res.ok) {
        await fetchProxyPools();
        if (session.current.signal.aborted) return;
        closeVercelModal();
        notify.success(`Deployed: ${data.deployUrl}`);
      } else {
        notify.error(adminErrorMessage(data.error, "Deploy failed"));
      }
    } catch {
      if (!session.current.signal.aborted) notify.error("Deploy failed");
    } finally {
      setDeploying(false);
    }
  };

  const handleCloudflareDeploy = async () => {
    if (!cloudflareForm.accountId.trim() || !cloudflareForm.apiToken.trim() || !hasRelayDestinations(cloudflareForm)) return;
    setDeploying(true);
    try {
      const res = await fetch("/api/proxy-pools/cloudflare-deploy", {
        signal: session.current.signal,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(cloudflareForm),
      });
      const data = await res.json();
      if (session.current.signal.aborted) return;
      if (res.ok) {
        await fetchProxyPools();
        if (session.current.signal.aborted) return;
        closeCloudflareModal();
        notify.success(`Deployed: ${data.deployUrl}`);
      } else {
        notify.error(adminErrorMessage(data.error, "Deploy failed"));
      }
    } catch {
      if (!session.current.signal.aborted) notify.error("Deploy failed");
    } finally {
      setDeploying(false);
    }
  };

  const handleDenoDeploy = async () => {
    if (!denoForm.denoToken.trim() || !denoForm.orgDomain.trim() || !hasRelayDestinations(denoForm)) return;
    setDeploying(true);
    try {
      const res = await fetch("/api/proxy-pools/deno-deploy", {
        signal: session.current.signal,
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(denoForm),
      });
      const data = await res.json();
      if (session.current.signal.aborted) return;
      if (res.ok) {
        await fetchProxyPools();
        if (session.current.signal.aborted) return;
        closeDenoModal();
        notify.success(`Deployed: ${data.deployUrl}`);
      } else {
        notify.error(adminErrorMessage(data.error, "Deploy failed"));
      }
    } catch {
      if (!session.current.signal.aborted) notify.error("Deploy failed");
    } finally {
      setDeploying(false);
    }
  };

  const parseProxyLine = (line) => {
    const trimmed = line.trim();
    if (!trimmed) return null;

    if (trimmed.includes("://")) {
      const parsed = new URL(trimmed);
      const hostLabel = parsed.port ? `${parsed.hostname}:${parsed.port}` : parsed.hostname;
      return {
        proxyUrl: parsed.toString(),
        name: `Imported ${hostLabel}`,
      };
    }

    const parts = trimmed.split(":");
    if (parts.length === 4) {
      const [host, port, username, password] = parts;
      if (!host || !port || !username || !password) {
        throw new Error("Invalid host:port:user:pass format");
      }

      const proxyUrl = `http://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${host}:${port}`;
      const parsed = new URL(proxyUrl);
      return {
        proxyUrl: parsed.toString(),
        name: `Imported ${parsed.host}`,
      };
    }

    throw new Error("Unsupported format");
  };

  const handleBatchImport = async () => {
    const lines = batchImportText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

    if (lines.length === 0) {
      notify.warning("Please paste at least one proxy line.");
      return;
    }

    const parsedEntries = [];
    const invalidLines = [];

    lines.forEach((line, index) => {
      try {
        const parsed = parseProxyLine(line);
        if (parsed) {
          parsedEntries.push({
            ...parsed,
            lineNumber: index + 1,
          });
        }
      } catch {
        invalidLines.push(index + 1);
      }
    });

    if (invalidLines.length > 0) {
      notify.error(translate("Invalid proxy format on lines: {lines}", { lines: invalidLines.join(", ") }));
      return;
    }

    const { signal } = session.current;
    setImporting(true);
    const seen = new Set(proxyPools.filter(pool => !pool.noProxy?.trim()).map(pool => pool.proxyUrl.trim()));
    const unique = parsedEntries.filter(({ proxyUrl }) => {
      if (seen.has(proxyUrl)) return false;
      seen.add(proxyUrl);
      return true;
    });
    let created = 0;
    const failed = new Set();
    await forEachRow(unique, signal, async entry => {
      try {
        const response = await fetch("/api/proxy-pools", {
          method: "POST", signal, headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: entry.name, proxyUrl: entry.proxyUrl, noProxy: "", isActive: true }),
        });
        if (response.ok && (await response.json()).proxyPool?.id) {
          created++;
          return;
        }
      } catch { /* A failed import must not hide earlier successful entries. */ }
      failed.add(entry.lineNumber);
    });
    if (signal.aborted) return;
    await fetchProxyPools();
    if (signal.aborted) return;
    setImporting(false);
    const message = translate("Proxy pools created: {created}. Skipped: {skipped}. Failed: {failed}.", {
      created, skipped: parsedEntries.length - unique.length, failed: failed.size,
    });
    if (failed.size) {
      setBatchImportText(lines.filter((_, i) => failed.has(i + 1)).join("\n"));
      notify.error(message);
    } else {
      setBatchImportText("");
      setShowBatchImportModal(false);
      notify.success(message);
    }
  };

  const activeCount = useMemo(
    () => proxyPools.filter((pool) => pool.isActive === true).length,
    [proxyPools]
  );

  if (loading) {
    return (
      <div className="operations-page">
        <CardSkeleton />
        <CardSkeleton />
      </div>
    );
  }

  return (
    <div className="operations-page">
      <div className="operations-heading operations-heading-row">
        <div className="min-w-0">
          <p className="mb-2 text-[11px] font-semibold uppercase tracking-[0.18em] text-primary">Network workspace</p>
          <h1 ref={headingRef} tabIndex={-1} className="text-2xl font-semibold tracking-[-0.045em] sm:text-3xl">Your routes to the outside</h1>
          <p className="mt-3 max-w-xl text-sm leading-6 text-text-muted">Organize proxy pools and relay connections for your provider traffic.</p>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-center sm:justify-end">
          <div className="relative" ref={relayMenuRef}>
            <Button
              size="sm"
              variant="secondary"
              icon="rocket_launch"
              disabled={busy || loadFailed}
              onClick={() => setShowRelayMenu(!showRelayMenu)}
            >
              Deploy Relay
              <span className="material-symbols-outlined ml-1 text-[18px]">
                {showRelayMenu ? "expand_less" : "expand_more"}
              </span>
            </Button>

            {showRelayMenu && (
              <div className="absolute left-0 top-full z-50 mt-1 w-48 rounded-xl border border-black/10 bg-white p-1 shadow-xl dark:border-white/10 dark:bg-zinc-900 sm:left-auto sm:right-0">
                <button
                  onClick={() => {
                    openCloudflareModal();
                    setShowRelayMenu(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-text-main transition-colors hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <span className="material-symbols-outlined text-[20px] text-orange-500">cloud</span>
                  Cloudflare Relay
                </button>
                <button
                  onClick={() => {
                    openVercelModal();
                    setShowRelayMenu(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-text-main transition-colors hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <span className="material-symbols-outlined text-[20px] text-blue-500">cloud_upload</span>
                  Vercel Relay
                </button>
                <button
                  onClick={() => {
                    openDenoModal();
                    setShowRelayMenu(false);
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm text-text-main transition-colors hover:bg-black/5 dark:hover:bg-white/5"
                >
                  <span className="material-symbols-outlined text-[20px] text-green-500">terminal</span>
                  Deno Relay
                </button>
              </div>
            )}
          </div>

          <Button size="sm" variant="secondary" icon="upload" disabled={busy || loadFailed} onClick={openBatchImportModal}>
            Batch Import
          </Button>
          <Button size="sm" icon="add" disabled={busy || loadFailed} onClick={openCreateModal}>Add Proxy Pool</Button>
        </div>
      </div>

      {loadFailed ? (
        <Card>
          <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-red-600 dark:text-red-400">
            Could not load proxy pools.
            <Button variant="secondary" size="sm" onClick={fetchProxyPools}>Retry</Button>
          </div>
        </Card>
      ) : <>
      <div className="operations-stat-strip" aria-label="Proxy pool summary">
        <div><p className="operations-stat-label">Total</p><p className="operations-stat-value">{proxyPools.length}</p></div>
        <div><p className="operations-stat-label">Enabled</p><p className="operations-stat-value">{activeCount}</p></div>
        <div><p className="operations-stat-label">Disabled</p><p className="operations-stat-value">{proxyPools.length - activeCount}</p></div>
      </div>
      <Card>
        {proxyPools.length > 0 && (
          <div className="operations-toolbar border-b border-border-subtle pb-3">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
              <Input icon="search" type="search" value={query} aria-label="Search proxy pools" placeholder="Search by name"
                className="flex-[1_1_12rem] sm:max-w-xs" inputClassName="sm:min-h-9 sm:py-1.5" disabled={busy}
                onChange={event => { setQuery(event.target.value); selection.goToPage(0); setReport(null); }} />
              <Select aria-label="Filter proxy pools by status" value={status} options={statusOptions} disabled={busy}
                selectClassName="sm:min-h-9 sm:py-1.5"
                onChange={event => { setStatus(event.target.value); selection.goToPage(0); setReport(null); }} />
            </div>
            {rows.length > 0 && <div className="flex flex-wrap items-center gap-x-2">
              <span ref={rangeRef} tabIndex={-1} aria-live="polite" aria-atomic="true" className="text-xs tabular-nums text-text-muted">
                {pageStart + 1}–{pageStart + rows.length} / {filtered.length}
              </span>
              {lastPage > 0 && <div className="flex items-center">
                {lastPage > 1 && <Button variant="ghost" size="sm" icon="first_page" className="w-11" aria-label="First Page" disabled={busy || !pageIndex} onClick={() => goToPage(0)} />}
                <Button variant="ghost" size="sm" icon="chevron_left" className="w-11" aria-label="Previous page" disabled={busy || !pageIndex} onClick={() => goToPage(pageIndex - 1)} />
                <Button variant="ghost" size="sm" icon="chevron_right" className="w-11" aria-label="Next page" disabled={busy || pageIndex === lastPage} onClick={() => goToPage(pageIndex + 1)} />
                {lastPage > 1 && <Button variant="ghost" size="sm" icon="last_page" className="w-11" aria-label="Last Page" disabled={busy || pageIndex === lastPage} onClick={() => goToPage(lastPage)} />}
              </div>}
            </div>}
          </div>
        )}
        {rows.length > 0 && <div className="operations-toolbar border-b border-border-subtle py-2">
          <label className="flex min-h-9 cursor-pointer items-center gap-3 text-xs font-medium">
            <input type="checkbox" ref={selectAllRef} checked={allSelected} onChange={selection.selectAll}
              disabled={busy} className="size-4 shrink-0 accent-primary" />
            {lastPage > 0 ? "Select page" : "Select all"}
          </label>
          {selected.length > 0 ? <>
            <span role="status" className="mr-auto text-xs font-medium tabular-nums text-primary">
              {translate("{count} selected", { count: selected.length })}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" icon={healthChecking ? "progress_activity" : "health_and_safety"} disabled={busy} onClick={handleHealthCheck}>
                {healthChecking ? translate("Checking {current}/{total}", healthProgress) : "Health Check"}
              </Button>
              <Button size="sm" variant="secondary" icon="toggle_on" disabled={busy || !toEnable.length} onClick={() => setActive(toEnable, true)}>Activate</Button>
              <Button size="sm" variant="secondary" icon="toggle_off" disabled={busy || !toDisable.length} onClick={() => setActive(toDisable, false)}>Deactivate</Button>
              <Button size="sm" variant="secondary" icon="delete" disabled={busy || !toDelete.length} onClick={() => requestDelete(toDelete)}>Delete</Button>
              <Button size="sm" variant="ghost" onClick={selection.clearSelection} disabled={busy}>Clear</Button>
            </div>
            {toDelete.length < selected.length && <p className="w-full text-xs text-text-muted">Pools in use cannot be deleted.</p>}
          </> : <span className="hidden text-xs text-text-muted sm:inline">Shift-click to select a range.</span>}
        </div>}
        {report && <p role={report.error ? "alert" : "status"} className={`pt-3 text-sm ${report.error ? "text-red-600 dark:text-red-400" : "text-text-muted"}`}>{report.text}</p>}
        {proxyPools.length === 0 ? (
          <div className="text-center py-10">
            <p className="text-text-main font-medium mb-1">No proxy pool entries yet</p>
            <p className="text-sm text-text-muted mb-4">
              Create a proxy pool entry, then assign it to connections.
            </p>
            <Button icon="add" onClick={openCreateModal}>Add Proxy Pool</Button>
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-wrap items-center justify-center gap-3 py-8 text-sm text-text-muted">
            No proxy pools match your filters.
            <Button variant="secondary" size="sm" onClick={() => {
              setQuery(""); setStatus("all"); selection.goToPage(0); setReport(null); headingRef.current?.focus();
            }}>Clear filters</Button>
          </div>
        ) : (
          <fieldset aria-label="Proxy pools" aria-busy={busy} disabled={busy} className="flex min-w-0 flex-col divide-y divide-border-subtle">
            {rows.map(pool => (
              <div role="group" aria-label={pool.name} key={pool.id} className="flex min-w-0 flex-col gap-2 py-4 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex items-start gap-3 min-w-0 flex-1">
                  <input
                    type="checkbox"
                    aria-label={translate("Select {name}", { name: pool.name })}
                    {...selection.checkboxProps(pool.id)}
                    className="mt-1 size-4 shrink-0 accent-primary"
                  />
                  <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p data-i18n-skip title={pool.name} className="min-w-0 max-w-full truncate text-sm font-medium sm:max-w-[18rem]">{pool.name}</p>
                    <Badge variant={getStatusVariant(pool.testStatus)} size="sm" dot>
                      {pool.testStatus === "active" ? "check passed" : pool.testStatus || "unknown"}
                    </Badge>
                    <Badge variant={pool.isActive ? "success" : "default"} size="sm">
                      {pool.isActive ? "Enabled" : "Disabled"}
                    </Badge>
                    {["vercel", "cloudflare", "deno"].includes(pool.type) && (
                      <Badge variant="default" size="sm">{pool.type} relay</Badge>
                    )}
                    <Badge variant="default" size="sm">
                      {pool.boundConnectionCount || 0} bound
                    </Badge>
                  </div>
                  <p className="mt-1 break-all font-mono text-xs leading-5 text-text-muted">{displayEndpoint(pool.proxyUrl)}</p>
                  {pool.noProxy ? (
                    <p className="break-all text-xs leading-5 text-text-muted">No proxy: {pool.noProxy}</p>
                  ) : null}
                  <p className="mt-1 break-words text-[11px] leading-5 text-text-muted">
                    Last tested: {formatDateTime(pool.lastTestedAt)}
                    {Number.isFinite(pool.lastTestElapsedMs) ? ` · ${pool.lastTestElapsedMs} ms` : ""}
                    {pool.lastError ? ` · ${adminErrorMessage(pool.lastError)}` : ""}
                  </p>
                  </div>
                </div>

                <div className="operations-pool-actions justify-end">
                  <Toggle
                    size="sm"
                    checked={pool.isActive === true}
                    onChange={active => setActive([pool], active, true)}
                    aria-label={pool.isActive ? "Disable" : "Enable"}
                  />
                  <button
                    onClick={() => handleTest(pool.id)}
                    className="p-2 rounded hover:bg-black/5 dark:hover:bg-white/5 text-text-muted hover:text-primary"
                    title="Test proxy"
                    aria-label="Test proxy"
                  >
                    <span
                      className="material-symbols-outlined text-[18px]"
                      style={testingId === pool.id ? { animation: "spin 1s linear infinite" } : undefined}
                    >
                      {testingId === pool.id ? "progress_activity" : "science"}
                    </span>
                  </button>
                  <button
                    onClick={() => openEditModal(pool)}
                    className="p-2 rounded hover:bg-black/5 dark:hover:bg-white/5 text-text-muted hover:text-primary"
                    title="Edit"
                    aria-label="Edit"
                  >
                    <span className="material-symbols-outlined text-[18px]">edit</span>
                  </button>
                  <button
                    onClick={() => requestDelete([pool], true)}
                    className="rounded p-2 text-red-500 hover:bg-red-500/10 disabled:cursor-not-allowed disabled:opacity-40"
                    disabled={!canDelete(pool)}
                    aria-label="Delete"
                    title={canDelete(pool) ? "Delete" : "Pools in use cannot be deleted."}
                  >
                    <span className="material-symbols-outlined text-[18px]">delete</span>
                  </button>
                </div>
              </div>
            ))}
          </fieldset>
        )}
      </Card>
      </>}

      <Modal
        isOpen={showBatchImportModal}
        title="Batch Import Proxies"
        onClose={closeBatchImportModal}
      >
        <div className="flex flex-col gap-4">
          <div>
            <label className="text-sm font-medium text-text-main mb-1 block">Paste Proxy List (One per line)</label>
            <textarea
              value={batchImportText}
              disabled={importing}
              aria-label="Paste Proxy List (One per line)"
              onChange={(e) => setBatchImportText(e.target.value)}
              placeholder={"http://user:pass@127.0.0.1:7897\n127.0.0.1:7897:user:pass"}
              className="w-full min-h-[180px] py-2 px-3 text-sm text-text-main bg-white dark:bg-white/5 border border-black/10 dark:border-white/10 rounded-md focus:ring-1 focus:ring-primary/30 focus:border-primary/50 focus:outline-none transition-all"
            />
            <p className="text-xs text-text-muted mt-1">
              Supported formats: protocol://user:pass@host:port, host:port:user:pass
            </p>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button fullWidth onClick={handleBatchImport} disabled={!batchImportText.trim() || importing}>
              {importing ? "Importing..." : "Import"}
            </Button>
            <Button fullWidth variant="ghost" onClick={closeBatchImportModal} disabled={importing}>
              Cancel
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={showVercelModal}
        title="Deploy Vercel Relay"
        onClose={closeVercelModal}
      >
        <div className="flex flex-col gap-4">
          <div className="rounded-lg bg-blue-500/5 border border-blue-500/10 p-3 flex flex-col gap-1.5">
            <p className="text-sm text-text-main font-medium">What is Vercel Relay?</p>
            <p className="text-xs text-text-muted">
              Deploys an authenticated relay for the provider origins you allow.
            </p>
          </div>
          <Input
            label="Vercel API Token"
            value={vercelForm.vercelToken}
            onChange={(e) => setVercelForm((prev) => ({ ...prev, vercelToken: e.target.value }))}
            placeholder="your-vercel-api-token"
            hint={<>Token is used once for deployment and not stored. <a href="https://vercel.com/account/tokens" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">Get token →</a></>}
            type="password"
          />
          <Input
            label="Project Name"
            value={vercelForm.projectName}
            onChange={(e) => setVercelForm((prev) => ({ ...prev, projectName: e.target.value }))}
            placeholder="my-relay"
            hint="Unique name for your Vercel project. Leave empty for auto-generated name."
          />
          <RelayDestinations form={vercelForm} setForm={setVercelForm} disabled={deploying} />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button
              fullWidth
              onClick={handleVercelDeploy}
              disabled={!vercelForm.vercelToken.trim() || !hasRelayDestinations(vercelForm) || deploying}
            >
              {deploying ? "Deploying... (may take ~1 min)" : "Deploy"}
            </Button>
            <Button fullWidth variant="ghost" onClick={closeVercelModal} disabled={deploying}>
              Cancel
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={showCloudflareModal}
        title="Deploy Cloudflare Relay"
        onClose={closeCloudflareModal}
      >
        <div className="flex flex-col gap-4">
          <div className="rounded-lg bg-orange-500/5 border border-orange-500/10 p-3 flex flex-col gap-1.5">
            <p className="text-sm text-text-main font-medium">What is Cloudflare Relay?</p>
            <p className="text-xs text-text-muted">
              Deploys an authenticated relay for the provider origins you allow.
            </p>
            <div className="mt-2 pt-2 border-t border-orange-500/10 text-xs text-text-muted">
              <p className="font-medium text-text-main mb-1">How to generate your API Token:</p>
              <ol className="list-decimal pl-4 space-y-0.5">
                <li>Go to <b>My Profile</b> → <b>API Tokens</b> → <b>Create Token</b></li>
                <li>Scroll down to <b>Custom Token</b> and click <b>Get started</b></li>
                <li>Under <b>Permissions</b>: Account | Workers Scripts | Edit</li>
                <li>Under <b>Account Resources</b>: Include | Account | <i>Your Account Name</i></li>
                <li>Click <b>Continue to summary</b> → <b>Create Token</b></li>
              </ol>
            </div>
          </div>
          <Input
            label="Account ID"
            value={cloudflareForm.accountId}
            onChange={(e) => setCloudflareForm((prev) => ({ ...prev, accountId: e.target.value }))}
            placeholder="your-cloudflare-account-id"
            hint={<>Found on the right side of the Cloudflare dashboard overview page.</>}
          />
          <Input
            label="API Token"
            value={cloudflareForm.apiToken}
            onChange={(e) => setCloudflareForm((prev) => ({ ...prev, apiToken: e.target.value }))}
            placeholder="your-cloudflare-api-token"
            hint={<>Requires &quot;Workers Scripts: Edit&quot; permission. <a href="https://dash.cloudflare.com/profile/api-tokens" target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">Get token →</a></>}
            type="password"
          />
          <Input
            label="Worker Name"
            value={cloudflareForm.projectName}
            onChange={(e) => setCloudflareForm((prev) => ({ ...prev, projectName: e.target.value }))}
            placeholder="my-relay"
            hint="Unique name for your Cloudflare Worker. Leave empty for auto-generated name."
          />
          <RelayDestinations form={cloudflareForm} setForm={setCloudflareForm} disabled={deploying} />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button
              fullWidth
              onClick={handleCloudflareDeploy}
              disabled={!cloudflareForm.accountId.trim() || !cloudflareForm.apiToken.trim() || !hasRelayDestinations(cloudflareForm) || deploying}
            >
              {deploying ? "Deploying..." : "Deploy Worker"}
            </Button>
            <Button fullWidth variant="ghost" onClick={closeCloudflareModal} disabled={deploying}>
              Cancel
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={showDenoModal}
        title="Deploy Deno Relay"
        onClose={closeDenoModal}
      >
        <div className="flex flex-col gap-4">
          <div className="rounded-lg bg-black/5 dark:bg-white/5 border border-black/10 dark:border-white/10 p-3 flex flex-col gap-1.5">
            <p className="text-sm text-text-main font-medium">What is Deno Relay?</p>
            <p className="text-xs text-text-muted">
              Deploys an authenticated relay for the provider origins you allow.
            </p>
            <div className="mt-2 pt-2 border-t border-black/10 dark:border-white/10 text-xs text-text-muted">
              <p className="font-medium text-text-main mb-1">How to generate API token:</p>
              <ol className="list-decimal pl-4 space-y-0.5">
                <li>Go to <b>console.deno.com</b></li>
                <li>Select your <b>Organization</b> → <b>Settings</b> → <b>Organization Tokens</b></li>
                <li>Create a <b>Organization Token</b> (prefix <b>ddo_</b>)</li>
              </ol>
            </div>
          </div>
          <Input
            label="Deno Deploy API Token"
            value={denoForm.denoToken}
            onChange={(e) => setDenoForm((prev) => ({ ...prev, denoToken: e.target.value }))}
            placeholder="ddo_xxxxxxxxxxxxxxxx"
            hint={<>Token is used once for deployment, not stored. Found in Organization Settings.</>}
            type="password"
          />
          <Input
            label="Organization Domain"
            value={denoForm.orgDomain}
            onChange={(e) => setDenoForm((prev) => ({ ...prev, orgDomain: e.target.value }))}
            placeholder="your-org.deno.net"
            hint="Use the organization domain listed in Deno Deploy. Kitsune verifies the production hostname before saving the relay."
          />
          <Input
            label="App Name"
            value={denoForm.projectName}
            onChange={(e) => setDenoForm((prev) => ({ ...prev, projectName: e.target.value }))}
            placeholder="deno-relay"
            hint="Unique app name. Leave empty for auto-generated name."
          />
          <RelayDestinations form={denoForm} setForm={setDenoForm} disabled={deploying} />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button
              fullWidth
              onClick={handleDenoDeploy}
              disabled={!denoForm.denoToken.trim() || !denoForm.orgDomain.trim() || !hasRelayDestinations(denoForm) || deploying}
            >
              {deploying ? "Deploying..." : "Deploy Relay"}
            </Button>
            <Button fullWidth variant="ghost" onClick={closeDenoModal} disabled={deploying}>
              Cancel
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={showFormModal}
        title={editingProxyPool ? "Edit Proxy Pool" : "Add Proxy Pool"}
        onClose={closeFormModal}
      >
        <div className="flex flex-col gap-4">
          <Input
            label="Name"
            disabled={saving}
            value={formData.name}
            onChange={(e) => setFormData((prev) => ({ ...prev, name: e.target.value }))}
            placeholder="Office Proxy"
          />
          <Input
            label="Proxy URL"
            type="password"
            autoComplete="off"
            hint={editingProxyPool ? displayEndpoint(editingProxyPool.proxyUrl) : undefined}
            value={formData.proxyUrl}
            disabled={saving || editingProxyPool?.managedRelay === true}
            onChange={(e) => setFormData((prev) => ({ ...prev, proxyUrl: e.target.value }))}
            placeholder="http://127.0.0.1:7897"
          />
          <Input
            label="No Proxy"
            disabled={saving}
            value={formData.noProxy}
            onChange={(e) => setFormData((prev) => ({ ...prev, noProxy: e.target.value }))}
            placeholder="localhost,127.0.0.1,.internal"
            hint="Comma-separated hosts/domains to bypass proxy"
          />

          <div className="flex flex-col gap-3 rounded-lg border border-border/50 p-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-medium text-sm">Active</p>
              <p className="text-xs text-text-muted">Inactive pools are ignored by runtime resolution.</p>
            </div>
            <Toggle
              checked={formData.isActive === true}
              aria-label="Active"
              onChange={() => setFormData((prev) => ({ ...prev, isActive: !prev.isActive }))}
              disabled={saving}
            />
          </div>

          <div className="flex flex-col gap-3 rounded-lg border border-border/50 p-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <p className="font-medium text-sm">Strict Proxy</p>
              <p className="text-xs text-text-muted">Fail request if proxy is unreachable instead of falling back to direct.</p>
            </div>
            <Toggle
              checked={formData.strictProxy === true}
              aria-label="Strict Proxy"
              onChange={() => setFormData((prev) => ({ ...prev, strictProxy: !prev.strictProxy }))}
              disabled={saving}
            />
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <Button
              fullWidth
              onClick={handleSave}
              disabled={!formData.name.trim() || !formData.proxyUrl.trim() || saving}
            >
              {saving ? "Saving..." : "Save"}
            </Button>
            <Button fullWidth variant="ghost" onClick={closeFormModal} disabled={saving}>
              Cancel
            </Button>
          </div>
        </div>
      </Modal>

      {/* Confirm Modal */}
      <ConfirmModal
        isOpen={confirmTargets.length > 0}
        onClose={() => setConfirmState(null)}
        onConfirm={confirmingDisable ? () => setActive(confirmTargets, false) : deletePools}
        title={confirmingDisable ? "Disable proxies that failed the check?" : confirmState?.single ? "Delete Proxy Pool" : "Delete Proxy Pools"}
        message={confirmingDisable
          ? `${confirmState.summary} ${confirmTargets.length === 1 ? translate("Disable 1 enabled proxy?") : translate("Disable {count} enabled proxies?", { count: confirmTargets.length })}`
          : confirmState?.single
            ? translate('Delete proxy pool "{name}"?', { name: confirmTargets[0]?.name })
            : translate("Delete {count} proxy pool(s)?", { count: confirmTargets.length })}
        variant="danger"
      />
    </div>
  );
}

export default withRuntimeI18nPage(ProxyPoolsPage);
