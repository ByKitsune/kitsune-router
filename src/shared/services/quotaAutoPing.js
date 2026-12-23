// Quota auto-ping scheduler: warms 5h windows by sending tiny opt-in requests right after reset.
import "open-sse/index.js";

import { getSettings, getProviderConnectionById, updateProviderConnection } from "@/lib/localDb";
import { UPSTREAM_QUOTA_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
import { getAttemptBudget } from "open-sse/services/attemptBudget.js";
import { getClaudeUsage } from "open-sse/services/usage/claude.js";
import { getCodexUsage } from "open-sse/services/usage/codex.js";
import { getExecutor } from "open-sse/executors/index.js";
import { CLAUDE_CLI_SPOOF_HEADERS } from "open-sse/providers/shared.js";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { refreshAndUpdateCredentials } from "@/app/api/usage/[connectionId]/route.js";
import { QUOTA_AUTOPING_CONFIG } from "@/shared/constants/config";
import { isShuttingDown } from "@/lib/shutdownLifecycle.js";

const C = QUOTA_AUTOPING_CONFIG;
const PROBE_CONCURRENCY = 4;
const CLAUDE_PING_URL = "https://api.anthropic.com/v1/messages?beta=true";

const providerHandlers = {
  claude: {
    // Claude owns its deadline and shares this read with the dashboard. A
    // scheduler stop must not cancel another consumer's in-flight observation.
    getUsage: (connection, proxy) => getClaudeUsage(connection.accessToken, proxy),
    sendPing: sendClaudePing,
  },
  codex: {
    getUsage(connection, proxy, state) {
      const data = connection.providerSpecificData;
      return withDeadline(UPSTREAM_QUOTA_TIMEOUT_MS, signal => getCodexUsage(connection.accessToken, proxy, {
        signal, force: true, accountId: data?.workspaceId || data?.chatgptAccountId || data?.accountId,
      }), state.probes ??= new Set());
    },
    sendPing: sendCodexPing,
  },
};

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

function cacheKey(provider, connectionId) {
  return `${provider}:${connectionId}`;
}

function normalizeResetKey(resetAt) {
  const ms = new Date(resetAt).getTime();
  if (!Number.isFinite(ms)) return resetAt;
  return new Date(Math.floor(ms / 60000) * 60000).toISOString();
}

function getResetDriftMs(previousResetAt, nextResetAt) {
  const previousMs = new Date(previousResetAt).getTime();
  const nextMs = new Date(nextResetAt).getTime();
  if (!Number.isFinite(previousMs) || !Number.isFinite(nextMs)) return 0;
  return nextMs - previousMs;
}

function toFiniteNumber(value, fallback = null) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function isQuotaExhausted(quota) {
  if (!quota || quota.unlimited === true) return false;
  const remaining = toFiniteNumber(quota.remaining);
  if (remaining !== null) return remaining <= 0;

  const used = toFiniteNumber(quota.used);
  const total = toFiniteNumber(quota.total);
  return total !== null && total > 0 && used !== null && used >= total;
}

function wasPingedRecently(connection, intervalMs, nowMs = Date.now()) {
  if (!intervalMs) return false;
  const lastPingAtMs = new Date(connection.lastPingAt).getTime();
  return Number.isFinite(lastPingAtMs) && nowMs - lastPingAtMs < intervalMs;
}

function isBlockingQuotaName(name, sessionKey) {
  if (name === sessionKey) return false;
  return !String(name).toLowerCase().includes("session");
}

function hasExhaustedBlockingQuota(quotas, sessionKey) {
  return Object.entries(quotas || {}).some(([name, quota]) => isBlockingQuotaName(name, sessionKey) && isQuotaExhausted(quota));
}

function shouldPingForReset(providerConfig, cachedReset, resetAt, now) {
  if (providerConfig.pingWhenResetAtSlides) {
    return Boolean(cachedReset) && getResetDriftMs(cachedReset, resetAt) >= (providerConfig.resetAtDriftMs || 0);
  }

  const resetMs = new Date(resetAt).getTime();
  return Number.isFinite(resetMs) && now >= resetMs - C.pingLeadMs;
}

function buildProxyOptions(cfg) {
  return {
    connectionProxyEnabled: cfg.connectionProxyEnabled === true,
    connectionProxyUrl: cfg.connectionProxyUrl || "",
    connectionNoProxy: cfg.connectionNoProxy || "",
    vercelRelayUrl: cfg.vercelRelayUrl || "",
    strictProxy: cfg.strictProxy === true,
  };
}

async function withDeadline(timeoutMs, operation, probes) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException("Auto-ping timed out", "TimeoutError")), timeoutMs);
  timer.unref?.();
  probes?.add(controller);
  try {
    const result = await operation(controller.signal);
    controller.signal.throwIfAborted();
    return result;
  } finally {
    clearTimeout(timer);
    probes?.delete(controller);
  }
}

