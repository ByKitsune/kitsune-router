// One opted-in warm-up per observed session reset. A successful HTTP response
// alone does not establish that a subscription window was activated.
import "open-sse/index.js";

import { createHash } from "node:crypto";
import { getSettings, getProviderConnectionById, updateProviderConnection } from "@/lib/localDb";
import { UPSTREAM_QUOTA_MAX_RESPONSE_BYTES, UPSTREAM_QUOTA_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
import { getAttemptBudget } from "open-sse/services/attemptBudget.js";
import { getModelLockUntil, retryAfterDateMs } from "open-sse/services/accountFallback.js";
import { getCredentialExpiryMs } from "open-sse/services/oauthCredentialManager.js";
import { CLAUDE_ACCESS, classifyClaudeRequestDenial } from "open-sse/services/claudeAccountPolicy.js";
import { ACCESS_DECISION, classifyProviderAccess } from "open-sse/services/providerAccess.js";
import { getClaudeUsage } from "open-sse/services/usage/claude.js";
import { getCodexUsage } from "open-sse/services/usage/codex.js";
import { readQuotaJson } from "open-sse/services/usage/shared.js";
import { getExecutor } from "open-sse/executors/index.js";
import { ANTHROPIC_API_VERSION } from "open-sse/providers/shared.js";
import { getAccountRoutingPolicy } from "open-sse/utils/accountTransport.js";
import { readMediaBody } from "open-sse/utils/mediaBody.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { createSSEParser, parseSSEEvent } from "open-sse/utils/sse.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { refreshAndUpdateCredentials } from "@/app/api/usage/[connectionId]/route.js";
import { QUOTA_AUTOPING_CONFIG } from "@/shared/constants/config";
import { isShuttingDown } from "@/lib/shutdownLifecycle.js";
import { isConnectionPaused } from "@/shared/utils/quotaCaps.js";
import { isConnectionModelEnabled, routableAccount } from "@/shared/utils/enabledModels.js";
import { recordClaudeAccessFailure } from "@/sse/services/claudeConnectionState.js";
import { recordProviderAccessFailure } from "@/sse/services/providerAccessState.js";
import { isQuotaExhausted, normalizeQuotasToSnapshot } from "@/sse/services/quotaAwareSelection.js";

const C = QUOTA_AUTOPING_CONFIG;
const PROBE_CONCURRENCY = 4;
const CLAUDE_PING_URL = "https://api.anthropic.com/v1/messages?beta=true";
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
  if (config.pingWhenResetAtSlides) {
    return next > now && next - previous >= config.resetAtDriftMs ? observed : null;
  }
  // Do not spend before the actual reset, or catch up a long-dead window
  // after downtime. A tick can miss the deadline and see only its successor.
  const due = ms => ms <= now && now - ms <= RESET_GRACE_MS;
  if (due(previous)) return cached;
  return due(next) ? observed : null;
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
  if (!config.pingWhenResetAtSlides) {
    // A drifting inactive deadline must not cause a second spend within
    // the catch-up period, even after a restart or a lost receipt.
    return now - Date.parse(connection.lastPingAt) < RESET_GRACE_MS
      || (attempt?.status !== "rejected" && now - Date.parse(attempt?.startedAt) < RESET_GRACE_MS);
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

function readUsage(connection, proxy, state) {
  return withDeadline(UPSTREAM_QUOTA_TIMEOUT_MS, signal => {
    if (connection.provider === "claude") return getClaudeUsage(connection.accessToken, proxy, { strict: true, signal });
    const data = connection.providerSpecificData;
    return getCodexUsage(connection.accessToken, proxy, {
      signal, force: true, accountId: data?.workspaceId || data?.chatgptAccountId || data?.accountId,
    });
  }, state.probes ??= new Set());
}

async function rejectedPing(provider, response, signal) {
  if (response.status === 401 || response.status === 403) {
    const body = await readQuotaJson(response, signal, UPSTREAM_QUOTA_MAX_RESPONSE_BYTES);
    const reason = provider === "claude" ? { claudeAccessFailure: classifyClaudeRequestDenial(response.status, body) }
      : classifyProviderAccess(provider, response.status, body);
    return { ...reason, status: "denied" };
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
  if (response.status !== 429) return { status: "unconfirmed" };
  return { status: "rejected", retryAt: retryAfterDateMs(response.headers.get("retry-after")) };
}

async function sendClaudePing(connection, config, proxy, deps, signal) {
  const response = await deps.proxyAwareFetch(CLAUDE_PING_URL, {
    method: "POST", redirect: "error", signal,
    headers: {
      "anthropic-version": ANTHROPIC_API_VERSION,
      "anthropic-beta": "oauth-2025-04-20",
      "Authorization": `Bearer ${connection.accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ model: config.pingModel, max_tokens: config.pingMaxTokens,
      messages: [{ role: "user", content: config.pingText }] }),
  }, proxy);
  if (!response.ok) return rejectedPing("claude", response, signal);
  const message = await readQuotaJson(response, signal, UPSTREAM_QUOTA_MAX_RESPONSE_BYTES);
  const complete = response.status === 200 && message.type === "message" && !message.error && Array.isArray(message.content)
    && (message.stop_reason === "end_turn" || message.stop_reason === "max_tokens");
  return { status: complete ? "submitted" : "unconfirmed" };
}

async function sendCodexPing(connection, config, proxyOptions, deps, signal) {
  const { response } = await deps.getExecutor("codex").execute({
    model: config.pingModel, signal,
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
      reasoning: config.pingReasoningEffort ? { effort: config.pingReasoningEffort, summary: "auto" } : undefined,
      store: false, stream: true,
    },
  });
  if (!response.ok) return rejectedPing("codex", response, signal);
  // Drain to EOF first: an HTTP 200 can carry a failed or truncated response.
  const bytes = await readMediaBody(response, { signal, maxBytes: UPSTREAM_QUOTA_MAX_RESPONSE_BYTES, timeoutMs: C.tickIntervalMs });
  const length = response.headers.get("content-length");
  const encoding = response.headers.get("content-encoding");
  if (response.status !== 200 || response.redirected || response.headers.has("content-range")
    || ((!encoding || encoding.toLowerCase() === "identity") && length != null
      && (!/^\d+$/.test(length) || Number(length) !== bytes.byteLength))) return { status: "unconfirmed" };
  const parser = createSSEParser({ responses: true });
  let completed = false;
  const consume = event => {
    const frame = parseSSEEvent(event);
    if (frame.error || frame.response?.error || event.event === "error" || frame.type === "error"
      || ["response.failed", "response.incomplete", "response.cancelled"].includes(frame.type)) return false;
    if (frame.type === "response.completed" || frame.type === "response.done") {
      if (completed || frame.response?.status !== "completed") return false;
      completed = true;
    }
    return true;
  };
  const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  for (const event of parser.feed(text)) if (!consume(event)) return { status: "unconfirmed" };
  for (const event of parser.end()) if (!consume(event)) return { status: "unconfirmed" };
  return { status: completed ? "completed" : "unconfirmed" };
}

function eligible(connection, provider, id, model) {
  // Warm-ups bypass normal selection. Apply every operator and account gate
  // again to the actual dispatch row, including a pause added while waiting.
  return connection?.id === id && connection.provider === provider && connection.isActive === true
    && connection.authType === "oauth" && connection.quotaCaps == null && !isConnectionPaused(connection)
    && routableAccount(connection) && !(new Date(connection.rateLimitedUntil).getTime() > Date.now())
    && !getModelLockUntil(connection, model) && isConnectionModelEnabled(connection, provider, model);
}

function sameCredentials(a, b) {
  return a.accessToken === b.accessToken && a.refreshToken === b.refreshToken && a.idToken === b.idToken
    && a.credentialEpoch === b.credentialEpoch && a._writeFence?.importRevision === b._writeFence?.importRevision
    && a.expiresAt === b.expiresAt && a.tokenExpiresAt === b.tokenExpiresAt && a.lastRefreshAt === b.lastRefreshAt
    && JSON.stringify(a.providerSpecificData) === JSON.stringify(b.providerSpecificData);
}

function observationOwner(row) {
  return createHash("sha256").update(JSON.stringify([row._writeFence?.importRevision, row.credentialEpoch,
    row.accessToken, row.refreshToken, row.idToken, row.providerSpecificData])).digest("hex");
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
  const config = C.providers[provider];
  const key = `${provider}:${id}`;
  const admitted = row => canContinue() && eligible(row, provider, id, config.pingModel);
  const optedIn = settings => optedInConnections(settings, provider)?.[id] === true;
  const conn = await deps.getProviderConnectionById(id);
  if (!admitted(conn) || (!conn.accessToken && !conn.refreshToken)) {
    delete state.resetCache[key];
    return;
  }
  const owner = observationOwner(conn);
  const owners = state.owners ??= {};
  if (owners[key] && owners[key] !== owner) {
    delete state.resetCache[key];
    delete state.failureCache[key];
  }
  owners[key] = owner;
  const cached = state.resetCache[key];
  if (!config.pingWhenResetAtSlides && Date.now() < Date.parse(cached) - C.refreshAheadMs) return;
  if (Date.now() - state.failureCache[key] < C.failureCooldownMs) return;

  const resolvePolicy = async () => getAccountRoutingPolicy(conn, await deps.resolveConnectionProxyConfig(conn.providerSpecificData));
  const proxy = await resolvePolicy();
  if (!canContinue() || !optedIn(await deps.getSettings()) || !canContinue()) return;
  const { connection, refreshed } = await deps.refreshAndUpdateCredentials(conn, false, proxy,
    latest => admitted(latest) && sameCredentials(latest, conn));
  if (!admitted(connection) || !connection.accessToken || (!refreshed && !sameCredentials(connection, conn))
    || connection.credentialEpoch !== conn.credentialEpoch || connection._writeFence?.importRevision !== conn._writeFence?.importRevision
    || JSON.stringify(connection.providerSpecificData) !== JSON.stringify(conn.providerSpecificData)) return;
  if (refreshed) owners[key] = observationOwner(connection);

  async function currentRow() {
    if (!canContinue()) return null;
    if (proxy.proxyPoolId && JSON.stringify(proxy) !== JSON.stringify(await resolvePolicy())) return null;
    if (!canContinue() || !optedIn(await deps.getSettings()) || !canContinue()) return null;
    const row = await deps.getProviderConnectionById(id);
    if (!admitted(row) || !sameCredentials(row, connection)) return null;
    const expiry = getCredentialExpiryMs(row);
    return expiry == null || expiry > Date.now() ? row : null;
  }

  if (!await currentRow() || !canContinue()) return;
  const usage = await readUsage(connection, proxy, state);
  const current = await currentRow();
  if (!current || !canContinue()) return;
  const quota = usage?.quotas?.[config.quotaKey];
  const observed = quota?.resetAt;
  if (!Number.isFinite(Date.parse(observed)) || !Number.isFinite(quota?.used)) {
    await recordDenial(current, usage);
    state.failureCache[key] = Date.now();
    console.warn(`[AutoPing] ${provider}:${id}: no reliable session observation; generation skipped`);
    return;
  }
  const now = Date.now();
  state.resetCache[key] = observed;
  const resetAt = dueReset(config, cached, observed, now);
  if (!resetAt || alreadyAttempted(current, config, resetAt, now) || quota.isActive === true) return;
  if (usage.limitReached === true || isQuotaExhausted(quota)
    || Object.entries(usage.quotas).some(([name, value]) => !value || (name !== config.quotaKey && Date.parse(value.resetAt) <= now))
    || normalizeQuotasToSnapshot(provider, usage, config.pingModel).blockingExhausted) {
    console.warn(`[AutoPing] ${provider}:${id}: quota exhausted or unconfirmed; generation skipped`);
    return;
  }

  // Claim before dispatch, not after HTTP. Concurrent workers compare the
  // same row under SQLite's writer lock. A lost receipt stays unconfirmed for
  // this cycle, never a successful reset and never a reason to replay a POST.
  const attempt = { resetAt, startedAt: new Date(now).toISOString(), status: "unconfirmed" };
  const expected = current._writeFence;
  const expectedValues = pingFields(current);
  const claimed = await deps.updateProviderConnection(id, { quotaPingAttempt: attempt }, {
    expected, expectedValues, resolveHealth: (row, patch) => admitted(row) ? patch : null,
  });
  if (!claimed) return;
  const finish = patch => deps.updateProviderConnection(id, patch, {
    expected, expectedValues: { ...expectedValues, quotaPingAttempt: attempt },
  });
  let ready;
  try {
    ready = await currentRow();
    if (!ready || !canContinue() || JSON.stringify(ready.quotaPingAttempt) !== JSON.stringify(attempt)) {
      ready = null;
      return;
    }
  } finally {
    // No delivery occurred. An intervening cap or pause must not leave a
    // reservation behind. Never clear a replacement's or successor's claim.
    if (!ready) await deps.updateProviderConnection(id, { quotaPingAttempt: current.quotaPingAttempt ?? null }, {
      expected, expectedValues: { quotaPingAttempt: attempt },
    });
  }

  let outcome;
  try {
    const send = provider === "claude" ? sendClaudePing : sendCodexPing;
    outcome = await withDeadline(C.tickIntervalMs, signal => send(ready, config, proxy, deps, signal));
  } catch (error) {
    if (!canContinue()) return;
    const code = error?.cause?.code || error?.code;
    if (!["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "UND_ERR_CONNECT_TIMEOUT"].includes(code)) throw error;
    outcome = { status: "rejected" };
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
    if (session?.isActive === true && Date.parse(session.resetAt) > Date.now()) {
      outcome.status = "active";
      state.resetCache[key] = session.resetAt;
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
  const task = runTick(deps, state, () => canRunTick(state, generation));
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
