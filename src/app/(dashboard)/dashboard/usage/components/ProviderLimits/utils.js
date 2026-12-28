import { getModelsByProviderId } from "open-sse/config/providerModels.js";
import { AI_PROVIDERS, USAGE_SUPPORTED_PROVIDERS } from "@/shared/constants/providers";
import { isConnectionPaused, supportsQuotaCaps, validQuotaCaps } from "@/shared/utils/quotaCaps.js";
import { getConnectionHoldStatus } from "@/shared/utils/connectionStatus.js";

export const REFRESH_INTERVAL_MS = 300000;
export const CLAUDE_REFRESH_INTERVAL_MS = 600000;
export const COUNTDOWN_INTERVAL_MS = 1000;
export const DEPLETED_QUOTA_THRESHOLD = 5;
export const AUTO_REFRESH_STORAGE_KEY = "quotaAutoRefresh";
export const CONNECTIONS_PAGE_SIZE = 20;
export const ACCOUNT_PAGE_SIZE_OPTIONS = [10, 20, 50, 100];
export const ACCOUNT_PAGE_SIZE_MAX = 500;
export const ACCOUNT_FILTER_OPTIONS = [
  { value: "all", label: "All accounts" },
  { value: "active", label: "Active" },
  { value: "inactive", label: "Turned off" },
];
export const QUOTA_SORT_OPTIONS = [
  { value: "default", label: "Default quota order" },
  { value: "remaining-asc", label: "% quota: low to high" },
  { value: "remaining-desc", label: "% quota: high to low" },
];

function knownProvider(provider) {
  return USAGE_SUPPORTED_PROVIDERS.includes(provider) ||
    (Object.hasOwn(AI_PROVIDERS, provider) && !AI_PROVIDERS[provider].hidden);
}

export function quotaProviderFilter(params) {
  const provider = params.get("provider");
  return knownProvider(provider) ? provider : "all";
}

export function quotaFilterUrl(href, provider) {
  const url = new URL(href);
  if (knownProvider(provider)) url.searchParams.set("provider", provider);
  else url.searchParams.delete("provider");
  return url.href;
}

export function createQuotaAutoRefresh({
  onRefresh,
  onTick,
  refreshIntervalMs = REFRESH_INTERVAL_MS,
  tickIntervalMs = COUNTDOWN_INTERVAL_MS,
  doc = typeof document === "undefined" ? null : document,
} = {}) {
  let refreshId = null;
  let tickId = null;
  let subscribed = false;
  let nextRefreshTime;

  function clearTimers() {
    clearTimeout(refreshId);
    clearInterval(tickId);
    refreshId = tickId = null;
  }

  function tick() {
    onTick?.(Math.max(1, Math.ceil((nextRefreshTime - Date.now()) / 1000)));
  }

  function refresh() {
    nextRefreshTime = Date.now() + refreshIntervalMs;
    refreshId = setTimeout(refresh, refreshIntervalMs);
    tick();
    onRefresh?.();
  }

  function resume() {
    clearTimers();
    if (doc?.hidden) return;
    // Keep the original deadline across brief tab switches; a long suspension
    // triggers one read, not a burst of catch-up polls.
    const remaining = nextRefreshTime - Date.now();
    if (remaining <= 0) refresh();
    else refreshId = setTimeout(refresh, remaining);
    tickId = setInterval(tick, tickIntervalMs);
  }

  return {
    start() {
      nextRefreshTime = Date.now() + refreshIntervalMs;
      resume();
      if (!subscribed) {
        doc?.addEventListener?.("visibilitychange", resume);
        subscribed = true;
      }
    },
    stop() {
      clearTimers();
      doc?.removeEventListener?.("visibilitychange", resume);
      subscribed = false;
    },
    isRunning() { return refreshId !== null; },
  };
}

export function getConnectionLabel(connection) {
  return connection.name?.trim() || connection.email?.trim() || connection.displayName?.trim() || null;
}

