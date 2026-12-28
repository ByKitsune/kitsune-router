// One opted-in warm-up per observed session reset. A successful HTTP response
// alone does not establish that a subscription window was activated.
import "open-sse/index.js";

import { getSettings, getProviderConnectionById, updateProviderConnection } from "@/lib/localDb";
import { getAdapterSync } from "@/lib/db/driver.js";
import { acquireCodexResetLease } from "@/lib/db/helpers/codexResetLease.js";
import { getDbImportGeneration } from "@/lib/db/helpers/importGeneration.js";
import { retryVetoed, UPSTREAM_DELIVERY_UNCONFIRMED } from "open-sse/config/accountTransport.js";
import { MODEL_CATALOG_TIMEOUT_MS } from "open-sse/config/modelCatalog.js";
import { UPSTREAM_QUOTA_MAX_RESPONSE_BYTES, UPSTREAM_QUOTA_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
import { getAttemptBudget } from "open-sse/services/attemptBudget.js";
import { getCredentialExpiryMs } from "open-sse/services/oauthCredentialManager.js";
import { CLAUDE_ACCESS } from "open-sse/services/claudeAccountPolicy.js";
import { ACCESS_DECISION } from "open-sse/services/providerAccess.js";
import { catalogDenial, catalogIdentity } from "open-sse/services/catalogAccess.js";
import { resolveCodexModels } from "open-sse/services/codexModels.js";
import { getClaudeUsage } from "open-sse/services/usage/claude.js";
import { getCodexUsage } from "open-sse/services/usage/codex.js";
import { readQuotaJson } from "open-sse/services/usage/shared.js";
import { getExecutor } from "open-sse/executors/index.js";
import { ANTHROPIC_API_VERSION } from "open-sse/providers/shared.js";
import { getAccountRoutingPolicy } from "open-sse/utils/accountTransport.js";
import { completeErrorFraming, parseQuotaTimestamp, parseUpstreamError } from "open-sse/utils/error.js";
import { readMediaBody } from "open-sse/utils/mediaBody.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { createSSEParser, parseSSEEvent } from "open-sse/utils/sse.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { refreshAndUpdateCredentials } from "@/app/api/usage/[connectionId]/route.js";
import { QUOTA_AUTOPING_CONFIG } from "@/shared/constants/config";
import { isShuttingDown } from "@/lib/shutdownLifecycle.js";
import { claudeUsageCreditsOff, isConnectionPaused } from "@/shared/utils/quotaCaps.js";
import { routableAccount } from "@/shared/utils/enabledModels.js";
import { pingCandidates, pingModelAllowed, readPingExclusions, selectCodexPingModel } from "./quotaPingModels.js";
import { recordClaudeAccessFailure } from "@/sse/services/claudeConnectionState.js";
import { recordProviderAccessFailure } from "@/sse/services/providerAccessState.js";
import { isQuotaExhausted, normalizeQuotasToSnapshot } from "@/sse/services/quotaAwareSelection.js";

const C = QUOTA_AUTOPING_CONFIG;
const PROBE_CONCURRENCY = 4;
const CLAUDE_PING_URL = "https://api.anthropic.com/v1/messages?beta=true";
const SESSION_MS = 5 * 60 * 60_000;
const RESET_GRACE_MS = 30 * 60_000;
const PING_PROVIDERS = ["claude", "codex"];

function optedInConnections(settings, provider) {
  const connections = settings?.[C.providers[provider].settingsKey]?.connections;
  return connections && typeof connections === "object" && !Array.isArray(connections) ? connections : null;
}

// Survive Next.js hot reload and keep one scheduler per server process.
const g = (global.__quotaAutoPing ??= {
  interval: null,
  running: false,
  resetCache: {},
  failureCache: {},
});

function canRunTick(state, generation = state.generation || 0) {
  return !state.stopped && !state.draining && !isShuttingDown()
    && (state.generation || 0) === generation;
}

function normalizeResetKey(resetAt) {
  const ms = Date.parse(resetAt);
  return Number.isFinite(ms) ? new Date(Math.floor(ms / 60000) * 60000).toISOString() : null;
}

function dueReset(config, cached, observed, now) {
  const next = Date.parse(observed);
  const previous = Date.parse(cached);
  const due = ms => ms <= now && now - ms <= RESET_GRACE_MS;
  // A revised deadline inside a running session, or a weekly reset in the
  // primary slot, is not an idle five-hour window. Allow one tick of skew.
  const fresh = ms => ms >= now + SESSION_MS - RESET_GRACE_MS && ms <= now + SESSION_MS + C.tickIntervalMs;
  if (config.pingWhenResetAtSlides) {
    const sliding = fresh(previous) && next - previous >= config.resetAtDriftMs;
    return fresh(next) && (due(previous) || sliding) ? observed : null;
  }
  // A missed tick can see only the successor. A stale reading or a small
  // correction into the future does not corroborate that the old reset passed.
  if (due(previous) && (due(next) || fresh(next))) return cached;
  return due(next) ? observed : null;
}

function measured(window) {
  return Number.isFinite(window?.used) && Number.isFinite(window.total) && window.total > 0
    && window.used >= 0 && window.used <= window.total && !window.unlimited;
}

function sessionReset(config, usage, now, cached) {
  const quota = usage?.quotas?.[config.quotaKey];
  if (usage?.stale || usage?.quotaAgeMs != null || usage?.organizationUsage || usage?.error || usage?.message
    || usage?.[ACCESS_DECISION] || usage?.claudeAccessFailure || !measured(quota)
    || (quota.windowSeconds != null && quota.windowSeconds !== SESSION_MS / 1000)) return null;
  // Claude may withdraw the deadline after expiry. Require a previously
  // observed due reset, explicit inactivity and current weekly headroom;
  // a missing timestamp on its own never starts a paid request.
  if (!config.pingWhenResetAtSlides && quota.resetAt === null && quota.isActive === false && quota.used === 0
    && measured(usage.quotas["weekly (7d)"]) && Date.parse(cached) <= now && now - Date.parse(cached) <= RESET_GRACE_MS) return cached;
  const reset = parseQuotaTimestamp(quota.resetAt);
  return reset != null && reset <= now + SESSION_MS + C.tickIntervalMs ? new Date(reset).toISOString() : null;
}

function quotaAllowsPing(provider, config, usage, now) {
  const session = usage.quotas[config.quotaKey];
  if (session.isActive === true || (session.used > 0 && session.isActive !== false)
    || usage.limitReached || usage.quotaRestricted || isQuotaExhausted(session)
    || (provider === "claude" && usage.extraUsage != null && !claudeUsageCreditsOff(usage))) return false;
  for (const [name, value] of Object.entries(usage.quotas)) {
    if (name !== config.quotaKey && (!measured(value) || !(parseQuotaTimestamp(value.resetAt) > now))) return false;
  }
  return !normalizeQuotasToSnapshot(provider, usage, config.pingModel).blockingExhausted;
}

function alreadyAttempted(connection, config, resetAt, now) {
  const attempt = connection.quotaPingAttempt;
  const resetKey = normalizeResetKey(resetAt);
  const matches = previous => normalizeResetKey(previous) === resetKey
    || Math.abs(Date.parse(previous) - Date.parse(resetAt)) <= C.pingLeadMs;
  if (matches(connection.lastPingedResetAt) || connection.lastPingedResetKey === resetKey) return true;
  if (attempt && attempt.status !== "rejected" && matches(attempt.resetAt)) return true;
  if (attempt?.status === "rejected" &&
    (now - Date.parse(attempt.startedAt) < C.failureCooldownMs || attempt.retryAt > now)) return true;
  // A changed reset is not a receipt. Reserve the full session after a
  // possibly charged submission, including an explicitly inactive result.
  if (attempt && !["rejected", "completed", "active"].includes(attempt.status)
    && now - Date.parse(attempt.startedAt) < SESSION_MS) return true;
  if (!config.pingWhenResetAtSlides) {
    return now - Date.parse(connection.lastPingAt) < RESET_GRACE_MS
      || Date.parse(resetAt) - Date.parse(connection.lastPingedResetAt) < SESSION_MS - C.tickIntervalMs;
  }
  // An inactive Codex deadline can slide every minute even after a POST.
  // Never replay a submitted generation just because its receipt was lost.
  return now - Date.parse(connection.lastPingAt) < config.minPingIntervalMs
    || Date.parse(connection.lastPingedResetAt) > now
    || (attempt?.status !== "rejected" && Date.parse(attempt?.resetAt) > now);
}

async function withDeadline(timeoutMs, operation, probes) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException("Auto-ping timed out", "TimeoutError")), timeoutMs);
  timer.unref?.();
  if (probes) {
    probes.add(controller);
    controller.signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  }
  try {
    const result = await operation(controller.signal);
    controller.signal.throwIfAborted();
    return result;
  } finally {
    clearTimeout(timer);
    probes?.delete(controller);
  }
}

