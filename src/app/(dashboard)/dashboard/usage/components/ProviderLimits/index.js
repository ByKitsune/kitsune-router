"use client";

import { startTransition, useState, useEffect, useRef, useMemo } from "react";
import { useSearchParams } from "next/navigation";
import { isConnectionPaused } from "@/shared/utils/quotaCaps.js";
import { getConnectionHoldStatus } from "@/shared/utils/connectionStatus.js";
import { createQuotaPage } from "./quotaPage";
import { useQuotaSettings } from "./useQuotaSettings";
import { useQuotaPreference } from "./useQuotaPreference";
import { translate } from "@/i18n/runtime";
import ProviderIcon from "@/shared/components/ProviderIcon";
import QuotaTable from "./QuotaTable";
import { connectionVisibilityLabel, useConnectionVisibility, visibleConnections } from "./connectionVisibility";
import Toggle from "@/shared/components/Toggle";
import Tooltip from "@/shared/components/Tooltip";
import {
  filterQuotasByVisibility,
  getHiddenQuotaRows,
  getQuotaVisibilityKey,
  getConnectionLabel,
  canEnableQuotaPing,
  canUseCodexCredit,
  formatResetTime,
  getBulkQuotaTargets,
  getQuotaOverview,
  moveQuotaProvider,
  sortVisibleConnections,
  getConnectionsEmptyMessage,
  getConnectionsPaginationSummary,
  getSafePagination,
  getSafeTotals,
  quotaProviderFilter,
  quotaFilterUrl,
  REFRESH_INTERVAL_MS,
  createQuotaAutoRefresh,
  AUTO_REFRESH_STORAGE_KEY,
  CONNECTIONS_PAGE_SIZE,
  ACCOUNT_PAGE_SIZE_OPTIONS,
  ACCOUNT_PAGE_SIZE_MAX,
  ACCOUNT_FILTER_OPTIONS,
  QUOTA_SORT_OPTIONS,
} from "./utils";
import Card from "@/shared/components/Card";
import { Button, EditConnectionModal, Modal } from "@/shared/components";
import { AI_PROVIDERS, USAGE_SUPPORTED_PROVIDERS } from "@/shared/constants/providers";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";

// Countdown display ticks in seconds; derive from REFRESH_INTERVAL_MS so it can't
// drift out of sync with the actual auto-refresh cadence (was hardcoded to 60).
const REFRESH_INTERVAL_S = REFRESH_INTERVAL_MS / 1000;

// Maps the stored providerSpecificData.authMethod to a human label for Kiro.
// Values come from the Kiro connect flows: builder-id/idc (device code),
// google/github (social), imported (refresh-token paste), api_key (headless).
const KIRO_METHOD_LABELS = {
  "builder-id": "AWS Builder ID",
  idc: "IAM Identity Center",
  google: "Google",
  github: "GitHub",
  imported: "Imported Token",
  api_key: "API Key",
};

const AUTO_PING_TOOLTIP = "Send a small request after reset. This consumes quota and does not guarantee a new session.";

function providerName(id) {
  return AI_PROVIDERS[id]?.name || id;
}

// Keep the one-second countdown out of the account grid's render cycle.
function AutoRefresh({ session }) {
  const [stored, save] = useQuotaPreference(AUTO_REFRESH_STORAGE_KEY);
  const enabled = stored !== null && stored !== "false";
  const [countdown, setCountdown] = useState(REFRESH_INTERVAL_S);
  useEffect(() => {
    try { window.localStorage.removeItem("quotaCacheData"); }
    catch { /* Storage is optional. */ }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const timers = createQuotaAutoRefresh({
      onRefresh: () => session.current?.refresh(),
      onTick: setCountdown,
    });
    timers.start();
    return () => timers.stop();
  }, [enabled, session]);

  function toggle() {
    save(String(!enabled));
    setCountdown(REFRESH_INTERVAL_S);
  }

  return (
    <button
      type="button"
      onClick={toggle}
      disabled={stored === null}
      aria-pressed={enabled === true}
      className="flex min-h-10 shrink-0 items-center gap-1 rounded-lg border border-border-subtle px-2 text-xs hover:bg-surface-2"
      title={enabled ? "Disable auto-refresh" : "Enable auto-refresh"}
    >
      <span aria-hidden="true" className={`material-symbols-outlined text-[18px] ${enabled ? "text-primary" : "text-text-muted"}`}>
        {enabled ? "toggle_on" : "toggle_off"}
      </span>
      <span>Auto-refresh</span>
      {enabled && <span className="text-[11px] text-text-muted tabular-nums">{translate("({count}s)", { count: countdown })}</span>}
    </button>
  );
}