function amount(value) {
  return Number.isFinite(value) && value >= 0;
}

function percentage(value) {
  return amount(value) && value <= 100;
}

// Do not round before comparing a threshold or deciding a window hit zero.
export function calculatePercentage(used, total) {
  if (!amount(used) || !amount(total) || total === 0) return null;
  return Math.max(0, total - used) / total * 100;
}

export function getRemainingPercentage(quota) {
  if (!quota || quota.isCreditBalance || quota.isSpend || quota.unlimited || quota.total === 0) return null;
  if (percentage(quota.remaining)) return quota.remaining;
  if (percentage(quota.remainingPercentage)) return quota.remainingPercentage;
  return calculatePercentage(quota.used, quota.total);
}

function measuredRemaining(quota, now) {
  if (quota.resetAt != null && !(Date.parse(quota.resetAt) > now)) return null;
  return getRemainingPercentage(quota);
}

// Review, Spark, Reserve and model-scoped Claude rows describe separate
// products. Their balances cannot stand in for an account-wide window.
function accountWindow(provider, row) {
  if (row.recurring === false || row.isCreditBalance || row.isSpend || row.unlimited) return null;
  if (provider === "codex") return row.quotaType === "session" || row.quotaType === "weekly" ? row.quotaType : null;
  if (provider === "claude") return row.name === "session (5h)" ? "session" : row.name === "weekly (7d)" ? "weekly" : null;
  return "resource";
}

export function getConnectionQuotaRemaining(connection, quotaData, now = Date.now()) {
  const result = quotaData[connection.id];
  if (!currentReading(result, connection.provider, now)) return null;
  let least = null;
  let incomplete = result.incomplete || result.quotaRestricted;
  for (const quota of result.quotas || []) {
    if (!accountWindow(connection.provider, quota)) continue;
    const remaining = measuredRemaining(quota, now);
    if (remaining === null) incomplete = true;
    else if (least === null || remaining < least) least = remaining;
  }
  return incomplete && least !== 0 ? null : least;
}

function earliestReset(result, provider, now) {
  if (!currentReading(result, provider, now)) return null;
  let earliest = null;
  for (const quota of result.quotas || []) {
    if (!quota.resetAt || !accountWindow(provider, quota) || getRemainingPercentage(quota) === null) continue;
    const reset = Date.parse(quota.resetAt);
    if (reset > now && (earliest === null || reset < earliest)) earliest = reset;
  }
  return earliest;
}

export function sortVisibleConnections(connections, quotaData, expiringFirst, providerFilter, quotaSortMode, now = Date.now(), order = []) {
  const byRemaining = providerFilter === "codex" && quotaSortMode !== "default";
  if (!byRemaining && !expiringFirst) {
    if (connections.length < 2 || providerFilter !== "all") return connections;
    const groups = new Map(order.map(id => [id, []]));
    for (const conn of connections) {
      if (!groups.has(conn.provider)) groups.set(conn.provider, []);
      groups.get(conn.provider).push(conn);
    }
    return Array.from(groups.values()).flat();
  }

  const values = new Map();
  for (const conn of connections) {
    values.set(conn.id, byRemaining ? getConnectionQuotaRemaining(conn, quotaData, now) : earliestReset(quotaData[conn.id], conn.provider, now));
  }
  const direction = byRemaining && quotaSortMode === "remaining-desc" ? -1 : 1;
  return [...connections].sort((a, b) => {
    const left = values.get(a.id);
    const right = values.get(b.id);
    if (left !== right) {
      if (left === null) return 1;
      if (right === null) return -1;
      return (left - right) * direction;
    }
    if (!byRemaining) return 0;
    return (getConnectionLabel(a) || "").localeCompare(getConnectionLabel(b) || "");
  });
}