async function sendClaudePing(connection, providerConfig, proxyOptions, deps, signal) {
  const res = await deps.proxyAwareFetch(CLAUDE_PING_URL, {
    method: "POST",
    redirect: "error",
    signal,
    headers: {
      ...CLAUDE_CLI_SPOOF_HEADERS,
      "Authorization": `Bearer ${connection.accessToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      model: providerConfig.pingModel,
      max_tokens: providerConfig.pingMaxTokens,
      messages: [{ role: "user", content: providerConfig.pingText }],
    }),
  }, proxyOptions);
  await drainResponseBody(res, signal);
  return res.ok;
}

function buildCodexPingInput(text) {
  return [{
    type: "message",
    role: "user",
    content: [{ type: "input_text", text }],
  }];
}

async function drainResponseBody(response, signal) {
  const reader = response?.body?.getReader?.();
  if (!reader) {
    if (typeof response?.text === "function") await response.text();
    return;
  }

  let cancellation;
  const cancel = () => { cancellation ??= reader.cancel(signal.reason).catch(() => {}); };
  if (signal.aborted) cancel();
  else signal.addEventListener("abort", cancel, { once: true });
  try {
    while (true) {
      const { done } = await reader.read();
      if (done) return;
    }
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
    if (cancellation) await cancellation;
    reader.releaseLock?.();
  }
}

async function sendCodexPing(connection, providerConfig, proxyOptions, deps, signal) {
  const executor = deps.getExecutor("codex");
  const { response } = await executor.execute({
    model: providerConfig.pingModel,
    signal,
    // An opt-in authorizes one tiny request, not HTTP or SSE startup retries.
    attemptBudget: getAttemptBudget({ settings: { providerAttemptBudget: { codex: { retry: false } } } },
      "codex", providerConfig.pingModel),
    stream: true,
    credentials: {
      accessToken: connection.accessToken,
      connectionId: connection.id,
      providerSpecificData: connection.providerSpecificData,
    },
    proxyOptions,
    log: console,
    body: {
      model: providerConfig.pingModel,
      input: buildCodexPingInput(providerConfig.pingText),
      instructions: providerConfig.pingInstructions,
      reasoning: providerConfig.pingReasoningEffort
        ? { effort: providerConfig.pingReasoningEffort, summary: "auto" }
        : undefined,
      store: false,
      stream: true,
    },
  });
  if (!response.ok && typeof response.body?.cancel === "function") {
    await response.body.cancel();
    return false;
  }

  // Codex only starts the 5h window after the streaming response completes.
  await drainResponseBody(response, signal);
  return response.ok;
}

function shouldSkipAfterFailure(state, key, nowMs = Date.now()) {
  const failedAt = state.failureCache[key];
  return failedAt && nowMs - failedAt < C.failureCooldownMs;
}

function eligible(connection, provider, id) {
  // Auto-pings bypass the selector. Any cap takes precedence over an earlier opt-in.
  return connection?.id === id && connection.provider === provider && connection.isActive === true
    && connection.authType === "oauth" && connection.quotaCaps == null;
}

function sameCredentials(a, b) {
  return a.accessToken === b.accessToken && a.refreshToken === b.refreshToken && a.idToken === b.idToken;
}

async function pingConnection(id, provider, deps, state, canContinue) {
  const providerConfig = C.providers[provider];
  const handler = providerHandlers[provider];
  const key = cacheKey(provider, id);

  // resetAt is stable for time-based windows; Codex polls every tick because inactive windows slide forward.
  const cachedReset = state.resetCache[key];
  if (!providerConfig.pingWhenResetAtSlides && cachedReset && Date.now() < new Date(cachedReset).getTime() - C.refreshAheadMs) return;

  // Avoid hammering provider auth/quota endpoints if a ping failed recently.
  if (shouldSkipAfterFailure(state, key)) return;

  // Queue IDs only. Read the indexed row and opt-in when the worker actually
  // takes the account, not before it waits behind unrelated network activity.
  const conn = await deps.getProviderConnectionById(id);
  if (!canContinue() || !eligible(conn, provider, id) || (!conn.accessToken && !conn.refreshToken)) return;
  const settings = await deps.getSettings();
  if (!canContinue() || settings?.[providerConfig.settingsKey]?.connections?.[id] !== true) return;
  const proxyCfg = await deps.resolveConnectionProxyConfig(conn.providerSpecificData);
  if (!canContinue()) return;
  const proxyOptions = buildProxyOptions(proxyCfg);

  // Recheck the row the refresh helper actually reads after proxy resolution.
  // Once it acquires a rotating token we must still wait for its commit.
  const { connection, refreshed } = await deps.refreshAndUpdateCredentials(conn, false, proxyOptions,
    latest => canContinue() && eligible(latest, provider, id) && sameCredentials(latest, conn));
  if (!canContinue() || !eligible(connection, provider, id) || !connection.accessToken
      || (!refreshed && !sameCredentials(connection, conn))
      || JSON.stringify(connection.providerSpecificData) !== JSON.stringify(conn.providerSpecificData)) return;

  const usage = await handler.getUsage(connection, proxyOptions, state);
  if (!canContinue()) return;
  const quotas = usage?.quotas || {};
  const quota = quotas?.[providerConfig.quotaKey];
  let resetAt = quota?.resetAt;
  if (!resetAt) return;

  // A quota read can outlive an edit or an import. Check the settings first
  // so there is no async gap between the final cap check and dispatch.
  const latestSettings = await deps.getSettings();
  if (!canContinue() || latestSettings?.[providerConfig.settingsKey]?.connections?.[id] !== true) return;
  const current = await deps.getProviderConnectionById(id);
  if (!canContinue()) return;
  if (!eligible(current, provider, id) || !sameCredentials(current, connection)
      || current._writeFence?.importRevision !== conn._writeFence?.importRevision
      || JSON.stringify(current.providerSpecificData) !== JSON.stringify(conn.providerSpecificData)) {
    delete state.resetCache[key];
    return;
  }
  state.resetCache[key] = resetAt;

  if (providerConfig.skipWhenBlockingQuotaExhausted && hasExhaustedBlockingQuota(quotas, providerConfig.quotaKey)) return;
  if (isQuotaExhausted(quota)) return;

  const now = Date.now();
  let resetKey = normalizeResetKey(resetAt);
  const lastPingedResetKey = current.lastPingedResetKey || normalizeResetKey(current.lastPingedResetAt);

  // A minute-long scheduler tick can miss Claude's five-second lead window,
  // after which quota polling already reports the following reset. Catch up
  // only an observed, due, unaccepted deadline, keeping the fresh reset for the
  // next cycle. Codex's separate sliding-window policy stays unchanged.
  if (!providerConfig.pingWhenResetAtSlides && cachedReset
    && lastPingedResetKey !== normalizeResetKey(cachedReset)
    && shouldPingForReset(providerConfig, cachedReset, cachedReset, now)) {
    resetAt = cachedReset;
    resetKey = normalizeResetKey(cachedReset);
  }

  // Claude waits for reset. Codex pings only when resetAt slides, which means the 5h window is inactive.
  if (!shouldPingForReset(providerConfig, cachedReset, resetAt, now)) return;
  if (wasPingedRecently(current, providerConfig.minPingIntervalMs, now)) return;
  if (lastPingedResetKey === resetKey) return;

  const catchingUpReset = resetAt !== quota.resetAt;
  if (catchingUpReset) state.resetCache[key] = resetAt;
  // Already admitted generations drain to EOF on stop; bound a stalled body
  // separately from cancellable usage probes and rotating credential commits.
  const ok = await withDeadline(C.tickIntervalMs, signal =>
    handler.sendPing(current, providerConfig, proxyOptions, deps, signal));
  if (!canContinue()) return;
  if (!ok) {
    // Do not mark reset as pinged unless upstream accepted the tiny request.
    state.failureCache[key] = Date.now();
    console.warn(`[AutoPing] ${provider}:${connection.id}: ping failed (reset ${resetAt})`);
    return;
  }

  if (catchingUpReset) state.resetCache[key] = quota.resetAt;
  delete state.failureCache[key];
  const result = await deps.updateProviderConnection(id, {
    lastPingedResetAt: resetAt,
    lastPingedResetKey: resetKey,
    lastPingAt: new Date().toISOString(),
  }, {
    expected: current._writeFence,
    expectedValues: {
      quotaCaps: current.quotaCaps,
      lastPingAt: current.lastPingAt,
      lastPingedResetAt: current.lastPingedResetAt,
      lastPingedResetKey: current.lastPingedResetKey,
    },
  });
  if (result) console.log(`[AutoPing] ${provider}:${id}: ping sent (reset ${resetAt})`);
}

function createDefaultDeps() {
  return {
    getSettings,
    getProviderConnectionById,
    updateProviderConnection,
    resolveConnectionProxyConfig,
    refreshAndUpdateCredentials,
    proxyAwareFetch,
    getExecutor,
  };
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
    for (const [provider, providerConfig] of Object.entries(C.providers)) {
      const enabled = settings?.[providerConfig.settingsKey]?.connections;
      if (!providerHandlers[provider] || !enabled) continue;
      for (const id of Object.keys(enabled)) {
        if (enabled[id] === true) targets.push({ provider, id });
      }
    }

    // Share one rolling limit across both providers. A worker owns its slot
    // through body disposal and the final write, not just through headers.
    let next = 0;
    async function worker() {
      while (next < targets.length && canContinue()) {
        const { provider, id } = targets[next++];
        try {
          await pingConnection(id, provider, deps, state, canContinue);
        } catch (e) {
          if (!canContinue()) return;
          const key = cacheKey(provider, id);
          if (e?.code === "STALE_CONNECTION_WRITE") delete state.resetCache[key];
          else state.failureCache[key] = Date.now();
          console.warn(`[AutoPing] ${key}: ${e?.message || "probe failed"}`);
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(PROBE_CONCURRENCY, targets.length) }, worker));
  } catch (e) {
    console.warn("[AutoPing] tick error:", e?.message || "settings unavailable");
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
  const enabled = Object.values(C.providers).some((providerConfig) =>
    Object.values(settings?.[providerConfig.settingsKey]?.connections || {}).some(value => value === true)
  );
  if (enabled) return startQuotaAutoPing();
  return stopQuotaAutoPing();
}