function codexAccount(connection) {
  const data = connection.providerSpecificData;
  return data?.workspaceId || data?.chatgptAccountId || data?.accountId;
}

function readUsage(connection, proxy, state) {
  return withDeadline(UPSTREAM_QUOTA_TIMEOUT_MS, signal => {
    if (connection.provider === "claude") return getClaudeUsage(connection.accessToken, proxy, { strict: true, signal });
    return getCodexUsage(connection.accessToken, proxy, { signal, force: true, accountId: codexAccount(connection) });
  }, state.probes ??= new Set());
}

async function rejectedPing(executor, response, signal) {
  if (!response.redirected && [400, 401, 403, 429].includes(response.status)) {
    // The same bounded inspection as routed requests: a 429 may carry a
    // billable receipt, incomplete output, an explicit veto or a longer reset.
    const failure = await parseUpstreamError(response, executor, null, { signal });
    if (failure[ACCESS_DECISION] || failure.claudeAccessFailure) return { ...failure, status: "denied" };
    if (response.status === 429 && !failure.noReplay && !failure.requestScoped && !retryVetoed(response)) {
      return { status: "rejected", retryAt: failure.resetsAtMs };
    }
    return { status: "unconfirmed" };
  }
  if (response.body) {
    // Wait for normal transport cleanup, but a stuck cancel must not retain a
    // scheduler slot past the admitted POST's deadline.
    const stopped = Promise.withResolvers();
    const onAbort = () => stopped.reject(signal.reason);
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      const cancellation = response.body.cancel();
      if (signal.aborted) onAbort();
      await Promise.race([cancellation, stopped.promise]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }
  return { status: "unconfirmed" };
}

async function sendClaudePing(connection, config, proxy, deps, signal) {
  const request = {
    method: "POST", redirect: "error", signal,
    headers: {
      "anthropic-version": ANTHROPIC_API_VERSION,
      "anthropic-beta": "oauth-2025-04-20",
      "Authorization": `Bearer ${connection.accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ model: config.pingModel, max_tokens: config.pingMaxTokens,
      messages: [{ role: "user", content: config.pingText }] }),
  };
  let response;
  try {
    response = await deps.proxyAwareFetch(CLAUDE_PING_URL, request, proxy);
  } catch (error) {
    // Only an initial failed dial is safe to retry. A body reader can also
    // fail with a transport code after the provider accepted the request.
    const code = error?.cause?.code || error?.code;
    if (error?.code !== UPSTREAM_DELIVERY_UNCONFIRMED
      && ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"].includes(code)) return { status: "rejected" };
    throw error;
  }
  if (!response.ok) return rejectedPing({ provider: "claude" }, response, signal);
  const message = await readQuotaJson(response, signal, UPSTREAM_QUOTA_MAX_RESPONSE_BYTES);
  const complete = !response.redirected && response.status === 200 && message.type === "message" && !message.error && Array.isArray(message.content)
    && (message.stop_reason === "end_turn" || message.stop_reason === "max_tokens");
  return { status: complete ? "submitted" : "unconfirmed" };
}

async function sendCodexPing(connection, config, proxyOptions, deps, signal, checkAdmission) {
  const executor = deps.getExecutor("codex");
  const { response } = await executor.execute({
    model: config.pingModel, signal, checkAdmission,
    // An opt-in authorizes one tiny request, not HTTP or SSE startup retries.
    attemptBudget: getAttemptBudget({ settings: { providerAttemptBudget: { codex: { retry: false } } } },
      "codex", config.pingModel),
    stream: true,
    credentials: {
      accessToken: connection.accessToken, connectionId: connection.id, providerSpecificData: connection.providerSpecificData,
    },
    proxyOptions, log: console,
    body: {
      model: config.pingModel,
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: config.pingText }] }],
      instructions: config.pingInstructions,
      max_output_tokens: config.pingMaxTokens,
      reasoning: { effort: config.pingReasoningEffort },
      store: false, stream: true,
    },
  });
  if (!response.ok) return rejectedPing(executor, response, signal);
  // Drain to EOF first: an HTTP 200 can carry a failed or truncated response.
  const bytes = await readMediaBody(response, { signal, maxBytes: UPSTREAM_QUOTA_MAX_RESPONSE_BYTES, timeoutMs: C.tickIntervalMs });
  if (response.status !== 200 || response.redirected || !completeErrorFraming(response, bytes.byteLength)) return { status: "unconfirmed" };
  let completed = false;
  let invalid = false;
  let responseId;
  const parser = createSSEParser({ responses: true, onUnknownField: () => { invalid = true; } });
  const consume = event => {
    const frame = parseSSEEvent(event);
    if (event.data.trim() === "[DONE]") return completed;
    const type = frame.type ?? event.event;
    const id = frame.response?.id ?? frame.response_id;
    if (id != null && (typeof id !== "string" || !id || (responseId && responseId !== id))) return false;
    responseId ??= id;
    if (completed || frame.error || frame.response?.error || (event.event && frame.type && event.event !== frame.type)
      || ["error", "response.failed", "response.incomplete", "response.cancelled"].includes(type)) return false;
    if (type === "response.completed" || type === "response.done") {
      if (frame.response?.status !== "completed") return false;
      completed = true;
    }
    return true;
  };
  for (const event of parser.feed(bytes)) if (!consume(event)) return { status: "unconfirmed" };
  for (const event of parser.end()) if (!consume(event)) return { status: "unconfirmed" };
  return { status: completed && !invalid ? "completed" : "unconfirmed" };
}

function eligible(connection, provider, id) {
  // Warm-ups bypass normal selection. Apply every operator and account gate
  // again to the actual dispatch row, including a pause added while waiting.
  return connection?.id === id && connection.provider === provider && connection.isActive === true
    && connection.authType === "oauth" && connection.quotaCaps == null && !isConnectionPaused(connection)
    && !connection.manuallyDisabled && routableAccount(connection) && !(new Date(connection.rateLimitedUntil).getTime() > Date.now());
}

function sameCredentials(a, b) {
  return a.accessToken === b.accessToken && a.refreshToken === b.refreshToken && a.idToken === b.idToken
    && a.apiKey === b.apiKey && a.projectId === b.projectId
    && a.credentialEpoch === b.credentialEpoch && a._writeFence?.importRevision === b._writeFence?.importRevision
    && a.expiresAt === b.expiresAt && a.tokenExpiresAt === b.tokenExpiresAt && a.lastRefreshAt === b.lastRefreshAt
    && JSON.stringify(a.providerSpecificData) === JSON.stringify(b.providerSpecificData);
}

async function resolvePingPolicy(connection, deps) {
  const data = connection.providerSpecificData;
  const pool = data?.proxyPoolId ?? data?.connectionProxyPoolId;
  const resolved = await deps.resolveConnectionProxyConfig(pool && data.proxyPoolId == null ? { ...data, proxyPoolId: pool } : data);
  if (!resolved || resolved.source === "error") return null;
  const policy = getAccountRoutingPolicy(connection, resolved);
  // The shared resolver may offer a legacy proxy when the selected pool
  // disappears. That is not the route authorized for an automatic request.
  if (pool && pool !== "__none__" && (policy.proxyPoolId !== pool || resolved.source === "legacy"
    || (!policy.vercelRelayUrl && !(policy.connectionProxyEnabled && policy.connectionProxyUrl)))) return null;
  if (policy.connectionProxyEnabled && !policy.connectionProxyUrl && !policy.vercelRelayUrl) return null;
  return policy;
}

function pingFields(row) {
  return {
    quotaPingAttempt: row.quotaPingAttempt, quotaCaps: row.quotaCaps, pausedUntil: row.pausedUntil,
    lastPingAt: row.lastPingAt, lastPingedResetAt: row.lastPingedResetAt, lastPingedResetKey: row.lastPingedResetKey,
  };
}

async function recordDenial(row, result) {
  if (row.provider === "claude" && result?.claudeAccessFailure && result.claudeAccessFailure !== CLAUDE_ACCESS.refused) {
    await recordClaudeAccessFailure(row.id, result.claudeAccessFailure, row._writeFence);
  } else if (result?.[ACCESS_DECISION]) {
    await recordProviderAccessFailure(row.id, result[ACCESS_DECISION], row._writeFence);
  }
}

async function pingConnection(id, provider, deps, state, canContinue) {
  let config = C.providers[provider];
  const key = `${provider}:${id}`;
  const optedIn = settings => optedInConnections(settings, provider)?.[id] === true;
  const conn = await deps.getProviderConnectionById(id);
  if (!canContinue() || !eligible(conn, provider, id) || (!conn.accessToken && !conn.refreshToken)) {
    delete state.resetCache[key];
    return;
  }
  const owner = catalogIdentity(conn);
  const owners = state.owners ??= {};
  if (owners[key] && owners[key] !== owner) {
    delete state.resetCache[key];
    delete state.failureCache[key];
  }
  owners[key] = owner;
  const previous = conn.quotaPingAttempt;
  const previousReset = parseQuotaTimestamp(previous?.resetAt);
  // Recover a definite rejection on process restart, but never transfer
  // authorization from another imported registration or a replacement grant.
  const cached = !config.pingWhenResetAtSlides && previous?.status === "rejected"
    && previous.importRevision != null && previous.importRevision === conn._writeFence?.importRevision
    && previous.credentialEpoch === conn.credentialEpoch && previousReset <= Date.now()
    && Date.now() - previousReset <= RESET_GRACE_MS ? previous.resetAt : state.resetCache[key];
  if (!config.pingWhenResetAtSlides && Date.now() < Date.parse(cached) - C.refreshAheadMs) return;
  if (Date.now() - state.failureCache[key] < C.failureCooldownMs) return;

  let disabled = await readPingExclusions(provider);
  const candidates = pingCandidates(conn, config, disabled);
  if (!candidates.size || !canContinue()) {
    delete state.resetCache[key];
    return;
  }
  const admitted = row => {
    if (!canContinue() || !eligible(row, provider, id)) return false;
    if (config.pingModel) return pingModelAllowed(row, config.pingModel, disabled);
    for (const model of candidates) if (pingModelAllowed(row, model, disabled)) return true;
    return false;
  };
  const proxy = await resolvePingPolicy(conn, deps);
  if (!proxy || !canContinue() || !optedIn(await deps.getSettings()) || !canContinue()) return;
  disabled = await readPingExclusions(provider);
  if (!admitted(conn)) return;
  const { connection, refreshed } = await deps.refreshAndUpdateCredentials(conn, false, proxy,
    latest => admitted(latest) && sameCredentials(latest, conn));
  if (!admitted(connection) || !connection.accessToken || (!refreshed && !sameCredentials(connection, conn))
    || connection.credentialEpoch !== conn.credentialEpoch || connection._writeFence?.importRevision !== conn._writeFence?.importRevision
    || connection.projectId !== conn.projectId || JSON.stringify(connection.providerSpecificData) !== JSON.stringify(conn.providerSpecificData)) return;
  if (refreshed) owners[key] = catalogIdentity(connection);

  async function currentRow() {
    if (!canContinue()) return null;
    if (proxy.proxyPoolId && JSON.stringify(proxy) !== JSON.stringify(await resolvePingPolicy(conn, deps))) return null;
    if (!canContinue() || !optedIn(await deps.getSettings()) || !canContinue()) return null;
    disabled = await readPingExclusions(provider);
    if (!canContinue()) return null;
    const row = await deps.getProviderConnectionById(id);
    if (!admitted(row) || !sameCredentials(row, connection) || row.lastUsedAt !== connection.lastUsedAt
      || row.consecutiveUseCount !== connection.consecutiveUseCount) return null;
    const expiry = getCredentialExpiryMs(row);
    return expiry == null || expiry > Date.now() ? row : null;
  }

  if (!await currentRow() || !canContinue()) return;
  let usage = await readUsage(connection, proxy, state);
  const observedAt = Date.now();
  let current = await currentRow();
  if (!current || !canContinue()) return;
  const observed = sessionReset(config, usage, observedAt, cached);
  if (!observed) {
    await recordDenial(current, usage);
    state.failureCache[key] = Date.now();
    console.warn(`[AutoPing] ${provider}:${id}: no reliable session observation; generation skipped`);
    return;
  }
  state.resetCache[key] = observed;
  const resetAt = dueReset(config, cached, observed, observedAt);
  let lease;
  const stillDue = () => {
    const now = Date.now();
    return (!lease || lease.isCurrent()) && now >= observedAt && now - observedAt < C.tickIntervalMs
      && dueReset(config, cached, observed, now) === resetAt && quotaAllowsPing(provider, config, usage, now);
  };
  if (!resetAt || alreadyAttempted(current, config, resetAt, observedAt) || !stillDue()) return;

  if (provider === "codex") {
    let catalog;
    try {
      catalog = await withDeadline(MODEL_CATALOG_TIMEOUT_MS, signal => resolveCodexModels(current, {
        signal, forceRefresh: true, proxyOptions: proxy, importRevision: current._writeFence?.importRevision,
        fetchFn: deps.proxyAwareFetch, isCurrent: currentRow,
      }), state.probes);
    } catch (error) {
      const decision = catalogDenial(error);
      if (decision) {
        const latest = await currentRow();
        if (latest && canContinue()) await recordDenial(latest, decision);
      }
      throw error;
    }
    if (!canContinue()) return;
    const selected = selectCodexPingModel(catalog, candidates, config);
    if (!selected) {
      state.failureCache[key] = Date.now();
      console.warn(`[AutoPing] ${key}: no eligible live model; generation skipped`);
      return;
    }
    config = selected;
    current = await currentRow();
    if (!current || !canContinue() || !stillDue() || alreadyAttempted(current, config, resetAt, Date.now())) return;
    // Do not overlap an explicit credit redemption, even through another
    // alias of this workspace. No SQLite transaction spans a network call.
    lease = acquireCodexResetLease(getAdapterSync(), current, codexAccount(current), Date.now() + 2 * C.tickIntervalMs);
    if (!lease) return;
  }

  try {
    if (lease) {
      // Catalog reads and an intervening credit redemption can both outlive
      // the first measurement. Confirm the same idle window under the lease.
      if (!stillDue() || !canContinue()) return;
      usage = await readUsage(current, proxy, state);
      current = await currentRow();
      if (!current || !canContinue()) return;
      const confirmed = sessionReset(config, usage, Date.now());
      if (!confirmed) {
        await recordDenial(current, usage);
        state.failureCache[key] = Date.now();
        return;
      }
      if (Math.abs(Date.parse(confirmed) - Date.parse(observed)) > C.pingLeadMs
        || !stillDue() || alreadyAttempted(current, config, resetAt, Date.now())) return;
    }
    return await dispatchPing({ current, config, proxy, resetAt, currentRow, admitted, stillDue, state, deps, canContinue });
  } finally {
    lease?.release();
  }
}

async function dispatchPing({ current, config, proxy, resetAt, currentRow, admitted, stillDue, state, deps, canContinue }) {
  const { id, provider } = current;
  const key = `${provider}:${id}`;
  // Claim before dispatch, not after HTTP. Concurrent workers compare the
  // same row under SQLite's writer lock. A lost receipt stays unconfirmed for
  // this cycle, never a successful reset and never a reason to replay a POST.
  const expected = current._writeFence;
  const attempt = {
    resetAt, startedAt: new Date().toISOString(), status: "unconfirmed", model: config.pingModel,
    importRevision: expected?.importRevision, credentialEpoch: current.credentialEpoch,
  };
  const expectedValues = pingFields(current);
  const claimed = await deps.updateProviderConnection(id, { quotaPingAttempt: attempt }, {
    expected, expectedValues: { ...expectedValues, lastUsedAt: current.lastUsedAt, consecutiveUseCount: current.consecutiveUseCount },
    resolveHealth: (row, patch) => admitted(row) && stillDue() ? patch : null,
  });
  if (!claimed) return;
  const finish = patch => deps.updateProviderConnection(id, patch, {
    expected, expectedValues: { ...expectedValues, quotaPingAttempt: attempt },
  });
  let ready, outcome;
  let notSent = true;
  async function checkAdmission() {
    // BaseExecutor repeats this gate after its asynchronous preparation.
    notSent = true;
    const row = await currentRow();
    if (!row || !canContinue() || !stillDue() || JSON.stringify(row.quotaPingAttempt) !== JSON.stringify(attempt)
      || row.lastPingAt !== expectedValues.lastPingAt || row.lastPingedResetAt !== expectedValues.lastPingedResetAt
      || row.lastPingedResetKey !== expectedValues.lastPingedResetKey) return false;
    ready = row;
    notSent = false;
    return true;
  }
  try {
    if (!await checkAdmission()) return;
    const send = provider === "claude" ? sendClaudePing : sendCodexPing;
    outcome = await withDeadline(C.tickIntervalMs, signal => send(ready, config, proxy, deps, signal, checkAdmission));
  } finally {
    // Roll back only a known pre-delivery refusal. A lost response, timeout
    // or interrupted body leaves the claim in place, even across restarts.
    if (notSent) await deps.updateProviderConnection(id, { quotaPingAttempt: current.quotaPingAttempt ?? null }, {
      expected, expectedValues: { quotaPingAttempt: attempt },
    });
  }
  if (!canContinue()) return;
  if (outcome.status === "submitted") {
    // A Haiku 200 may be billed while the session remains inactive. Verify
    // once with a fresh, read-only probe; never substitute a different model.
    const check = await currentRow();
    if (!check || !canContinue()) return;
    const verification = await readUsage(check, proxy, state);
    const latest = await currentRow();
    if (!latest || !canContinue()) return;
    await recordDenial(latest, verification);
    const session = verification?.quotas?.[config.quotaKey];
    const next = sessionReset(config, verification, Date.now());
    if (session?.isActive === true && Date.parse(next) > Date.now()) {
      outcome.status = "active";
      state.resetCache[key] = next;
    } else outcome.status = session?.isActive === false ? "inactive" : "unconfirmed";
  }
  if (!canContinue()) return;
  const status = outcome.status;
  if (status === "rejected") {
    state.failureCache[key] = Date.now();
    state.resetCache[key] = resetAt;
  }
  if (status !== "active" && status !== "completed") {
    console.warn(`[AutoPing] ${provider}:${id}: ${status}; session activation not confirmed`);
    if (status !== "unconfirmed") {
      await finish({ quotaPingAttempt: { ...attempt, status, ...(outcome.retryAt && { retryAt: outcome.retryAt }) } });
    }
    if (canContinue()) await recordDenial(ready, outcome);
    return;
  }
  delete state.failureCache[key];
  const result = await finish({
    quotaPingAttempt: { ...attempt, status }, lastPingedResetAt: resetAt,
    lastPingedResetKey: normalizeResetKey(resetAt), lastPingAt: new Date().toISOString(),
  });
  if (result) console.log(`[AutoPing] ${provider}:${id}: ${status} (reset ${resetAt})`);
}

function createDefaultDeps() {
  return { getSettings, getProviderConnectionById, updateProviderConnection, resolveConnectionProxyConfig,
    refreshAndUpdateCredentials, proxyAwareFetch, getExecutor };
}

export function runQuotaAutoPingTick(deps = createDefaultDeps(), state = g) {
  if (!canRunTick(state)) return Promise.resolve();
  if (state.running) return state.activeTick || Promise.resolve();
  state.running = true;
  const generation = state.generation || 0;
  const imported = getDbImportGeneration();
  if (state.imported != null && state.imported !== imported) {
    state.resetCache = {};
    state.failureCache = {};
    state.owners = {};
  }
  state.imported = imported;
  const task = runTick(deps, state, () => canRunTick(state, generation) && imported === getDbImportGeneration());
  state.activeTick = task;
  task.finally(() => {
    state.running = false;
    if (state.activeTick === task) state.activeTick = null;
  }).catch(() => {});
  return task;
}

async function runTick(deps, state, canContinue) {
  try {
    const settings = await deps.getSettings();
    if (!canContinue()) return;
    const targets = [];
    const active = new Set();
    for (const provider of PING_PROVIDERS) {
      const enabled = optedInConnections(settings, provider);
      if (!enabled) continue;
      for (const id of Object.keys(enabled)) {
        if (enabled[id] !== true) continue;
        active.add(`${provider}:${id}`);
        targets.push({ provider, id });
      }
    }
    for (const cache of [state.resetCache, state.failureCache, state.owners]) {
      if (cache) for (const key of Object.keys(cache)) if (!active.has(key)) delete cache[key];
    }
    // A worker owns its slot through body disposal and the final write.
    let next = 0;
    async function worker() {
      while (next < targets.length && canContinue()) {
        const { provider, id } = targets[next++];
        try {
          await pingConnection(id, provider, deps, state, canContinue);
        } catch (error) {
          if (!canContinue()) return;
          const key = `${provider}:${id}`;
          if (error?.code === "STALE_CONNECTION_WRITE") delete state.resetCache[key];
          else state.failureCache[key] = Date.now();
          console.warn(`[AutoPing] ${key}: ${error?.code === "STALE_CONNECTION_WRITE" ? "account changed" : "observation or delivery unconfirmed"}`);
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(PROBE_CONCURRENCY, targets.length) }, worker));
  } catch {
    console.warn("[AutoPing] settings unavailable");
  }
}

export function startQuotaAutoPing() {
  if (g.interval || g.draining || isShuttingDown()) return;
  g.stopped = false;
  console.log("[AutoPing] scheduler started");
  runQuotaAutoPingTick().catch(() => {});
  g.interval = setInterval(() => { runQuotaAutoPingTick().catch(() => {}); }, C.tickIntervalMs);
  if (g.interval.unref) g.interval.unref();
}

export function stopQuotaAutoPing({ drain = false } = {}) {
  g.stopped = true;
  if (drain) g.draining = true;
  g.generation = (g.generation || 0) + 1;
  if (g.probes) for (const probe of g.probes) probe.abort();
  if (g.interval) {
    clearInterval(g.interval);
    g.interval = null;
    console.log("[AutoPing] scheduler stopped");
  }
  return g.activeTick || Promise.resolve();
}

export function configureQuotaAutoPing(settings) {
  const enabled = PING_PROVIDERS.some(provider => Object.values(optedInConnections(settings, provider) || {}).includes(true));
  if (enabled) return startQuotaAutoPing();
  return stopQuotaAutoPing();
}