// Move only the two visible providers. Keep off-page preferences and the
// server's account order intact; neither is an account routing priority.
export function moveQuotaProvider(order, visible, index, direction) {
  const next = [...new Set([...order, ...visible])];
  const from = next.indexOf(visible[index]);
  const to = next.indexOf(visible[index + direction]);
  if (from < 0 || to < 0) return order;
  [next[from], next[to]] = [next[to], next[from]];
  return next;
}

function freshQuotaObservation(result, provider, now) {
  const interval = provider === "claude" ? CLAUDE_REFRESH_INTERVAL_MS : REFRESH_INTERVAL_MS;
  return !!result && !result.loading && !result.error && Number.isFinite(result.observedAt)
    && now >= result.observedAt && now - result.observedAt < interval;
}

function currentReading(result, provider, now) {
  return freshQuotaObservation(result, provider, now) && !result.message && !result.organizationUsage;
}

export function canUseCodexCredit(connection, quota, now = Date.now()) {
  return connection.provider === "codex" && connection.authType === "oauth"
    && connection.isActive !== false && !isConnectionPaused(connection, now) && !getConnectionHoldStatus(connection)
    && freshQuotaObservation(quota, connection.provider, now) && quota.resetCreditCount > 0
    && (quota.creditExpiresAt == null || Date.parse(quota.creditExpiresAt) > now);
}

export function canEnableQuotaPing(connection, quota, now = Date.now()) {
  if (!supportsQuotaCaps(connection.provider) || connection.authType !== "oauth" || connection.quotaCaps != null
    || connection.isActive === false || isConnectionPaused(connection, now) || getConnectionHoldStatus(connection)
    || !currentReading(quota, connection.provider, now) || quota.incomplete) return false;
  // A subscription exposing only a weekly bucket has no session to warm.
  const rows = quota?.quotas;
  return !rows?.some(row => accountWindow(connection.provider, row) === "weekly")
    || rows.some(row => accountWindow(connection.provider, row) === "session");
}

// Sum only complete matching Kiro resource counters, never independent
// windows, balances, trials or percentages. This is a connection sum, not a
// pooled provider entitlement; duplicate known identities suppress the sum.
export function getQuotaOverview(connections, quotaData, now, visibility = {}) {
  const groups = new Map();
  const identities = new Set();
  const sums = new Map();
  let duplicate = false;
  for (const conn of connections) {
    const { provider } = conn;
    if (!groups.has(provider)) groups.set(provider, { provider, active: 0, paused: 0, off: 0, measured: 0, totals: [] });
    const group = groups.get(provider);
    const hold = getConnectionHoldStatus(conn) || quotaData[conn.id]?.hold;
    if (hold) {
      group[hold] = (group[hold] || 0) + 1;
      continue;
    }
    if (conn.isActive === false) { group.off++; continue; }
    if (isConnectionPaused(conn, now)) { group.paused++; continue; }
    group.active++;
    const result = quotaData[conn.id];
    if (!currentReading(result, provider, now)) continue;
    let measured = false;
    let empty = false;
    for (const row of filterQuotasByVisibility(provider, result.quotas, visibility, conn.id)) {
      if (!accountWindow(provider, row)) continue;
      const remaining = measuredRemaining(row, now);
      if (remaining === null) continue;
      measured = true;
      if (remaining === 0) empty = true;
      if (row.resetAt && (!group.nextResetAt || Date.parse(row.resetAt) < Date.parse(group.nextResetAt))) {
        group.nextResetAt = row.resetAt;
      }
      if (provider !== "kiro" || !amount(row.used) || !amount(row.total) || !row.total) continue;
      if (!sums.has(row.name)) sums.set(row.name, { name: row.name, count: 0, remaining: 0, total: 0 });
      const sum = sums.get(row.name);
      sum.count++;
      sum.remaining += Math.max(0, row.total - row.used);
      sum.total += row.total;
    }
    if (measured) group.measured++;
    if (empty) group.empty = (group.empty || 0) + 1;
    if (provider === "kiro") {
      const identity = conn.providerSpecificData?.profileArn || conn.email;
      if (identity && identities.has(identity)) duplicate = true;
      if (identity) identities.add(identity);
    }
  }
  const kiro = groups.get("kiro");
  if (kiro?.active > 1 && !duplicate) {
    kiro.totals = [...sums.values()].filter(sum => sum.count === kiro.active && Number.isFinite(sum.total));
  }
  return [...groups.values()];
}