function ProviderOverview({ groups, order, saveOrder, reorder, now }) {
  const [unsaved, setUnsaved] = useState(false);
  const ids = groups.map(group => group.provider);
  function move(index, direction) {
    const next = moveQuotaProvider(order, ids, index, direction);
    setUnsaved(!saveOrder(next.join(",")));
  }
  return (
    <details className="border-t border-border-subtle pt-2 text-xs text-text-muted">
      <summary className="cursor-pointer rounded-lg px-2 py-2 font-medium text-text-main focus-visible:outline-2 focus-visible:outline-primary">
        Providers on this page
      </summary>
      {reorder && <p className="px-2 pb-2">Reordering affects this browser only, not routing priority.</p>}
      {unsaved && <p role="status" className="px-2 pb-2">Browser storage is unavailable. Changes will last until you leave this page.</p>}
      <ul className="divide-y divide-border-subtle">
        {groups.map((group, index) => (
          <li key={group.provider} className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-2 py-1.5 tabular-nums">
            <div className="min-w-0">
              <span data-i18n-skip="" className="font-semibold text-text-main">{providerName(group.provider)}</span>
              <div className="flex flex-wrap gap-x-3">
                <span>{translate("{count} accounts", {
                  count: group.active + group.paused + group.off + (group.restricted || 0) + (group.needs_reauth || 0),
                })}</span>
                <span>{translate("{count} active", { count: group.active })}</span>
                <span>{translate("{count} paused", { count: group.paused })}</span>
                <span>{translate("{count} turned off", { count: group.off })}</span>
                {!!group.restricted && <span>{translate("{count} restricted", { count: group.restricted })}</span>}
                {!!group.needs_reauth && <span>{translate("Sign-in required: {count}", { count: group.needs_reauth })}</span>}
                <span>{translate("{count} active with quota readings", { count: group.measured })}</span>
                {!!group.empty && (
                  <span className="font-medium text-red-700 dark:text-red-300">
                    {translate("{name} remaining", { name: "0%" })}: {group.empty}
                  </span>
                )}
                {group.nextResetAt && (
                  <span><span>Reset</span>:{" "}
                    <time dateTime={group.nextResetAt} title={formatCreditDate(group.nextResetAt)}>
                      {formatResetTime(group.nextResetAt, now)}
                    </time>
                  </span>
                )}
              </div>
              {group.totals.map(sum => (
                <p key={sum.name} className="mt-1 text-text-main">
                  <span data-i18n-skip="">{sum.name}</span>{" "}
                  {translate("{remaining} / {total} remaining across active connections", {
                    remaining: sum.remaining.toLocaleString(), total: sum.total.toLocaleString(),
                  })}
                </p>
              ))}
            </div>
            {reorder && (
              <div className="flex gap-1">
                <button type="button" disabled={index === 0} onClick={() => move(index, -1)}
                  aria-label={translate("Move {provider} up", { provider: providerName(group.provider) })}
                  className="inline-flex size-10 items-center justify-center rounded-md border border-border-subtle hover:bg-surface-2 disabled:opacity-40">
                  <span aria-hidden="true" className="material-symbols-outlined text-[18px]">arrow_upward</span>
                </button>
                <button type="button" disabled={index === groups.length - 1} onClick={() => move(index, 1)}
                  aria-label={translate("Move {provider} down", { provider: providerName(group.provider) })}
                  className="inline-flex size-10 items-center justify-center rounded-md border border-border-subtle hover:bg-surface-2 disabled:opacity-40">
                  <span aria-hidden="true" className="material-symbols-outlined text-[18px]">arrow_downward</span>
                </button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

function kiroMethodLabel(conn) {
  const m = conn.providerSpecificData?.authMethod;
  if (m && KIRO_METHOD_LABELS[m]) return KIRO_METHOD_LABELS[m];
  return conn.authType === "api_key" ? "API Key" : "OAuth";
}

function getConnectionSecondaryLabel(connection) {
  if (connection.name?.trim() && connection.email?.trim() && connection.name.trim() !== connection.email.trim()) {
    return connection.email.trim();
  }

  if (connection.name?.trim() && connection.displayName?.trim() && connection.name.trim() !== connection.displayName.trim()) {
    return connection.displayName.trim();
  }

  return null;
}

// Region is stored for builder-id/idc/api_key flows; social and imported flows
// omit it, so fall back to the region segment of the profileArn
// (arn:aws:codewhisperer:<region>:...).
function kiroRegion(conn) {
  const r = conn.providerSpecificData?.region;
  if (r) return r;
  const arn = conn.providerSpecificData?.profileArn;
  const seg = typeof arn === "string" ? arn.split(":")[3] : "";
  return seg || "";
}

const RESET_MESSAGES = {
  reset: "Codex reset confirmed.",
  no_credit: "The selected Codex reset credit is unavailable. Review the latest credits before trying again.",
  reset_in_progress: "A Codex reset is already in progress for this account.",
  connection_changed: "The Codex connection changed. Review the account before trying again.",
  codex_auth_required: "Re-authorize the Codex connection.",
  upstream_account_restricted: "Access restricted. Check account access with the provider.",
  unauthorized: "Sign in again to manage Codex reset credits.",
  forbidden: "Request denied. Open the dashboard at its original address.",
  uncertain: "Could not confirm the Codex reset. Check usage and credits before trying again.",
};

function codexResetDenial(status, result) {
  if (status === 401) return result?.code === "codex_auth_required" ? "codex_auth_required" : "unauthorized";
  if (status === 403) return result?.code === "upstream_account_restricted" ? result.code : "forbidden";
  if (status === 404) return "connection_changed";
  if (status === 409 && ["no_credit", "reset_in_progress", "connection_changed"].includes(result?.code)) {
    return result.code;
  }
  return null;
}

function codexResetOutcome(status, result) {
  if (status === 200 && result?.reset === true && result.code === "reset" && result.error == null
    && Number.isSafeInteger(result.windows_reset) && result.windows_reset >= 0
    && typeof result.redeemRequestId === "string" && result.redeemRequestId.trim()) return "reset";
  return codexResetDenial(status, result) || "uncertain";
}

function formatCreditDate(value) {
  if (!value) return "N/A";
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "N/A";
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatTimeRemaining(value, now) {
  if (!value) return "N/A";
  const diffMs = new Date(value).getTime() - now;
  if (!Number.isFinite(diffMs)) return "N/A";
  if (diffMs <= 0) return "Expired";
  return formatResetTime(value, now);
}

function creditStatus(credit, now) {
  return credit.status === "available" && Date.parse(credit.expiresAt) <= now ? "expired" : credit.status;
}

// Keep keyboard focus inside the existing modal when a failed selection
// replaces the confirmation footer. No trip back through a tooltip trigger.
function focusCreditNotice(element) {
  element?.focus();
}

export default function ProviderLimits() {
  const { copied, copy } = useCopyToClipboard();
  const providerFilter = quotaProviderFilter(useSearchParams());
  const [now, setNow] = useState(Date.now);
  const [snapshot, setSnapshot] = useState(null);
  const session = useRef(null);
  const settings = useQuotaSettings();
  const [storedOrder, saveOrder] = useQuotaPreference("quotaProviderOrder");
  const order = useMemo(() => storedOrder?.split(",").filter(id => USAGE_SUPPORTED_PROVIDERS.includes(id)) || [], [storedOrder]);
  const [mutation, setMutation] = useState(null);
  const [mutationError, setMutationError] = useState(null);
  const writing = useRef(false);
  const [resettingLimitId, setResettingLimitId] = useState(null);
  const [resetDialog, setResetDialog] = useState(null);
  const resetConfirmState = resetDialog?.confirm ? resetDialog : null;
  const resetCreditsState = resetDialog && !resetDialog.confirm ? resetDialog : null;
  const [resetNotices, setResetNotices] = useState({});
  const resetRequestRef = useRef(null);
  const creditReadRef = useRef(null);
  const [showEditModal, setShowEditModal] = useState(false);
  const [selectedConnection, setSelectedConnection] = useState(null);
  const [proxyPools, setProxyPools] = useState([]);
  const [accountFilter, setAccountFilter] = useState("all");
  const [quotaSortMode, setQuotaSortMode] = useState("default");
  const { hidden, unsaved, update: updateHidden, acceptPage } = useConnectionVisibility();
  const [hiddenMenuOpen, setHiddenMenuOpen] = useState(false);
  const hiddenButtonRef = useRef(null);
  const accountFilterRef = useRef(null);
  const [expiringFirst, setExpiringFirst] = useState(false);
  const [pageSelection, setPageSelection] = useState({ provider: providerFilter, number: 1 });
  const page = pageSelection.provider === providerFilter ? pageSelection.number : 1;
  const setPage = number => setPageSelection({ provider: providerFilter, number });
  const [pageSize, setPageSize] = useState(CONNECTIONS_PAGE_SIZE);
  const [customPageSizeInput, setCustomPageSizeInput] = useState(
    String(CONNECTIONS_PAGE_SIZE),
  );
  const query = useMemo(() => ({ provider: providerFilter, accountStatus: accountFilter, page, pageSize }),
    [providerFilter, accountFilter, page, pageSize]);
  const current = snapshot?.query === query ? snapshot : null;
  const connections = current?.connections || [];
  const quotaData = current?.quotaData || {};
  const connectionsLoading = !current || current.loading;
  const refreshingAll = current?.refreshing;
  const pagination = getSafePagination(current?.pagination, pageSize);
  const totals = getSafeTotals(current?.totals);
  const providerOptions = current?.providerOptions || snapshot?.providerOptions || [];

  useEffect(() => {
    // Wake at a known reset/expiry even with auto-refresh off. This only
    // updates local presentation and controls; it never polls or generates.
    let deadline = now + 30_000;
    const consider = time => { if (time > now && time < deadline) deadline = time; };
    for (const conn of current?.connections || []) {
      if (conn.pausedUntil) consider(Date.parse(conn.pausedUntil));
      const reading = current.quotaData[conn.id];
      if (!reading) continue;
      consider(reading.observedAt + REFRESH_INTERVAL_MS);
      if (reading.creditExpiresAt) consider(Date.parse(reading.creditExpiresAt));
      for (const row of reading.quotas || []) if (row.resetAt) consider(Date.parse(row.resetAt));
    }
    for (const credit of resetCreditsState?.data?.credits || []) {
      if (credit.status === "available") consider(Date.parse(credit.expiresAt));
    }
    const timer = setTimeout(() => setNow(Date.now()), Math.max(1, deadline - Date.now()));
    return () => clearTimeout(timer);
  }, [now, current, resetCreditsState]);

  useEffect(() => {
    const owner = createQuotaPage({ ...query, acceptPage, publish: state => {
      setNow(Date.now());
      setSnapshot({ query, ...state });
    } });
    session.current = owner;
    void owner.refresh("initial");
    return () => {
      owner.close();
      session.current = null;
    };
  }, [query, acceptPage]);

  function changeProvider(next) {
    startTransition(() => {
      window.history.replaceState(null, "", quotaFilterUrl(window.location.href, next));
      setPageSelection({ provider: next, number: 1 });
      setQuotaSortMode("default");
    });
  }

  function changeConnectionVisibility(next) {
    updateHidden(next);
    if (!next.size) setHiddenMenuOpen(false);
    // The action just taken removes its own button from the document.
    requestAnimationFrame(() => (hiddenButtonRef.current || accountFilterRef.current)?.focus());
  }

  function hideConnection(connection) {
    const next = new Map(hidden);
    next.set(connection.id, connectionVisibilityLabel(connection));
    session.current?.hide(connection.id);
    changeConnectionVisibility(next);
  }

  function showConnections(id) {
    const next = id ? new Map(hidden) : new Map();
    if (id) next.delete(id);
    changeConnectionVisibility(next);
    for (const connection of connections) {
      if (hidden.has(connection.id) && !next.has(connection.id)) {
        session.current?.load(connection, { reveal: true });
      }
    }
  }

  useEffect(() => () => {
    creditReadRef.current?.abort();
    resetRequestRef.current?.controller.abort();
  }, []);

  function closeResetDialog(event) {
    // close() queues a native event. A rapid reopen can already belong to
    // another account when the event for the previous dialog is delivered.
    if (event?.type === "close" && event.currentTarget.open) return;
    if (resetRequestRef.current) resetRequestRef.current.dismissed = true;
    creditReadRef.current?.abort();
    creditReadRef.current = null;
    setResetDialog(null);
  }

  async function handleViewCodexResetCredits(connection, notice = null) {
    const owner = session.current;
    if (!owner?.owns(connection) || getConnectionHoldStatus(connection)) return;
    creditReadRef.current?.abort();
    const read = new AbortController();
    creditReadRef.current = read;
    setResetDialog({ connection, notice, loading: true });
    const unavailable = "Unable to load Codex reset credits.";
    const signal = AbortSignal.any([read.signal, AbortSignal.timeout(30_000)]);
    try {
      const response = await fetch(`/api/usage/${encodeURIComponent(connection.id)}/codex-reset-credits`, {
        cache: "no-store", redirect: "error", signal,
      });
      const result = await response.json();
      signal.throwIfAborted();
      if (!owner.owns(connection)) {
        setResetDialog({ connection, error: RESET_MESSAGES.connection_changed });
        return;
      }
      if (response.status !== 200 || !Number.isSafeInteger(result?.availableCount) || result.availableCount < 0
        || !Array.isArray(result.credits) || !result.credits.every((credit) => typeof credit?.status === "string")) {
        const error = RESET_MESSAGES[codexResetDenial(response.status, result)] || unavailable;
        setResetDialog({ connection, notice, error });
        return;
      }
      result.credits.sort((a, b) => {
        const aTime = a.expiresAt ? Date.parse(a.expiresAt) : Number.POSITIVE_INFINITY;
        const bTime = b.expiresAt ? Date.parse(b.expiresAt) : Number.POSITIVE_INFINITY;
        return aTime - bTime;
      });
      const checkedAt = Date.now();
      const next = result.credits.find(credit => credit.status === "available" && Date.parse(credit.expiresAt) > checkedAt);
      owner.observeCreditList(connection, next ? result.availableCount : 0, next?.expiresAt);
      setNow(checkedAt);
      setResetDialog({ connection, notice, data: result });
    } catch {
      if (!read.signal.aborted) setResetDialog({ connection, notice, error: unavailable });
    }
  }

  async function handleResetCodexLimit() {
    const connection = resetConfirmState?.connection;
    if (connection?.provider !== "codex" || resetRequestRef.current) return;
    const owner = session.current;
    const quota = quotaData[connection.id];
    if (!owner?.owns(connection) || !canUseCodexCredit(connection, quota)
        || quota.resetCreditCount !== resetConfirmState.resetCreditCount) {
      setResetNotices(prev => ({ ...prev, [connection.id]: "connection_changed" }));
      setResetDialog(null);
      return;
    }

    // Acquire before awaiting or rendering: rapid confirmations share one spend.
    const request = { controller: new AbortController(), dismissed: false };
    resetRequestRef.current = request;
    const signal = AbortSignal.any([request.controller.signal, AbortSignal.timeout(30_000)]);
    const { id } = connection;
    setResettingLimitId(id);
    setResetNotices((prev) => ({ ...prev, [id]: null }));

    let outcome;
    try {
      const response = await fetch(`/api/usage/${encodeURIComponent(id)}/codex-reset-credits`, {
        method: "POST", redirect: "error", cache: "no-store", signal,
      });
      outcome = codexResetOutcome(response.status, await response.json());
      signal.throwIfAborted();
    } catch {
      // A lost or invalid receipt does not prove the credit was not consumed.
      outcome = "uncertain";
    }
    if (request.controller.signal.aborted) return;
    const current = owner.owns(connection);
    setResetNotices((prev) => ({ ...prev, [id]: current ? outcome : "connection_changed" }));
    if (!request.dismissed) {
      if (current && outcome === "no_credit") {
        // Keep one native dialog open. Closing the confirmation and opening
        // a second dialog briefly restored focus to the old trigger, whose
        // tooltip could consume Escape instead of dismissing the review.
        void handleViewCodexResetCredits(connection, RESET_MESSAGES.no_credit);
      } else setResetDialog(null);
    }
    if (current && (outcome === "reset" || outcome === "no_credit")) {
      owner.load(connection, { supersede: true });
    }
    resetRequestRef.current = null;
    setResettingLimitId(null);
  }

  async function changeAccounts(ids, updates, editing = false) {
    if (!ids.length || writing.current) return false;
    if (!updates && !confirm("Delete this connection?")) return false;
    writing.current = true;
    setMutation({ deleting: !updates && ids[0] });
    setMutationError(null);
    let succeeded = true;
    let index = 0;
    async function updateNext() {
      while (index < ids.length) {
        const id = ids[index++];
        try {
          const response = await fetch(`/api/providers/${encodeURIComponent(id)}`, {
            signal: AbortSignal.timeout(30000),
            redirect: "error",
            ...(updates ? {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(updates),
            } : { method: "DELETE" }),
          });
          if (!response.ok) succeeded = false;
        } catch {
          succeeded = false;
        }
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(4, ids.length) }, updateNext));
      if (!succeeded && editing) return false;
      if (!succeeded) setMutationError("Some account changes could not be confirmed. Check the account list.");
      // A write can settle after a page/filter change; reconcile only the
      // currently mounted query, including any newly moved-in accounts.
      await session.current?.refresh("reconcile", editing ? ids[0] : null);
      return succeeded;
    } finally {
      writing.current = false;
      setMutation(null);
    }
  }

  async function handleUpdateConnection(formData) {
    if (!selectedConnection?.id || !await changeAccounts([selectedConnection.id], formData, true)) return false;
    setShowEditModal(false);
    setSelectedConnection(null);
    return true;
  }

  useEffect(() => {
    let cancelled = false;
    fetch("/api/proxy-pools?isActive=true", { cache: "no-store" })
      .then((res) => res.json())
      .then((data) => {
        if (!cancelled && data?.proxyPools) {
          setProxyPools(data.proxyPools);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const sortedConnections = sortVisibleConnections(
    visibleConnections(connections, hidden), quotaData, expiringFirst, providerFilter, quotaSortMode, now, order,
  );
  const targets = getBulkQuotaTargets(sortedConnections, quotaData, now);
  const overview = sortedConnections.length > 1 ? getQuotaOverview(sortedConnections, quotaData, now, settings.visibility) : [];
  const hasVisibleConnections = sortedConnections.length > 0;
  const hiddenOnPage = connections.length - sortedConnections.length;
  const emptyState = getConnectionsEmptyMessage(totals, providerFilter, accountFilter);
  const connectionsPageSummary = getConnectionsPaginationSummary(pagination);
  const isCustomPageSize = !ACCOUNT_PAGE_SIZE_OPTIONS.includes(pageSize);
  const busy = Boolean(mutation || resettingLimitId || refreshingAll);

  function bulkSetActive(isActive) {
    // Re-evaluate deadlines at click time, not at the previous clock tick.
    const eligible = getBulkQuotaTargets(sortedConnections, quotaData);
    void changeAccounts(isActive ? eligible.enable : eligible.disable, { isActive });
  }

  return (
    <div className="quota-accounts space-y-5">
      {/* Filters precede actions and wrap within the available viewport. */}
      <div className="quota-toolbar workspace-toolbar flex min-w-0 flex-col gap-3">
        <div className="quota-toolbar-controls flex min-w-0 flex-wrap items-center gap-2">
          <select
            value={providerFilter}
            onChange={event => changeProvider(event.target.value)}
            aria-label="Filter quota providers"
            title="Filter quota providers"
            className="min-h-10 max-w-full rounded-lg border border-border-subtle bg-surface px-3 text-xs text-text-main outline-none hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-primary/30"
          >
            <option value="all">All providers</option>
            {providerFilter !== "all" && !providerOptions.includes(providerFilter) && (
              <option value={providerFilter}>{providerName(providerFilter)}</option>
            )}
            {providerOptions.map(id => <option key={id} value={id}>{providerName(id)}</option>)}
          </select>
          <select
            ref={accountFilterRef}
            value={accountFilter}
            onChange={(event) => {
              const nextValue = event.target.value;
              setPage(1);
              setAccountFilter(nextValue);
            }}
            className="min-h-10 max-w-full rounded-lg border border-border-subtle bg-surface px-3 text-xs text-text-main outline-none transition-colors hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-primary/30"
            aria-label="Filter accounts by status"
          >
            {ACCOUNT_FILTER_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>

          {providerFilter === "codex" && (
            <select
              value={quotaSortMode}
              onChange={(event) => {
                setQuotaSortMode(event.target.value);
                setExpiringFirst(false);
              }}
              className="min-h-10 max-w-full rounded-lg border border-border-subtle bg-surface px-3 text-xs text-text-main outline-none transition-colors hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-primary/30"
              aria-label="Sort Codex quotas by remaining"
            >
              {QUOTA_SORT_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => {
              setExpiringFirst((prev) => !prev);
              setQuotaSortMode("default");
            }}
            aria-pressed={expiringFirst}
            className={`flex min-h-10 shrink-0 items-center gap-1 rounded-lg border px-2 text-xs transition-colors ${expiringFirst ? "border-amber-500/40 bg-amber-500/10 text-amber-500" : "border-black/10 text-text-primary hover:bg-black/5 dark:border-white/10 dark:hover:bg-white/5"}`}
            title="Sort accounts by earliest quota reset time"
          >
            <span className="material-symbols-outlined text-[14px]">
              hourglass_top
            </span>
            <span className="inline">Expiring first</span>
          </button>

          {/* Bulk: disable depleted */}
          <button
            type="button"
            onClick={() => bulkSetActive(false)}
            disabled={busy || !targets.disable.length}
            className="flex min-h-10 shrink-0 items-center gap-1 rounded-lg border border-red-500/30 px-2 text-xs text-red-700 transition-colors hover:bg-red-500/10 disabled:opacity-50 dark:text-red-300"
            title="Turn off accounts on this page with 5% or less remaining"
          >
            <span className="material-symbols-outlined text-[14px]">block</span>
            <span className="inline">Turn off Empty</span>
            <span className="tabular-nums">({targets.disable.length})</span>
          </button>

          {/* Bulk: enable available */}
          <button
            type="button"
            onClick={() => bulkSetActive(true)}
            disabled={busy || !targets.enable.length}
            className="flex min-h-10 shrink-0 items-center gap-1 rounded-lg border border-emerald-500/30 px-2 text-xs text-emerald-700 transition-colors hover:bg-emerald-500/10 disabled:opacity-50 dark:text-emerald-300"
            title="Turn on accounts on this page with more than 5% remaining"
          >
            <span className="material-symbols-outlined text-[14px]">
              check_circle
            </span>
            <span className="inline">Turn on Available</span>
            <span className="tabular-nums">({targets.enable.length})</span>
          </button>

          <AutoRefresh session={session} />
          <button
            type="button"
            onClick={() => session.current?.refresh("manual")}
            disabled={refreshingAll || connectionsLoading || Boolean(mutation)}
            aria-label="Refresh all"
            className="flex min-h-10 shrink-0 items-center gap-1 rounded-lg border border-black/10 px-2 text-xs text-text-primary transition-colors hover:bg-black/5 dark:border-white/10 dark:hover:bg-white/5 disabled:opacity-50"
            title="Refresh all"
          >
            <span
              aria-hidden="true"
              className={`material-symbols-outlined text-[18px] ${refreshingAll ? "motion-safe:animate-spin" : ""}`}
            >
              refresh
            </span>
          </button>
        </div>

        {overview.length > 0 && (
          <ProviderOverview groups={overview} order={order} saveOrder={saveOrder} now={now}
            reorder={providerFilter === "all" && !expiringFirst && overview.length > 1} />
        )}
        {!current?.error && hidden.size > 0 && (
          <div className="min-w-0 border-t border-border-subtle pt-2">
            <div className="flex flex-wrap items-center justify-between gap-x-3">
              <button
                ref={hiddenButtonRef}
                type="button"
                aria-expanded={hiddenMenuOpen}
                onClick={() => setHiddenMenuOpen((open) => !open)}
                className="flex min-h-11 max-w-full items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-text-main hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-primary sm:min-h-9"
              >
                <span aria-hidden="true" className="material-symbols-outlined text-[17px] text-text-muted">visibility_off</span>
                <span>Hidden connections</span>
                <span className="tabular-nums">({hidden.size})</span>
                <span aria-hidden="true" className="material-symbols-outlined text-[16px]">
                  {hiddenMenuOpen ? "expand_less" : "expand_more"}
                </span>
              </button>
              <button
                type="button"
                onClick={() => showConnections()}
                className="min-h-11 rounded-lg px-2 text-xs font-medium text-primary hover:bg-primary/5 focus-visible:outline-2 focus-visible:outline-primary sm:min-h-9"
              >
                Show all connections
              </button>
            </div>
            {hiddenMenuOpen && (
              <div className="min-w-0 px-2 pb-1">
                <p className="mb-2 text-xs text-text-muted">
                  Hidden only in this browser. Routing and auto-ping are unchanged.
                </p>
                <ul className="max-h-64 divide-y divide-border-subtle overflow-y-auto">
                  {[...hidden].map(([id, label]) => label && (
                    <li key={id}>
                      <button
                        type="button"
                        onClick={() => showConnections(id)}
                        className="flex min-h-11 w-full items-center gap-2 rounded-lg px-2 py-1 text-left text-xs text-text-main hover:bg-surface-2 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary sm:min-h-9"
                      >
                        <span aria-hidden="true" className="material-symbols-outlined shrink-0 text-[17px] text-primary">visibility</span>
                        <span className="sr-only">Show connection</span>
                        <span data-i18n-skip="" className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
        {unsaved && (
          <p role="status" className="text-xs text-text-muted">
            Browser storage is unavailable. Visibility changes will last until you leave this page.
          </p>
        )}
      </div>

      {settings.error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-text-main">
          <span>{settings.error}</span>
          <button type="button" className="min-h-10 rounded-lg px-2 font-medium text-primary hover:bg-surface-2" onClick={settings.reload}>
            Reload quota settings
          </button>
        </div>
      )}
      {mutationError && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{mutationError}</p>}
      {current?.error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{current.error}</p>}
      {connectionsLoading && <p role="status" className="text-sm text-text-muted">Loading accounts...</p>}
      {!connectionsLoading && !current?.error && !hasVisibleConnections && (
        <Card padding="lg">
          <div role="status" className="text-center py-6">
            <span aria-hidden="true" className="material-symbols-outlined text-[40px] text-text-muted">
              {hiddenOnPage ? "visibility_off" : emptyState.icon}
            </span>
            {hiddenOnPage ? (
              <p className="mt-2 text-sm text-text-main">All connections on this page are hidden.</p>
            ) : (
              <>
                <h3 className="mt-4 text-lg font-semibold text-text-primary">{emptyState.title}</h3>
                <p className="mt-2 text-sm text-text-muted max-w-md mx-auto">{emptyState.description}</p>
              </>
            )}
          </div>
        </Card>
      )}

      {/* Provider cards: 2 columns, compact */}
      {(expiringFirst || (providerFilter === "codex" && quotaSortMode !== "default")) && pagination.totalPages > 1 && (
        <p className="text-xs text-text-muted">Quota sorting applies to the current page.</p>
      )}

      <div className="quota-account-grid grid min-w-0 grid-cols-1 items-start gap-4 xl:grid-cols-2">
        {sortedConnections.map((conn) => {
          const quota = quotaData[conn.id];
          const isLoading = quota?.loading;
          const error = quota?.error;
          const paused = isConnectionPaused(conn, now);
          const pingEnabled = settings.pingEnabled(conn);

          // Use table layout for all providers
          const isInactive = conn.isActive === false;
          const held = !!(getConnectionHoldStatus(conn) || quota?.hold);
          const isCodex = conn.provider === "codex";
          const resetCreditCount = quota?.creditExpiresAt && Date.parse(quota.creditExpiresAt) <= now
            ? null : quota?.resetCreditCount;
          const resetUnavailable = resetCreditCount == null ? "Codex reset credit count unavailable" : "No Codex reset credits available";
          const resetNotice = isCodex && resetNotices[conn.id];
          const isResettingLimit = resettingLimitId === conn.id;
          const rowBusy = Boolean(mutation || isResettingLimit);
          const rawQuotas = quota?.quotas || [];
          const visibleQuotas = filterQuotasByVisibility(conn.provider, rawQuotas, settings.visibility, conn.id);
          const hiddenQuotaRows = getHiddenQuotaRows(conn.provider, rawQuotas, settings.visibility, conn.id);

          return (
            <Card
              key={conn.id}
              padding="none"
              className={`quota-account-card min-w-0 overflow-hidden ${isInactive ? "opacity-60" : ""}`}
            >
              <div className="border-b border-border-subtle px-4 py-4">
                <div className="quota-account-heading flex min-w-0 flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="w-8 h-8 shrink-0 rounded-md flex items-center justify-center overflow-hidden">
                      <ProviderIcon
                        src={`/providers/${conn.provider}.png`}
                        alt={conn.provider}
                        size={32}
                        className="object-contain"
                        fallbackText={
                          conn.provider?.slice(0, 2).toUpperCase() || "PR"
                        }
                      />
                    </div>
                    <div className="min-w-0">
                      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
                        <h3 data-i18n-skip="" className="text-sm font-semibold text-text-main [overflow-wrap:anywhere]">{providerName(conn.provider)}</h3>
                        {quota?.plan && quota.plan !== providerName(conn.provider) && (
                          <span data-i18n-skip="" className="max-w-full text-xs font-medium capitalize text-text-muted [overflow-wrap:anywhere]">{quota.plan}</span>
                        )}
                        {isInactive && <span className="text-xs font-medium text-text-muted">Turned off</span>}
                        {quota?.quotaRestricted && <span className="text-xs font-medium text-amber-800 dark:text-amber-300">Unavailable</span>}
                      </div>
                      {paused && (
                        <p className="text-xs font-medium text-amber-800 dark:text-amber-300">
                          <span>Paused until</span>{" "}
                          <time dateTime={conn.pausedUntil}>{formatCreditDate(conn.pausedUntil)}</time>
                        </p>
                      )}
                      {getConnectionLabel(conn) ? (
                        <p data-i18n-skip="" className="text-xs text-text-muted">
                          {getConnectionLabel(conn)}
                        </p>
                      ) : null}
                      {getConnectionSecondaryLabel(conn) ? (
                        <p data-i18n-skip="" className="text-[11px] text-text-muted">
                          {getConnectionSecondaryLabel(conn)}
                        </p>
                      ) : null}
                      {conn.provider === "kiro" && (
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          <span className="rounded-full bg-brand-500/10 px-2 py-0.5 text-[10px] font-semibold text-brand-600 dark:text-brand-300">
                            {kiroMethodLabel(conn)}
                          </span>
                          {kiroRegion(conn) && (
                            <span className="rounded-full bg-blue-500/10 px-2 py-0.5 text-[10px] font-semibold text-blue-600 dark:text-blue-400">
                              {kiroRegion(conn)}
                            </span>
                          )}
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                              isInactive
                                ? "bg-surface-2 text-text-muted"
                                : conn.testStatus === "active" || conn.testStatus === "success"
                                  ? "bg-green-500/10 text-green-600 dark:text-green-400"
                                  : conn.testStatus === "error" || conn.testStatus === "expired" || conn.testStatus === "unavailable"
                                    ? "bg-red-500/10 text-red-600 dark:text-red-400"
                                    : "bg-surface-2 text-text-muted"
                            }`}
                          >
                            {isInactive ? "disabled" : conn.testStatus || "unknown"}
                          </span>
                          {conn.providerSpecificData?.profileArn && (
                            <button
                              type="button"
                              onClick={() => copy(conn.providerSpecificData.profileArn, conn.id)}
                              title={conn.providerSpecificData.profileArn}
                              className="inline-flex max-w-full items-center gap-1 rounded-full border border-border-subtle px-2 py-0.5 text-[10px] text-text-muted transition-colors hover:text-primary"
                            >
                              <span className="material-symbols-outlined text-[12px]">
                                {copied === conn.id ? "check" : "content_copy"}
                              </span>
                              <code className="truncate font-mono">
                                {conn.providerSpecificData.profileArn}
                              </code>
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  <div className="quota-account-actions flex max-w-full shrink-0 flex-wrap items-center gap-1">
                    {isCodex && (
                      <>
                        <button
                          type="button"
                          onClick={() => setResetDialog({ connection: conn, resetCreditCount, confirm: true })}
                          disabled={!canUseCodexCredit(conn, quota, now) || rowBusy || Boolean(resettingLimitId)}
                          title={resetCreditCount > 0 ? `Use one Codex reset credit. Available: ${resetCreditCount}` : resetUnavailable}
                          aria-label={resetCreditCount > 0 ? `Use one Codex reset credit. ${resetCreditCount} available.` : resetUnavailable}
                          className={`flex h-8 min-w-10 items-center justify-center gap-1 rounded-lg border px-2 text-[11px] font-medium tabular-nums transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary/60 disabled:cursor-not-allowed disabled:opacity-60 ${
                            resetCreditCount > 0
                              ? "border-primary/30 bg-primary/5 text-primary hover:bg-primary/10"
                              : "border-black/10 bg-black/[0.02] text-text-muted dark:border-white/10 dark:hover:bg-white/[0.03]"
                          }`}
                        >
                          <span className={`material-symbols-outlined text-[15px] ${isResettingLimit ? "animate-spin" : ""}`}>
                            {isResettingLimit ? "progress_activity" : "restart_alt"}
                          </span>
                          <span>{resetCreditCount ?? "—"}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleViewCodexResetCredits(conn)}
                          disabled={held || isLoading || rowBusy}
                          title="View Codex reset credit expiry"
                          aria-label="View Codex reset credit expiry"
                          className="flex size-9 items-center justify-center rounded-lg border border-black/10 text-text-muted transition-colors hover:bg-black/5 hover:text-primary disabled:cursor-not-allowed disabled:opacity-50 dark:border-white/10 dark:hover:bg-white/5"
                        >
                          <span className="material-symbols-outlined text-[17px]">schedule</span>
                        </button>
                      </>
                    )}
                    {(isCodex || conn.provider === "claude") && conn.authType === "oauth" && (
                      <Tooltip text={AUTO_PING_TOOLTIP}>
                        <button
                          type="button"
                          onClick={() => settings.setPing(conn, !pingEnabled, () => session.current?.canEnablePing(conn))}
                          aria-label="Toggle auto-ping"
                          aria-pressed={pingEnabled}
                          disabled={settings.busy || rowBusy || (!pingEnabled && !canEnableQuotaPing(conn, quota, now))}
                          className={`flex h-8 w-8 items-center justify-center rounded-lg transition-colors hover:bg-black/5 disabled:opacity-50 dark:hover:bg-white/5 ${pingEnabled ? "text-primary" : "text-text-muted"}`}
                        >
                          <span className="material-symbols-outlined text-[18px]">bolt</span>
                        </button>
                      </Tooltip>
                    )}
                    <Tooltip text="Refresh quota">
                      <button
                        type="button"
                        onClick={() => session.current?.load(conn)}
                        disabled={held || isLoading || rowBusy}
                        aria-label="Refresh quota"
                        className="flex size-9 items-center justify-center rounded-lg hover:bg-black/5 dark:hover:bg-white/5 transition-colors disabled:opacity-50"
                      >
                        <span
                          className={`material-symbols-outlined text-[18px] text-text-muted ${isLoading ? "animate-spin" : ""}`}
                        >
                          refresh
                        </span>
                      </button>
                    </Tooltip>
                    <Tooltip text="Hide from quota tracker">
                      <button
                        type="button"
                        onClick={() => hideConnection(conn)}
                        disabled={rowBusy}
                        className="flex size-9 items-center justify-center rounded-lg text-text-muted transition-colors hover:bg-surface-2 hover:text-primary focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
                      >
                        <span aria-hidden="true" className="material-symbols-outlined text-[18px]">visibility_off</span>
                        <span className="sr-only">Hide connection</span>
                        <span data-i18n-skip="" className="sr-only">{connectionVisibilityLabel(conn)}</span>
                      </button>
                    </Tooltip>
                    <Tooltip text="Edit connection">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedConnection(conn);
                          setShowEditModal(true);
                        }}
                        disabled={rowBusy}
                        aria-label="Edit connection"
                        className="flex size-9 items-center justify-center rounded-lg hover:bg-black/5 dark:hover:bg-white/5 text-text-muted hover:text-primary transition-colors disabled:opacity-50"
                      >
                        <span className="material-symbols-outlined text-[18px]">
                          edit
                        </span>
                      </button>
                    </Tooltip>
                    <Tooltip text="Delete connection">
                      <button
                        type="button"
                        onClick={() => changeAccounts([conn.id], null)}
                        disabled={rowBusy}
                        aria-label="Delete connection"
                        className="flex size-9 items-center justify-center rounded-lg hover:bg-red-500/10 text-red-500 transition-colors disabled:opacity-50"
                      >
                        <span
                          className={`material-symbols-outlined text-[18px] ${mutation?.deleting === conn.id ? "motion-safe:animate-pulse" : ""}`}
                        >
                          delete
                        </span>
                      </button>
                    </Tooltip>
                    <div
                      className="inline-flex items-center pl-0.5"
                      title={
                        (conn.isActive ?? true)
                          ? "Disable connection"
                          : "Enable connection"
                      }
                    >
                      <Toggle
                        size="sm"
                        checked={conn.isActive ?? true}
                        disabled={rowBusy || (isInactive && (held || paused))}
                        aria-label={(conn.isActive ?? true) ? "Disable connection" : "Enable connection"}
                        onChange={isActive => changeAccounts([conn.id], { isActive })}
                      />
                    </div>
                  </div>
                </div>
              </div>

              <div className="min-w-0 px-3 py-3">
                {resetNotice && (
                  <p
                    role={resetNotice === "reset" ? "status" : "alert"}
                    className={`mb-2 rounded-lg px-3 py-2 text-xs ${resetNotice === "reset" ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300" : "bg-amber-500/10 text-amber-800 dark:text-amber-300"}`}
                  >
                    {RESET_MESSAGES[resetNotice]}
                  </p>
                )}
                {isLoading && !quota.quotas && (
                  <p className="py-4 text-center text-xs text-text-muted">Loading quota...</p>
                )}
                {error && <p role="alert" className="px-1 py-2 text-xs text-red-700 dark:text-red-300">{error}</p>}
                {quota?.message && <p className="px-1 py-2 text-xs leading-relaxed text-text-muted">{quota.message}</p>}
                {quota?.observedAt && !isLoading && now - quota.observedAt >= REFRESH_INTERVAL_MS && (
                  <p className="px-1 py-1 text-xs text-text-muted">
                    <span>Last checked</span>{" "}<time dateTime={new Date(quota.observedAt).toISOString()}>{formatCreditDate(quota.observedAt)}</time>
                  </p>
                )}
                <QuotaTable
                  provider={conn.provider}
                  quotas={visibleQuotas}
                  now={now}
                  activity={quota?.activity}
                  saving={settings.busy}
                  onHideQuota={row => settings.setHidden(conn, row, true)}
                />
                {hiddenQuotaRows.length > 0 && (
                  <div className="mt-2 flex min-w-0 items-center gap-1 border-t border-black/5 pt-2 text-[10px] text-text-muted dark:border-white/5">
                    <span className="material-symbols-outlined shrink-0 text-[14px]">
                      visibility_off
                    </span>
                    <span className="shrink-0">Hidden:</span>
                    <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto whitespace-nowrap pb-2">
                      {hiddenQuotaRows.map((quotaRow) => (
                        <button
                          key={getQuotaVisibilityKey(quotaRow)}
                          type="button"
                          disabled={settings.busy}
                          onClick={() => settings.setHidden(conn, quotaRow, false)}
                          className="min-h-9 shrink-0 rounded-md border border-border-subtle px-2 text-xs hover:bg-surface-2 disabled:opacity-50"
                          title="Show this quota row"
                        >
                          {quotaRow.name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </Card>
          );
        })}
      </div>

      {!connectionsLoading && !current?.error && totals.eligibleConnections > 0 && (
        <div className="quota-pagination rounded-xl border border-border-subtle bg-surface px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-text-muted">
              {connectionsPageSummary}
              {hiddenOnPage > 0 && <> · {hiddenOnPage} <span>hidden on this page</span></>}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={isCustomPageSize ? "custom" : String(pageSize)}
                onChange={(event) => {
                  const nextValue = event.target.value;
                  if (nextValue === "custom") return;
                  const nextPageSize = Number.parseInt(nextValue, 10);
                  if (Number.isFinite(nextPageSize)) {
                    setPage(1);
                    setPageSize(nextPageSize);
                    setCustomPageSizeInput(String(nextPageSize));
                  }
                }}
                className="min-h-10 max-w-full rounded-lg border border-border-subtle bg-surface px-3 text-xs text-text-main outline-none transition-colors hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-primary/30"
                aria-label="Accounts per page"
              >
                {ACCOUNT_PAGE_SIZE_OPTIONS.map((option) => (
                  <option key={option} value={String(option)}>
                    {option} / page
                  </option>
                ))}
                <option value="custom">Custom</option>
              </select>
              <input
                type="number"
                min="1"
                max={String(ACCOUNT_PAGE_SIZE_MAX)}
                inputMode="numeric"
                value={customPageSizeInput}
                onChange={(event) => setCustomPageSizeInput(event.target.value)}
                onBlur={() => {
                  const parsedValue = Number.parseInt(customPageSizeInput, 10);
                  if (!Number.isFinite(parsedValue)) {
                    setCustomPageSizeInput(String(pageSize));
                    return;
                  }
                  const nextPageSize = Math.min(ACCOUNT_PAGE_SIZE_MAX, Math.max(1, parsedValue));
                  setPage(1);
                  setPageSize(nextPageSize);
                  setCustomPageSizeInput(String(nextPageSize));
                }}
                onKeyDown={(event) => {
                  if (event.key !== "Enter") return;
                  const parsedValue = Number.parseInt(customPageSizeInput, 10);
                  if (!Number.isFinite(parsedValue)) {
                    setCustomPageSizeInput(String(pageSize));
                    return;
                  }
                  const nextPageSize = Math.min(ACCOUNT_PAGE_SIZE_MAX, Math.max(1, parsedValue));
                  setPage(1);
                  setPageSize(nextPageSize);
                  setCustomPageSizeInput(String(nextPageSize));
                }}
                className="h-8 w-20 rounded-lg border border-black/10 bg-black/[0.02] px-2 text-xs text-text-primary outline-none transition-colors hover:bg-black/5 dark:border-white/10 dark:bg-white/[0.03] dark:hover:bg-white/10"
                aria-label="Custom accounts per page"
                placeholder="Custom"
              />
              <span className="text-xs text-text-muted">Page {pagination.page} / {pagination.totalPages}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPage(1)}
                disabled={
                  pagination.page <= 1 || connectionsLoading
                }
                className="flex h-8 items-center rounded-lg border border-black/10 px-3 text-xs text-text-primary transition-colors hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:border-white/10 dark:hover:bg-white/5"
              >
                First Page
              </button>
              <button
                type="button"
                onClick={() =>
                  setPage(Math.max(1, pagination.page - 1))
                }
                disabled={
                  pagination.page <= 1 || connectionsLoading
                }
                className="flex size-9 items-center justify-center rounded-lg border border-black/10 text-text-primary transition-colors hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:border-white/10 dark:hover:bg-white/5"
                aria-label="Previous accounts page"
              >
                <span className="material-symbols-outlined text-[16px]">
                  chevron_left
                </span>
              </button>
              <button
                type="button"
                onClick={() =>
                  setPage(Math.min(pagination.totalPages, pagination.page + 1))
                }
                disabled={
                  pagination.page >= pagination.totalPages || connectionsLoading
                }
                className="flex size-9 items-center justify-center rounded-lg border border-black/10 text-text-primary transition-colors hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:border-white/10 dark:hover:bg-white/5"
                aria-label="Next accounts page"
              >
                <span className="material-symbols-outlined text-[16px]">
                  chevron_right
                </span>
              </button>
              <button
                type="button"
                onClick={() => setPage(pagination.totalPages)}
                disabled={
                  pagination.page >= pagination.totalPages || connectionsLoading
                }
                className="flex h-8 items-center rounded-lg border border-black/10 px-3 text-xs text-text-primary transition-colors hover:bg-black/5 disabled:cursor-not-allowed disabled:opacity-40 dark:border-white/10 dark:hover:bg-white/5"
              >
                Last Page
              </button>
            </div>
          </div>
        </div>

      )}
      <Modal
        isOpen={Boolean(resetDialog)}
        onClose={closeResetDialog}
        title={resetConfirmState ? "Reset Codex limit?" : "Codex Reset Credit Expiry"}
        size={resetConfirmState ? "sm" : "xl"}
        footer={resetConfirmState && (
          <>
            <Button variant="ghost" onClick={closeResetDialog} disabled={Boolean(resettingLimitId)}>Cancel</Button>
            <Button variant="danger" onClick={handleResetCodexLimit} loading={Boolean(resettingLimitId)}>Reset limit</Button>
          </>
        )}
      >
        {resetConfirmState && (
          <p className="text-text-muted">
            <strong data-i18n-skip="" className="mb-2 block text-text-main [overflow-wrap:anywhere]">
              {getConnectionLabel(resetConfirmState.connection) || "Codex account"}
            </strong>
            <span>Use the eligible Codex reset credit that expires first. This cannot be undone.</span>
            <span className="mt-2 block text-sm"><span>Available credits:</span> {resetConfirmState.resetCreditCount}</span>
          </p>
        )}
        {resetCreditsState && (
          <div className="min-w-0 space-y-3">
            <p data-i18n-skip="" className="text-sm font-medium text-text-main [overflow-wrap:anywhere]">
              {getConnectionLabel(resetCreditsState.connection) || "Codex account"}
            </p>
            {resetCreditsState.notice && (
              <p ref={focusCreditNotice} tabIndex={-1} role="alert" className="rounded-lg bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">
                {resetCreditsState.notice}
              </p>
            )}
            {resetCreditsState.loading ? (
              <div role="status" className="flex items-center justify-center gap-2 py-10 text-sm text-text-muted">
                <span aria-hidden="true" className="material-symbols-outlined animate-spin text-[20px]">progress_activity</span>
                Loading reset credits...
              </div>
            ) : resetCreditsState.error ? (
              <div role="alert" className="rounded-xl border border-red-500/20 bg-red-500/10 px-3 py-2 text-sm text-red-600 dark:text-red-300">
                {resetCreditsState.error}
              </div>
            ) : (
              <>
                <p className="text-sm text-text-muted"><span>Available credits:</span> {Math.min(
                  resetCreditsState.data.availableCount,
                  resetCreditsState.data.credits.reduce((count, credit) => count + Number(creditStatus(credit, now) === "available"), 0),
                )}</p>
                {resetCreditsState.data.credits.length ? (
                  <ul className="divide-y divide-border-subtle">
                    {resetCreditsState.data.credits.map((credit, index) => (
                      <li key={index} className="grid grid-cols-2 gap-3 py-3 text-xs sm:grid-cols-4">
                        <div><span className="block text-text-muted">Status</span><span className="capitalize">{creditStatus(credit, now)}</span></div>
                        <div><span className="block text-text-muted">Remaining</span>{formatTimeRemaining(credit.expiresAt, now)}</div>
                        <div><span className="block text-text-muted">Granted At</span>{formatCreditDate(credit.grantedAt)}</div>
                        <div><span className="block text-text-muted">Expires At</span>{formatCreditDate(credit.expiresAt)}</div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="py-6 text-center text-sm text-text-muted">No reset credit details returned for this account.</p>
                )}
              </>
            )}
          </div>
        )}
      </Modal>

      <EditConnectionModal
        isOpen={showEditModal}
        connection={selectedConnection}
        proxyPools={proxyPools}
        onSave={handleUpdateConnection}
        onClose={() => {
          setShowEditModal(false);
          setSelectedConnection(null);
        }}
      />
    </div>
  );
}
