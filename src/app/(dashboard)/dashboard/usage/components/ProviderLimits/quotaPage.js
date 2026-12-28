import { USAGE_APIKEY_PROVIDERS, USAGE_SUPPORTED_PROVIDERS } from "@/shared/constants/providers";
import { CLAUDE_ACCESS, claudeAccessDetails } from "open-sse/services/claudeAccountPolicy.js";
import { getConnectionHoldStatus } from "@/shared/utils/connectionStatus.js";
import { claudeUsageCreditsOff } from "@/shared/utils/quotaCaps.js";
import {
  CLAUDE_REFRESH_INTERVAL_MS, REFRESH_INTERVAL_MS, canEnableQuotaPing, getSafePagination, getSafeTotals, parseQuotaData,
} from "./utils";

const MAX_PARALLEL = 6;
const READ_TIMEOUT_MS = 30000;
const noReading = "No quota limits reported for this account.";
const unavailable = "Could not load quota. Try refreshing this account.";
const safeNotices = new Set([
  "Ollama Cloud connected. No usage limits reported.",
  "Ollama Cloud usage is rate limited. Try again later.",
  "Unable to fetch Ollama Cloud usage.",
  "Zed Free does not include hosted models or Edit Predictions.",
  "Zed bills hosted models by token. Check token usage at dashboard.zed.dev.",
  "This Zed account has overdue invoices. Usage may be blocked until billing is resolved.",
  "Subscription access is active; Grok does not expose a numeric included quota.",
  "Vercel AI Gateway connected. No credit allocation found (BYOK or unfunded account).",
  "OpenRouter did not report quota counters for this key.",
  "Groq connected. No rate-limit data reported for this key yet.",
  "Claude connected. Usage API requires admin permissions.",
  "Kiro quota API is unavailable for the current AWS IAM Identity Center session. Chat may still work. If this persists after renewing your session, reconnect Kiro.",
]);

// Several adapters still put provider/transport text in `message`, including
// HTTP 200 failures. Do not echo diagnostics or use them as evidence of quota.
function quotaNotice(message) {
  if (safeNotices.has(message)) return message;
  if (/401|403|authentication|authorization|expired|access token|api key|re-authorize/i.test(message)) {
    return "Quota access denied. Check the account in Providers.";
  }
  if (/429|rate limited/i.test(message)) return "Quota checks are rate limited. Try again later.";
  if (/no (quota|balance|usage|credit)|usage tracked per request/i.test(message)) return noReading;
  return unavailable;
}

// Malformed rows and conflicting duration aliases are omitted by the row
// mapper. Missing by design (a single-window plan) is not the same thing.
function missingAccountReading(provider, source, rows) {
  if (!source || (provider !== "codex" && provider !== "claude")) return false;
  const session = provider === "codex" ? "session" : "session (5h)";
  const weekly = provider === "codex" ? "weekly" : "weekly (7d)";
  let expected = Number(Object.hasOwn(source, session)) + Number(Object.hasOwn(source, weekly));
  for (const row of rows) {
    const key = row.quotaType ?? row.name;
    if (key === session || key === weekly) expected--;
  }
  return expected !== 0;
}

export async function readQuota(connection, force, signal) {
  const hold = getConnectionHoldStatus(connection);
  if (hold) return { error: hold === "needs_reauth"
    ? "Reconnect with a new credential." : "Access restricted. Check account access with the provider." };
  const { id, provider, authType } = connection;
  if (!USAGE_SUPPORTED_PROVIDERS.includes(provider) || (authType !== "oauth" &&
    (!["api_key", "apikey"].includes(authType) || !USAGE_APIKEY_PROVIDERS.includes(provider)))) {
    return { message: "Usage not available for this connection" };
  }
  const startedAt = Date.now();
  const response = await fetch(`/api/usage/${encodeURIComponent(id)}${force ? "?force=1" : ""}`, {
    signal, redirect: "error", cache: "no-store",
  });
  const data = await response.json().catch(() => null);
  signal.throwIfAborted();
  if (response.status === 401 || response.status === 403) {
    const code = data?.code || data?.error?.code;
    if (code === "official_agent_required") return { error: "Check usage in the official agent." };
    const error = claudeAccessDetails(code)?.message || "Quota access denied. Check the account in Providers.";
    if (response.status === 403 && ["upstream_account_restricted", CLAUDE_ACCESS.hold, CLAUDE_ACCESS.policy].includes(code)) {
      return { error, hold: "restricted" };
    }
    if (response.status === 401 && ["upstream_reauthentication_required", CLAUDE_ACCESS.reauth].includes(code)) {
      return { error, hold: "needs_reauth" };
    }
    return { error };
  }
  if (response.status === 404) return { error: "Connection not found. Refresh the account list." };
  if (response.status === 429) return { error: "Quota checks are rate limited. Try again later." };
  if (response.status !== 200 || !data || typeof data !== "object" || Array.isArray(data) || data.error || data.success === false) {
    return { error: unavailable };
  }
  const quotas = parseQuotaData(provider, data);
  const creditCount = data.resetCredits?.availableCount;
  const activity = provider === "ollama" && data.activity?.range === "7d" ? data.activity : null;
  const plan = typeof data.plan === "string" && data.plan.length <= 100 && !/^\s*unknown\s*$|[\w-]{32,}/i.test(data.plan)
    ? data.plan.trim() : null;
  const age = data.quotaAgeMs ?? 0;
  return {
    quotas, plan, activity,
    observedAt: Number.isSafeInteger(age) && age >= 0 && age <= startedAt ? startedAt - age : null,
    incomplete: missingAccountReading(provider, data.quotas, quotas),
    quotaRestricted: data.limitReached === true || data.quotaRestricted === true ||
      (provider === "claude" && connection.quotaCaps?.requireExtraUsageOff === true && !claudeUsageCreditsOff(data)),
    ...(provider === "claude" && { usageCreditsOff: claudeUsageCreditsOff(data) }),
    organizationUsage: data.organizationUsage === true,
    message: data.message ? quotaNotice(data.message) : !quotas.length ? noReading : null,
    resetCreditCount: Number.isSafeInteger(creditCount) && creditCount >= 0 ? creditCount : null,
  };
}