// A missing or stale reading must never turn a deliberately disabled account
// back on. Model-specific / bonus pack exhaustion is not account exhaustion.
export function getBulkQuotaTargets(connections, quotaData, now = Date.now()) {
  const enable = [];
  const disable = [];
  for (const conn of connections) {
    const result = quotaData[conn.id];
    if (!currentReading(result, conn.provider, now) || isConnectionPaused(conn, now) || getConnectionHoldStatus(conn)) continue;
    let least = null;
    const caps = supportsQuotaCaps(conn.provider) ? conn.quotaCaps : null;
    let sessionVerified = caps?.session == null;
    let weeklyVerified = caps?.weekly == null;
    let incomplete = result.incomplete || result.quotaRestricted ||
      (caps != null && !validQuotaCaps(caps, conn.provider)) || (caps?.requireExtraUsageOff && result.usageCreditsOff !== true);
    for (const quota of result.quotas || []) {
      const kind = accountWindow(conn.provider, quota);
      if (!kind) continue;
      const remaining = measuredRemaining(quota, now);
      if (remaining === null) { incomplete = true; continue; }
      // A separate, unexpired trial can keep an account off the bulk disable
      // list. It never authorizes activation or overrides other constraints.
      if (conn.provider === "kiro" && conn.isActive !== false && quota.name === "credit"
        && remaining <= DEPLETED_QUOTA_THRESHOLD && result.quotas.some(row =>
          row.name === "credit_freetrial" && row.recurring === false && Date.parse(row.resetAt) > now
          && amount(row.used) && amount(row.total) && row.used < row.total && getRemainingPercentage(row) > 0)) continue;
      if (least === null || remaining < least) least = remaining;
      const cap = caps?.[kind];
      if (cap) {
        if (!amount(quota.used) || !amount(quota.total) || quota.total <= 0 || quota.used * 100 >= cap * quota.total) incomplete = true;
        else if (kind === "session") sessionVerified = true;
        else if (kind === "weekly") weeklyVerified = true;
      }
    }
    if (least === null) continue;
    if (conn.isActive !== false && least <= DEPLETED_QUOTA_THRESHOLD) disable.push(conn.id);
    if (conn.isActive === false && least > DEPLETED_QUOTA_THRESHOLD && !incomplete && sessionVerified && weeklyVerified) enable.push(conn.id);
  }
  return { enable, disable };
}

export function getConnectionsPageRange(pagination) {
  if (!pagination.total) return { start: 0, end: 0 };
  return {
    start: (pagination.page - 1) * pagination.pageSize + 1,
    end: Math.min(pagination.page * pagination.pageSize, pagination.total),
  };
}

export function getConnectionsEmptyMessage(totals, providerFilter, accountFilter) {
  if (providerFilter !== "all" && !USAGE_SUPPORTED_PROVIDERS.includes(providerFilter)) {
    return {
      icon: "cloud_off",
      title: "Quota tracking is not available for this provider.",
      description: "Select another provider to see reported limits.",
    };
  }
  if (!totals.eligibleConnections) {
    return {
      icon: "cloud_off",
      title: "No accounts support quota tracking",
      description: "Connect a supported OAuth account or API key to see provider limits.",
    };
  }
  if (accountFilter !== "all" || !totals.providerFilteredConnections) {
    return {
      icon: "filter_alt_off",
      title: "No Accounts Match Current Filters",
      description: providerFilter !== "all" && !totals.providerFilteredConnections
        ? "No eligible accounts for this provider. Select another provider or connect an account."
        : "Try changing the account status filter to see more quota trackers.",
    };
  }
  return { icon: "filter_alt_off", title: "No Accounts On This Page", description: "Try moving to another page or refreshing the current filters." };
}

