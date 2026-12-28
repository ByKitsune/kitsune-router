"use client";

import { useEffect, useMemo, useState } from "react";
import { translate } from "@/i18n/runtime";
import { Badge } from "@/shared/components";
import { getConnectionHoldStatus, getStatusVariant } from "@/shared/utils/connectionStatus";
import { isConnectionPaused } from "@/shared/utils/quotaCaps.js";
import { getErrorCode, getRelativeTime } from "@/shared/utils";
import { cooldownDeadline } from "../[id]/CooldownTimer";

export function getStatusDisplay(stats) {
  if (!stats.total) return <span className="text-text-muted">No connections</span>;
  const { connected, error, errorCode, restricted, reauth, paused, unknown, disabled } = stats;
  return (
    <>
      {connected > 0 && <Badge variant="success" size="sm" dot>{connected} Connected</Badge>}
      {error > 0 && <Badge variant="error" size="sm" dot>{errorCode ? `${error} Error (${errorCode})` : `${error} Error`}</Badge>}
      {restricted > 0 && <Badge variant="error" size="sm" dot>{translate("{count} restricted", { count: restricted })}</Badge>}
      {reauth > 0 && <Badge variant="error" size="sm" dot>{translate("Sign-in required: {count}", { count: reauth })}</Badge>}
      {paused > 0 && <Badge variant="warning" size="sm">{translate("{count} paused", { count: paused })}</Badge>}
      {unknown > 0 && <Badge variant="default" size="sm">{translate("{count} unverified", { count: unknown })}</Badge>}
      {disabled > 0 && <Badge variant="default" size="sm">{disabled === stats.total ? "Disabled" : translate("{count} disabled", { count: disabled })}</Badge>}
    </>
  );
}

function getConnectionErrorTag(connection) {
  if (!connection) return null;

  const explicitType = connection.lastErrorType;
  if (explicitType === "runtime_error") return "RUNTIME";
  if (
    explicitType === "upstream_auth_error" ||
    explicitType === "auth_missing" ||
    explicitType === "token_refresh_failed" ||
    explicitType === "token_expired"
  )
    return "AUTH";
  if (explicitType === "upstream_rate_limited") return "429";
  if (explicitType === "upstream_unavailable") return "5XX";
  if (explicitType === "network_error") return "NET";

  const numericCode = Number(connection.errorCode);
  if (Number.isFinite(numericCode) && numericCode >= 400)
    return String(numericCode);

  const lastError = typeof connection.lastError === "string" ? connection.lastError : "";
  const fromMessage = getErrorCode(lastError);
  if (fromMessage === "401" || fromMessage === "403") return "AUTH";
  if (fromMessage && fromMessage !== "ERR") return fromMessage;

  const msg = lastError.toLowerCase();
  if (
    msg.includes("runtime") ||
    msg.includes("not runnable") ||
    msg.includes("not installed")
  )
    return "RUNTIME";
  if (
    msg.includes("invalid api key") ||
    msg.includes("token invalid") ||
    msg.includes("revoked") ||
    msg.includes("unauthorized")
  )
    return "AUTH";

  return "ERR";
}

export const EMPTY_STATS = { total: 0, connected: 0, error: 0, restricted: 0, reauth: 0, unknown: 0, paused: 0, disabled: 0, canEnable: false, enabled: 0 };

// Registry categories identify providers, not credential types. A legacy
// api_key, cookie or dual-auth account appears on the same card as in detail.
function librarySnapshot(connections, now) {
  const stats = new Map();
  let nextExpiry = Infinity;
  for (const row of connections) {
    let group = stats.get(row.provider);
    if (!group) {
      group = { ...EMPTY_STATS, allDisabled: true };
      stats.set(row.provider, group);
    }
    group.total++;
    const hold = getConnectionHoldStatus(row);
    if (row.isActive !== false) group.allDisabled = false;
    else if (!hold) group.canEnable = true;
    if (hold === "needs_reauth") group.reauth++;
    else if (hold) group.restricted++;
    else if (row.isActive === false) group.disabled++;
    else if (isConnectionPaused(row, now)) {
      group.paused++;
      nextExpiry = Math.min(nextExpiry, Date.parse(row.pausedUntil));
    } else {
      group.enabled++;
      const reset = row.rateLimitedUntil && Date.parse(row.rateLimitedUntil);
      let status = reset > now ? "unavailable" : row.testStatus;
      if (status === "unavailable") {
        const deadline = cooldownDeadline(row, now);
        if (deadline === 0) status = "active";
        else if (deadline) nextExpiry = Math.min(nextExpiry, deadline);
      }
      const variant = getStatusVariant(true, status);
      if (variant === "success") group.connected++;
      else if (variant === "error") {
        group.error++;
        const errorAt = Date.parse(row.lastErrorAt) || 0;
        if (group.error === 1 || errorAt > group.errorAt) {
          group.errorAt = errorAt;
          group.errorCode = getConnectionErrorTag(row);
          group.errorTime = errorAt ? getRelativeTime(row.lastErrorAt) : null;
        }
      } else group.unknown++;
    }
  }
  return { stats, nextExpiry };
}

export function useProviderHealth(connections) {
  const [now, setNow] = useState(() => Date.now());
  const { stats, nextExpiry } = useMemo(() => librarySnapshot(connections, now), [connections, now]);
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const delay = Math.min(2147483647, Math.max(1, nextExpiry - Date.now()));
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [nextExpiry, now]);
  return { stats, setNow };
}

export function providerToggleTargets(connections, providerId, isActive) {
  return connections.filter(row => row.provider === providerId &&
    (isActive ? row.isActive === false && !getConnectionHoldStatus(row) : row.isActive !== false));
}
