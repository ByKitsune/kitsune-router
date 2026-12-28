"use client";

import { memo, useState, useEffect, useRef, useId } from "react";
import PropTypes from "prop-types";
import { Badge, Button, Toggle, Tooltip } from "@/shared/components";
import { getStatusLabel, getStatusVariant } from "@/shared/utils/connectionStatus";
import { adminErrorMessage } from "@/shared/utils/adminError.js";
import { connectionDiagnostic, connectionHold, connectionName, connectionPlan, recordedErrorCode } from "../connectionView.js";
import { watchConnectionClock } from "./CooldownTimer";

const timeFormat = new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "medium" });

function ConnectionStatus({ connection, hold }) {
  const [snapshot, setSnapshot] = useState(null);
  useEffect(() => watchConnectionClock(connection, next => {
    setSnapshot(next.paused || next.remaining || next.status !== connection.testStatus ? { connection, ...next } : null);
  }), [connection]);
  const clock = snapshot?.connection === connection ? snapshot : null;
  const disabled = connection.isActive === false;
  const status = hold ?? clock?.status ?? connection.testStatus;
  const paused = clock?.paused && connection.pausedUntil;
  const policyReason = typeof connection.providerAccessFailure === "string" && connection.providerAccessFailure;
  return (
    <>
      {(!paused || disabled || getStatusVariant(true, status) === "error") && (
        <Badge variant={getStatusVariant(!!hold || !disabled, status)} size="sm" dot>
          {disabled && !hold ? "disabled" : getStatusLabel(status)}
        </Badge>
      )}
      {paused && (
        <Badge variant="warning" size="sm" className="flex-wrap">
          Paused until <time dateTime={connection.pausedUntil}>{timeFormat.format(Date.parse(connection.pausedUntil))}</time>
          <span aria-hidden="true" className="font-mono tabular-nums">{clock.pauseRemaining}</span>
        </Badge>
      )}
      {!disabled && !hold && clock?.remaining && (
        <span className="text-xs tabular-nums text-amber-700 dark:text-amber-400">
          Cooldown <time dateTime={new Date(clock.deadline).toISOString()}>{timeFormat.format(clock.deadline)}</time>
          <span aria-hidden="true" className="ml-1 font-mono">{clock.remaining}</span>
        </span>
      )}
      {hold && (
        <span className="max-w-full text-xs text-red-700 dark:text-red-300">
          {policyReason === "VALIDATION_REQUIRED" ? "Complete verification with the provider before reconnecting."
            : hold === "needs_reauth" ? "Reconnect with a new credential."
              : policyReason === "SECURITY_POLICY_VIOLATED" ? "Access blocked by a security policy. Contact the provider."
                : policyReason && policyReason.includes("TOS_VIOLATION") ? "Terms restriction. Contact the provider to request a review."
                  : "Access restricted. Check account access with the provider."}
        </span>
      )}
    </>
  );
}

ConnectionStatus.propTypes = { connection: PropTypes.object.isRequired, hold: PropTypes.string };