function sameAccount(a, b) {
  return a && b && a.id === b.id && a.provider === b.provider && a.authType === b.authType && a.createdAt === b.createdAt &&
    a.email === b.email && a.providerSpecificData?.accountId === b.providerSpecificData?.accountId &&
    a.providerSpecificData?.projectId === b.providerSpecificData?.projectId &&
    a.providerSpecificData?.profileArn === b.providerSpecificData?.profileArn &&
    a.providerSpecificData?.proxyPoolId === b.providerSpecificData?.proxyPoolId &&
    getConnectionHoldStatus(a) === getConnectionHoldStatus(b);
}

// The server owns filtering and pagination. Each query owns one list request,
// one bounded work queue and at most one authoritative read per visible ID.
export function createQuotaPage({ provider, accountStatus, page, pageSize, acceptPage, publish }) {
  let closed = false;
  let listRequest = null;
  let accounts = new Map();
  let pending = [];
  const jobs = new Map();
  let running = 0;
  let tick = 0;
  let state = { connections: [], providerOptions: [], quotaData: {}, loading: true };

  function update(patch) {
    state = { ...state, ...patch, refreshing: Boolean(listRequest || jobs.size) };
    publish(state);
  }

  function cancel(id) {
    const job = jobs.get(id);
    if (!job) return;
    jobs.delete(id);
    job.controller.abort();
  }

  function enqueue(connection, force, priority = false) {
    const job = { connection, force, controller: new AbortController() };
    jobs.set(connection.id, job);
    if (priority) pending.unshift(job);
    else pending.push(job);
  }

  function withCreditList(quota, list) {
    if (!list || !quota?.resetCreditCount) return quota;
    return { ...quota, resetCreditCount: Math.min(quota.resetCreditCount, list.availableCount), creditExpiresAt: list.expiresAt };
  }

  async function run(job) {
    const { connection, controller, force } = job;
    const { id } = connection;
    const timer = setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
    let result;
    try {
      result = await readQuota(connection, force, controller.signal);
    } catch {
      result = { error: unavailable };
    } finally {
      clearTimeout(timer);
      running--;
    }
    if (jobs.get(id) === job) {
      jobs.delete(id);
      update({ quotaData: { ...state.quotaData, [id]: withCreditList(result, job.creditList) } });
    }
    drain();
  }

  function drain() {
    while (running < MAX_PARALLEL && pending.length) {
      const job = pending.shift();
      if (job.controller.signal.aborted) continue;
      running++;
      void run(job);
    }
  }

  function hide(id) {
    cancel(id);
    accounts.delete(id);
    const quotaData = { ...state.quotaData };
    delete quotaData[id];
    update({ quotaData });
  }

  function owns(connection) {
    const latest = accounts.get(connection.id);
    return !closed && sameAccount(latest, connection) && latest.updatedAt === connection.updatedAt
      && latest.isActive === connection.isActive && latest.pausedUntil === connection.pausedUntil;
  }

  function load(connection, { reveal = false, supersede = false } = {}) {
    const { id } = connection;
    if (closed || (!reveal && !owns(connection))) return;
    if (jobs.has(id) && !supersede) return;
    if (reveal) accounts.set(id, connection);
    cancel(id);
    enqueue(connection, !reveal, true);
    const previous = supersede ? null : state.quotaData[id];
    update({ quotaData: { ...state.quotaData, [id]: { ...previous, loading: true } } });
    drain();
  }

  async function refresh(mode = "poll", editedId = null) {
    if (closed || (mode !== "reconcile" && (listRequest || jobs.size))) return;
    listRequest?.abort();
    const request = new AbortController();
    listRequest = request;
    const timer = setTimeout(() => request.abort(), READ_TIMEOUT_MS);
    if (mode !== "initial") update({ error: null, loading: state.loading || Boolean(state.error) });
    try {
      const params = new URLSearchParams({ page, pageSize, accountStatus, sort: "priority" });
      if (provider !== "all") params.set("provider", provider);
      const response = await fetch(`/api/providers/client?${params}`, {
        signal: request.signal, cache: "no-store", redirect: "error",
      });
      if (response.status !== 200) throw new Error("Connection list unavailable");
      const data = await response.json();
      request.signal.throwIfAborted();
      const connections = data?.connections;
      if (!Array.isArray(connections) || !connections.every(conn => typeof conn?.id === "string" &&
        /^[\w.:-]+$/.test(conn.id) && conn.id !== "." && conn.id !== ".." &&
        USAGE_SUPPORTED_PROVIDERS.includes(conn.provider) && (provider === "all" || conn.provider === provider))) {
        throw new Error("Invalid account page");
      }
      const pagination = getSafePagination(data.pagination, pageSize);
      const visible = acceptPage(connections, data.totals?.eligibleConnections);
      const nextAccounts = new Map(visible.map(conn => [conn.id, conn]));
      for (const id of jobs.keys()) {
        if (!nextAccounts.has(id) || !owns(nextAccounts.get(id)) || id === editedId) cancel(id);
      }
      const quotaData = {};
      const claudeEvery = Math.max(1, Math.round(CLAUDE_REFRESH_INTERVAL_MS / REFRESH_INTERVAL_MS));
      const pollClaude = mode !== "poll" || ++tick % claudeEvery === 0;
      for (const conn of visible) {
        const { id } = conn;
        const previous = accounts.get(id);
        // A completed observation survives a local enable switch. A pending
        // read, unlike that observation, belongs to the old registration.
        const reading = state.quotaData[id];
        const toggled = mode === "reconcile" && previous?.isActive !== conn.isActive && sameAccount(previous, conn)
          && !reading?.loading && !reading?.error && reading?.observedAt != null;
        const prior = id !== editedId && (owns(conn) || toggled) ? reading : null;
        const overdue = prior?.observedAt != null && Date.now() - prior.observedAt >= CLAUDE_REFRESH_INTERVAL_MS;
        if (prior && (jobs.has(id) || mode === "reconcile" || (conn.provider === "claude" && !pollClaude && !overdue))) {
          quotaData[id] = prior;
          continue;
        }
        quotaData[id] = { ...prior, loading: true };
        enqueue(conn, mode === "manual" || id === editedId);
      }
      accounts = nextAccounts;
      page = pagination.page;
      listRequest = null;
      update({
        connections, pagination, quotaData, loading: false,
        providerOptions: Array.isArray(data.providerOptions) ? data.providerOptions.filter(id => USAGE_SUPPORTED_PROVIDERS.includes(id)) : [],
        totals: getSafeTotals(data.totals, connections.length),
      });
      drain();
    } catch {
      if (listRequest !== request) return;
      listRequest = null;
      // A failed list read may mean a revoked session. Don't leave private
      // account data or actions attached to an unconfirmed page.
      for (const id of jobs.keys()) cancel(id);
      pending = [];
      accounts.clear();
      update({ connections: [], quotaData: {}, loading: false, error: "Could not load accounts. Refresh to try again." });
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    refresh, load, hide, owns,
    observeCreditList(connection, availableCount, expiresAt) {
      const id = connection.id;
      // Credit inventory and the forced usage read after a 409 can settle
      // in either order. The inventory can narrow a count, never grant one.
      if (!owns(connection)) return;
      const list = { availableCount, expiresAt };
      const job = jobs.get(id);
      if (job) job.creditList = list;
      else if (state.quotaData[id]?.resetCreditCount) {
        update({ quotaData: { ...state.quotaData, [id]: withCreditList(state.quotaData[id], list) } });
      }
    },
    canEnablePing(connection) {
      return owns(connection) && canEnableQuotaPing(accounts.get(connection.id), state.quotaData[connection.id]);
    },
    close() {
      closed = true;
      listRequest?.abort();
      listRequest = null;
      for (const id of jobs.keys()) cancel(id);
      pending = [];
    },
  };
}