export function getConnectionsPaginationSummary(pagination) {
  const { start, end } = getConnectionsPageRange(pagination);
  return `Showing ${start}-${end} of ${pagination.total}`;
}

export function getSafePagination(pagination, fallbackPageSize) {
  return pagination || { page: 1, pageSize: fallbackPageSize, total: 0, totalPages: 1 };
}

export function getSafeTotals(totals, fallbackTotal = 0) {
  return totals || { eligibleConnections: fallbackTotal, providerFilteredConnections: fallbackTotal };
}

export function formatResetTime(date, now = Date.now()) {
  if (!date) return "-";
  const diffMs = new Date(date).getTime() - now;
  if (!Number.isFinite(diffMs) || diffMs <= 0) return "-";
  const minutes = Math.ceil(diffMs / 60000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  return `${hours < 24 ? "" : `${Math.floor(hours / 24)}d `}${hours % 24}h ${minutes % 60}m`;
}

export function getQuotaVisibilityKey(quota) {
  if (!quota || typeof quota !== "object") return "";
  return String(quota.modelKey || quota.name || "").trim();
}

function hiddenKeys(settings, id) {
  // Older installations have only a provider-wide default. An explicit
  // empty account list overrides it without changing any sibling account.
  const hidden = settings?.connections?.[id]?.hidden ?? settings?.hidden;
  return Array.isArray(hidden) ? hidden : [];
}

export function setQuotaRowHidden(visibility, { provider, id }, row, hide) {
  const key = getQuotaVisibilityKey(row);
  const settings = visibility[provider] || {};
  const hidden = new Set(hiddenKeys(settings, id));
  if (hide) hidden.add(key);
  else hidden.delete(key);
  return {
    ...visibility,
    [provider]: { ...settings, connections: {
      ...settings.connections,
      [id]: { ...settings.connections?.[id], hidden: [...hidden] },
    } },
  };
}

export function filterQuotasByVisibility(provider, quotas = [], visibility = {}, id) {
  const hidden = hiddenKeys(visibility[provider], id);
  return hidden.length ? quotas.filter(row => !hidden.includes(getQuotaVisibilityKey(row))) : quotas;
}

export function getHiddenQuotaRows(provider, quotas = [], visibility = {}, id) {
  const hidden = hiddenKeys(visibility[provider], id);
  return hidden.length ? quotas.filter(row => hidden.includes(getQuotaVisibilityKey(row))) : [];
}

const codexWindows = {
  session: "5h", weekly: "Weekly", review_session: "Review (5h)", review_weekly: "Review (Weekly)",
  spark_session: "Spark (5h)", spark_weekly: "Spark (Weekly)",
  reserve_session: "Luna Reserve (5h)", reserve_weekly: "Luna Reserve (Weekly)",
};

function balanceRow(name, balance, currency, resetAt) {
  if (!amount(balance)) return null;
  return { name, balance, isCreditBalance: true, currency, unit: currency, ...(resetAt ? { resetAt } : {}) };
}

function normalizeQuota(provider, key, quota) {
  if (!quota || typeof quota !== "object" || Array.isArray(quota)) return null;
  const { used, total, remainingPercentage, resetAt = null } = quota;
  // These provider adapters represent a balance as a synthetic full pot. Do
  // not display a percentage, an arbitrary monthly allowance or a zero spend.
  if (quota.isCreditBalance === true) return balanceRow(key, quota.balance, quota.currency || quota.unit, resetAt);
  if (provider === "deepseek") return balanceRow(key, total, key.match(/\(([A-Z]{3})\)$/)?.[1]);
  if (provider === "grok-cli" && key === "Prepaid") return balanceRow(key, total);
  if (provider === "vercel-ai-gateway") {
    if (key === "Remaining (USD)") return balanceRow(key, used, "USD");
    if (key === "Used (USD)") return amount(used) ? { name: key, used, unit: "USD", isSpend: true } : null;
  }
  if (provider === "antigravity") {
    const hasPercentage = percentage(remainingPercentage);
    const hasUsage = amount(used) && amount(total) && total > 0;
    if (!hasPercentage && !hasUsage) return null;
    // This is a 1000-point percentage scale, not a token count.
    return {
      name: typeof quota.displayName === "string" && quota.displayName || key,
      modelKey: key,
      used: hasUsage ? used : 1000 - Math.round(10 * remainingPercentage),
      total: hasUsage ? total : 1000,
      resetAt,
      remainingPercentage: hasPercentage ? remainingPercentage : undefined,
    };
  }

  const row = { name: key, used: amount(used) ? used : null, total: amount(total) ? total : null, resetAt };
  if (typeof quota.unit === "string") row.unit = quota.unit;
  if (percentage(remainingPercentage)) row.remainingPercentage = remainingPercentage;
  if (typeof quota.unlimited === "boolean") row.unlimited = quota.unlimited;
  if (typeof quota.recurring === "boolean") row.recurring = quota.recurring;
  switch (provider) {
    case "codex":
      // Older dashboards can receive positional session/weekly keys from
      // another server build. An explicit duration owns the visible bucket.
      row.quotaType = key;
      if (key === "session" || key === "weekly") {
        if (quota.windowSeconds === 604800) row.quotaType = "weekly";
        else if (quota.windowSeconds === 18000) row.quotaType = "session";
      }
      row.name = Object.hasOwn(codexWindows, row.quotaType) ? codexWindows[row.quotaType] : key;
      if (quota.windowSeconds != null) row.windowSeconds = quota.windowSeconds;
      // Other providers' `remaining` may be an absolute credit/token count.
      if (percentage(quota.remaining)) row.remaining = quota.remaining;
      break;
    case "claude":
      if (typeof quota.isActive === "boolean") row.isActive = quota.isActive;
      break;
    case "qoder":
      if (key === "organization" && !row.total) return null;
      row.name = key === "user" ? "Personal" : key === "organization" ? "Organization" : key;
      break;
    case "codebuddy-cn":
    case "codebuddy-intl":
      row.recurring = quota.recurring !== false;
      break;
    case "kiro":
      if (key.endsWith("_freetrial")) row.recurring = false;
      break;
    case "openrouter":
      row.name = typeof quota.name === "string" && quota.name || key;
      row.unlimited = false;
      break;
  }
  if (row.used === null && row.total === null && !row.unlimited && getRemainingPercentage(row) === null) return null;
  return row;
}

export function parseQuotaData(provider, data) {
  if (!data?.quotas || typeof data.quotas !== "object" || Array.isArray(data.quotas)) return [];
  const rows = [];
  const id = provider.toLowerCase();
  for (const [key, quota] of Object.entries(data.quotas)) {
    const row = normalizeQuota(id, key, quota);
    if (!row) continue;
    if (id === "codex" && (key === "session" || key === "weekly")) {
      // A conflict cannot stand in for a measured single-window plan.
      const conflict = rows.findIndex(other => other.quotaType === row.quotaType);
      if (conflict !== -1) {
        rows.splice(conflict, 1);
        continue;
      }
    }
    rows.push(row);
  }
  if (id === "codex" && amount(data.credits?.balance)) {
    const credits = balanceRow("Credits", data.credits.balance, "credits");
    if (data.credits.overageLimitReached === true) credits.unavailable = true;
    rows.push(credits);
  }
  if (rows.length > 1 && (id === "antigravity" || id === "gemini-cli")) {
    const order = new Map(getModelsByProviderId(id).map((model, index) => [model.id, index]));
    rows.sort((a, b) => (order.get(a.modelKey || a.name) ?? order.size) - (order.get(b.modelKey || b.name) ?? order.size));
  }
  return rows;
}