function ConnectionRow({
  connection, proxyPools, isOAuth, isFirst, isLast, index, onMoveUp, onMoveDown, onToggleActive,
  onUpdateProxy, onEdit, onDelete, oneByOneStatus = null, autoPingOn = null, onAutoPingToggle = null,
  serviceRetired = false, blockActivation = false, blockAutoPing = false,
}) {
  const [showProxyDropdown, setShowProxyDropdown] = useState(false);
  const [pending, setPending] = useState(null);
  const nameId = useId();
  const proxyButton = useRef(null);
  const restoreFocus = useRef(null);
  useEffect(() => {
    if (pending || !restoreFocus.current) return;
    const trigger = restoreFocus.current;
    restoreFocus.current = null;
    if (trigger.isConnected && document.activeElement === document.body) {
      (trigger.matches(":disabled") ? trigger.closest('[role="group"]') : trigger)?.focus();
    }
  }, [pending]);
  const hold = connectionHold(connection, oneByOneStatus);
  const diagnostic = connectionDiagnostic(connection, hold);
  const errorCode = recordedErrorCode(connection);
  const plan = connectionPlan(connection);
  const boundProxyPoolId = connection.providerSpecificData?.proxyPoolId || null;
  const boundProxyPool = boundProxyPoolId ? proxyPools?.find(pool => pool.id === boundProxyPoolId) : null;
  const hasLegacyProxy = connection.providerSpecificData?.connectionProxyEnabled === true && !!connection.providerSpecificData?.connectionProxyUrl;
  const hasAnyProxy = !!boundProxyPoolId || hasLegacyProxy;
  const proxyDisplayText = boundProxyPool
    ? `Pool: ${boundProxyPool.name}`
    : boundProxyPoolId ? `Pool: ${boundProxyPoolId} (inactive/missing)` : "Legacy proxy";
  const autoPingTooltip = "Send a small request after reset. This consumes quota and does not guarantee a new session.";

  let maskedProxyUrl = "";
  const rawProxyUrl = boundProxyPoolId ? boundProxyPool?.proxyUrl : connection.providerSpecificData?.connectionProxyUrl;
  if (rawProxyUrl) {
    try {
      const parsed = new URL(rawProxyUrl.includes("://") ? rawProxyUrl : `http://${rawProxyUrl}`);
      if (parsed.host) maskedProxyUrl = `${parsed.protocol}//${parsed.host}`;
    } catch { /* Never echo invalid or credential-bearing proxy input. */ }
  }
  const noProxyText = boundProxyPoolId ? boundProxyPool?.noProxy : connection.providerSpecificData?.connectionNoProxy;
  const proxyBadgeVariant = !boundProxyPoolId ? "default" : boundProxyPool?.isActive ? "success" : "error";

  const handleSelectProxy = async (poolId) => {
    setShowProxyDropdown(false);
    proxyButton.current?.focus();
    if (poolId === boundProxyPoolId) return;
    restoreFocus.current = proxyButton.current;
    setPending("proxy");
    try {
      await onUpdateProxy(connection.id, poolId);
    } finally {
      setPending(null);
    }
  };

  const handleToggle = async (value) => {
    restoreFocus.current = document.activeElement;
    setPending("active");
    try {
      await onToggleActive(connection.id, value);
    } finally {
      setPending(null);
    }
  };

  const rowAuthType = connection.authType || (isOAuth ? "oauth" : "apikey");
  const isOAuthConnection = rowAuthType === "oauth";
  const isCookieConnection = rowAuthType === "cookie";
  const authIcon = isCookieConnection ? "cookie" : isOAuthConnection ? "lock" : "key";
  const authLabel = isOAuthConnection ? "OAuth" : isCookieConnection ? "Cookie" : "API Key";
  const displayName = connectionName(connection)
    || (isOAuthConnection ? "OAuth Account" : isCookieConnection ? "Cookie Account" : "API Key");
  const lastRefresh = isOAuthConnection && typeof connection.lastRefreshAt === "string" && Date.parse(connection.lastRefreshAt);
  const secondaryDisplayName = connection.name?.trim() && connection.email?.trim() && connection.name.trim() !== connection.email.trim()
    ? connection.email.trim()
    : connection.name?.trim() && connection.displayName?.trim() && connection.name.trim() !== connection.displayName.trim()
      ? connection.displayName.trim()
      : null;
  const testState = oneByOneStatus?.state;
  const testError = testState === "failed" && !hold && oneByOneStatus.error ? adminErrorMessage(oneByOneStatus.error) : null;
  const busy = pending !== null;

  return (
    <div role="group" tabIndex={-1} aria-labelledby={nameId} aria-busy={busy} className={`group flex min-w-0 flex-col gap-3 rounded-lg border border-transparent px-2 py-3 transition-colors hover:bg-black/[0.02] dark:hover:bg-white/[0.02] sm:flex-row sm:items-center sm:justify-between sm:px-3 ${connection.isActive === false ? "opacity-70" : ""}`}>
      <div className="flex min-w-0 flex-1 items-start gap-2 sm:items-center sm:gap-3">
        {!serviceRetired && <div className="flex shrink-0 flex-col">
          <Button type="button" variant="ghost" size="sm" icon="keyboard_arrow_up" onClick={() => onMoveUp(index)} disabled={isFirst || busy} aria-label="Move up" className="w-11 sm:w-8" />
          <Button type="button" variant="ghost" size="sm" icon="keyboard_arrow_down" onClick={() => onMoveDown(index)} disabled={isLast || busy} aria-label="Move down" className="w-11 sm:w-8" />
        </div>}
        <span aria-hidden="true" className="material-symbols-outlined hidden shrink-0 text-base text-text-muted sm:block">{authIcon}</span>
        <div className="flex-1 min-w-0">
          <p id={nameId} data-i18n-skip className="text-sm font-medium truncate" title={displayName}>{displayName}</p>
          {secondaryDisplayName && (
            <p data-i18n-skip className="text-xs text-text-muted truncate" title={secondaryDisplayName}>{secondaryDisplayName}</p>
          )}
          <div className="mt-1 flex min-w-0 flex-wrap items-center gap-1.5 sm:gap-2">
            {serviceRetired ? <Badge variant="default" size="sm">Retired by the provider</Badge>
              : <ConnectionStatus connection={connection} hold={hold} />}
            <Badge variant="default" size="sm">{authLabel}</Badge>
            {plan && <Badge variant="default" size="sm"><span data-i18n-skip>{plan}</span></Badge>}
            {hasAnyProxy && <Badge variant={proxyBadgeVariant} size="sm">Proxy</Badge>}
            {connection.priority != null && <span className="text-xs text-text-muted">#{connection.priority}</span>}
            {connection.globalPriority != null && <span className="text-xs text-text-muted">Auto: {connection.globalPriority}</span>}
            {testState && (
              <Badge variant={({ success: "success", failed: "error", testing: "primary", warning: "warning" })[testState] || "default"} size="sm">
                {oneByOneStatus.label ? (
                  <span role="status">{oneByOneStatus.label}</span>
                ) : (
                  <span className="truncate" title={testError || undefined}>{testError ? `failed: ${testError}` : testState}</span>
                )}
              </Badge>
            )}
          </div>
          {!serviceRetired && (diagnostic || errorCode) && (
            <p className="mt-1 text-xs text-text-muted [overflow-wrap:anywhere]">
              Last error: <span data-i18n-skip>{errorCode}{errorCode && diagnostic ? " · " : ""}{diagnostic}</span>
            </p>
          )}
          {Number.isFinite(lastRefresh) && (
            <p className="mt-1 text-xs text-text-muted">
              Last refresh: <time dateTime={new Date(lastRefresh).toISOString()}>{timeFormat.format(lastRefresh)}</time>
            </p>
          )}
          {hasAnyProxy && (
            <div className="mt-1 flex min-w-0 flex-wrap items-center gap-2 text-[11px] text-text-muted">
              <span className="max-w-full truncate" title={proxyDisplayText}>{proxyDisplayText}</span>
              {maskedProxyUrl && <code className="max-w-full truncate rounded bg-surface-2 px-1 py-0.5 font-mono text-[10px]">{maskedProxyUrl}</code>}
              {noProxyText && <span className="max-w-full truncate" title={noProxyText}>no_proxy: {noProxyText}</span>}
            </div>
          )}
        </div>
      </div>
      <div className="flex w-full flex-wrap items-center justify-between gap-2 sm:w-auto sm:justify-end">
        <div className="flex flex-wrap gap-1">
          {!serviceRetired && onUpdateProxy && (proxyPools?.length > 0 || boundProxyPoolId) && (
            <div className="relative" onBlur={event => {
              if (!event.currentTarget.contains(event.relatedTarget)) setShowProxyDropdown(false);
            }} onKeyDown={event => {
              if (event.key !== "Escape" || !showProxyDropdown) return;
              setShowProxyDropdown(false);
              proxyButton.current?.focus();
            }}>
              <button
                ref={proxyButton}
                aria-expanded={showProxyDropdown}
                onClick={() => setShowProxyDropdown(v => !v)}
                className={`flex min-h-11 min-w-11 flex-col items-center justify-center rounded-lg px-2 py-1 transition-colors hover:bg-surface-2 ${hasAnyProxy ? "text-primary" : "text-text-muted hover:text-primary"}`}
                disabled={busy}
              >
                <span aria-hidden="true" className="material-symbols-outlined text-[18px]">{pending === "proxy" ? "progress_activity" : "lan"}</span>
                <span className="text-[10px] leading-tight">Proxy</span>
              </button>
              {showProxyDropdown && (
                <div className="absolute left-0 top-full z-50 mt-1 max-h-48 w-44 max-w-[60vw] overflow-y-auto rounded-lg border border-border bg-surface py-1 shadow-lg sm:left-auto sm:right-0">
                  <button
                    onClick={() => handleSelectProxy(null)}
                    aria-pressed={!boundProxyPoolId}
                    className="w-full px-3 py-2 text-left text-sm hover:bg-surface-2 aria-pressed:font-medium aria-pressed:text-primary"
                  >
                    None
                  </button>
                  {proxyPools?.map(pool => (
                    <button key={pool.id} onClick={() => handleSelectProxy(pool.id)} data-i18n-skip
                      disabled={pool.isActive === false} aria-pressed={boundProxyPoolId === pool.id}
                      className="w-full break-words px-3 py-2 text-left text-sm hover:bg-surface-2 disabled:opacity-50 aria-pressed:font-medium aria-pressed:text-primary"
                    >
                      {pool.name}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          {!serviceRetired && autoPingOn !== null && (
            <Tooltip text={autoPingTooltip}>
              <button
                aria-pressed={autoPingOn}
                disabled={busy || !onAutoPingToggle || (!autoPingOn && (blockAutoPing || !!hold || connection.isActive === false))}
                onClick={() => onAutoPingToggle(connection.id, !autoPingOn)}
                className={`flex min-h-11 flex-col items-center justify-center rounded px-2 py-1 transition-colors hover:bg-surface-2 ${autoPingOn ? "text-primary" : "text-text-muted hover:text-primary"}`}
              >
                <span aria-hidden="true" className="material-symbols-outlined text-[18px]">bolt</span>
                <span className="text-[10px] leading-tight">Auto-ping</span>
              </button>
            </Tooltip>
          )}
          {!serviceRetired && <button disabled={busy} onClick={() => onEdit(connection)} className="flex min-h-11 min-w-11 flex-col items-center justify-center rounded-lg px-2 py-1 text-text-muted hover:bg-surface-2 hover:text-primary">
            <span aria-hidden="true" className="material-symbols-outlined text-[18px]">edit</span>
            <span className="text-[10px] leading-tight">Edit</span>
          </button>}
          <button disabled={busy} onClick={() => onDelete(connection)} className="flex min-h-11 min-w-11 flex-col items-center justify-center rounded-lg px-2 py-1 text-red-500 hover:bg-red-500/10">
            <span aria-hidden="true" className="material-symbols-outlined text-[18px]">delete</span>
            <span className="text-[10px] leading-tight">Delete</span>
          </button>
        </div>
        {!serviceRetired && <Toggle size="sm" checked={connection.isActive ?? true} onChange={handleToggle} aria-labelledby={nameId}
          disabled={busy || ((blockActivation || !!hold) && connection.isActive === false)} />}
      </div>
    </div>
  );
}

ConnectionRow.propTypes = {
  connection: PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
    email: PropTypes.string,
    displayName: PropTypes.string,
    pausedUntil: PropTypes.string,
    testStatus: PropTypes.string,
    providerAccessFailure: PropTypes.string,
    isActive: PropTypes.bool,
    lastError: PropTypes.string,
    priority: PropTypes.number,
    globalPriority: PropTypes.number,
  }).isRequired,
  proxyPools: PropTypes.arrayOf(PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
    proxyUrl: PropTypes.string,
    noProxy: PropTypes.string,
    isActive: PropTypes.bool,
  })),
  isOAuth: PropTypes.bool,
  isFirst: PropTypes.bool.isRequired,
  isLast: PropTypes.bool.isRequired,
  onMoveUp: PropTypes.func.isRequired,
  onMoveDown: PropTypes.func.isRequired,
  onToggleActive: PropTypes.func.isRequired,
  onUpdateProxy: PropTypes.func,
  onEdit: PropTypes.func.isRequired,
  onDelete: PropTypes.func.isRequired,
  oneByOneStatus: PropTypes.shape({
    state: PropTypes.string,
    label: PropTypes.string,
    error: PropTypes.string,
    code: PropTypes.string,
  }),
  index: PropTypes.number,
  autoPingOn: PropTypes.bool,
  serviceRetired: PropTypes.bool,
  blockActivation: PropTypes.bool,
  blockAutoPing: PropTypes.bool,
  onAutoPingToggle: PropTypes.func,
};

export default memo(ConnectionRow);
