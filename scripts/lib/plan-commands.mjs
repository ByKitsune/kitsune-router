// Offline diagnostics. Do not import the live DB, credential refreshers or
// executors. Only explicitly selected fields may enter a returned plan.
import registry from "../../open-sse/providers/registry/index.js";
import { getModelInfoCore, resolveProviderAlias } from "../../open-sse/services/model.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { isModelRetired } from "../../open-sse/providers/modelLifecycle.js";
import { capComputedCooldown } from "../../open-sse/config/runtimeConfig.js";
import { getModelUpstreamId } from "../../open-sse/config/providerModels.js";
import { detectRequiredCapabilities } from "../../open-sse/services/combo.js";
import { assessGoogleEligibility } from "../../open-sse/services/googleEligibility.js";
import {
  classifyAvailabilityError, createModelLockReader, getQuotaCooldown, retryAfterDateMs,
} from "../../open-sse/services/accountFallback.js";
import {
  MAX_RATE_LIMIT_COOLDOWN_MS, TRANSIENT_COOLDOWN_MS, NON_RETRYABLE_ROUTER_CODES,
  OPENCODE_QUOTA_PROVIDERS, CODEX_SUBSCRIPTION_SHARING_QUOTA_CODE,
} from "../../open-sse/config/errorConfig.js";
import { admissionModel, hasAccountModelAllowlist, isConnectionModelEnabled, routableAccount } from "../../src/shared/utils/enabledModels.js";
import { supportsQuotaCaps } from "../../src/shared/utils/quotaCaps.js";
import {
  accountDeadline, accountTierError, evaluateQuotaCaps, isQuotaExhausted, normalizeQuotasToSnapshot,
  compareConnectionsByRemaining, DEFAULT_QUOTA_CACHE_TTL_MS, DEFAULT_STALE_OK_MS,
} from "../../src/sse/services/quotaAwareSelection.js";
import { orderStickyAccounts } from "../../src/sse/services/accountLoad.js";
import { resolveAffinityKey } from "../../open-sse/utils/sessionManager.js";

const providers = new Map(registry.map(p => [p.id, p]));
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const list = value => Array.isArray(value) ? value : [];
const text = value => typeof value === "string" ? value.trim() : "";
const integer = (value, fallback = 0) => Number.isSafeInteger(+value) && +value >= 0 ? +value : fallback;
const timestamp = value => typeof value === "number" ? value : Number(value) || Date.parse(value);
const active = row => row && (row.isActive === undefined || row.isActive === true || row.isActive === 1);

function policyDenied(value, depth = 0) {
  if (!record(value) || depth > 8) return false;
  if (value.suspended === true || value.policyDenied === true || value.accessDenied === true) return true;
  if ([value.status, value.code, value.reason, value.errorCode, value.state, value.type].some(item =>
    /^(?:401|403|7|permission_denied|forbidden|unauthenticated|account_(?:suspended|disabled|on_hold)|tos_violation|security_policy_violated|validation_required|client_not_allowed|upstream_account_policy_denied|upstream_account_restricted|upstream_oauth_access_denied|oauth_org_not_allowed|oauth_not_allowed_for_organization)$/i.test(String(item)))) return true;
  if (/(?:account|access|organization) (?:has been |is )?(?:suspended|blocked|disabled|restricted|denied)|terms of service violation|official clients only/i.test(text(value.message).slice(0, 8192))) return true;
  return ["error", "body", "data", "response", "googleEligibility"].some(key => policyDenied(value[key], depth + 1))
    || list(value.details).some(item => policyDenied(item, depth + 1));
}

function retryDecision(failure) {
  if (!record(failure)) throw new Error("Expected failure metadata");
  const f = failure;
  let status = f.status ?? 502;
  const stop = (reason, code = status) => ({
    action: "stop", reason, status: code, cooldownMs: 0, lockScope: "none", retryAtMs: null, backoffLevel: 0,
  });
  if (f.cancelled || status === 499) return stop("client_aborted", 499);
  if (!Number.isInteger(status) || status < 100 || status > 599) throw new Error("Invalid failure status");
  if (policyDenied(f)) return stop("policy_denied", status === 401 ? 401 : 403);
  if (f.localRoutingFailure || f.credentialsSuperseded || f.localFailure) return stop("local_failure");
  const code = (text(f.code) || text(f.error?.code)).toLowerCase();
  const type = text(f.type) || text(f.error?.type);
  const message = (text(f.message) || text(f.error?.message)).slice(0, 8192);
  if (f.noRetry || f.shouldRetry === false || f.headers?.["x-should-retry"] === "false"
      || f["x-should-retry"] === "false" || NON_RETRYABLE_ROUTER_CODES.has(code)
      || ["client_aborted", "upstream_request_refused", "upstream_reauthentication_required"].includes(code)
      || /request blocked:|client_not_allowed/i.test(message)) return stop("terminal");

  const now = integer(f.nowMs, Date.now());
  const provider = resolveProviderAlias(text(f.provider));
  const paid = f.committed || f.usageIncurred || f.accepted || f.acceptanceUncertain || f.usage?.usage_invalid
    || ["prompt_tokens", "completion_tokens", "input_tokens", "output_tokens", "total_tokens", "cost"].some(k => f.usage?.[k] > 0);
  const hint = retryAfterDateMs(String(f.retryAfter ?? f.headers?.["retry-after"] ?? ""), now);
  const reset = Math.max(timestamp(f.resetsAtMs) || 0, Math.ceil(hint || 0));
  const wait = Math.max(0, reset - now);
  let backoffLevel = Math.min(15, integer(f.backoffLevel));
  let cooldownMs = 0;
  let action = "nextAccount";
  let accountWide = false;
  let reason;
  const availability = classifyAvailabilityError(status, message, { code, type });
  if (status === 410 || ["unsupported_parameter", "context_length_exceeded", "context_window_exceeded", "request_token_budget_exceeded"].includes(code)
      || /maximum context length|context length exceeded|exceeds the context window|does not support (?:vision|image)|image input is not supported/i.test(message)) {
    action = "nextModel";
    reason = "model_incompatible";
  } else if (availability.kind) {
    reason = availability.kind;
    const openCode = OPENCODE_QUOTA_PROVIDERS.has(provider);
    if (openCode && reason === "quota") action = "nextModel";
    accountWide = f.accountWide || code === CODEX_SUBSCRIPTION_SHARING_QUOTA_CODE;
    if (wait) {
      cooldownMs = openCode || provider === "antigravity" ? wait : Math.min(MAX_RATE_LIMIT_COOLDOWN_MS, wait);
      const anthropicReset = timestamp(f.anthropicResetAtMs);
      if (["claude", "anthropic"].includes(provider) && status === 429 && anthropicReset <= reset) {
        cooldownMs = Math.max(cooldownMs, anthropicReset - now);
      }
      backoffLevel = 0;
    } else if (reason === "billing") cooldownMs = 900000;
    else {
      backoffLevel = Math.min(backoffLevel + 1, 15);
      cooldownMs = capComputedCooldown(getQuotaCooldown(backoffLevel));
    }
  } else if (status === 404 || ["model_not_found", "version_too_old"].includes(code) || /no such model|unknown model|model has been retired/i.test(message)) {
    reason = "model_not_found";
  } else if (status >= 500) {
    reason = "transient";
    if ([500, 502, 503, 504].includes(status) && !wait && !f.sameAccountRetried && !f.noAuthProxy && !paid) action = "sameAccount";
    else cooldownMs = wait ? Math.min(MAX_RATE_LIMIT_COOLDOWN_MS, wait) : capComputedCooldown(TRANSIENT_COOLDOWN_MS);
  } else return stop("validation");

  if (f.noAuthProxy) {
    cooldownMs = 0;
    if (reason !== "transient" || wait) action = "stop";
  }
  if (action === "nextAccount" && (f.hasNextAccount === false ||
      (([400, 402, 403].includes(status) || status >= 500) && f.consecutiveSameErrors >= 3))) action = "nextModel";
  if ((action === "nextModel" && f.hasNextModel === false) || paid || timestamp(f.deadlineMs) <= now
      || (f.maxAttempts > 0 && f.attempts >= f.maxAttempts)) action = "stop";
  status = availability.statusCode;
  return { action, reason, status, cooldownMs, lockScope: cooldownMs ? accountWide ? "account" : "model" : "none",
    retryAtMs: cooldownMs ? now + cooldownMs : null, backoffLevel };
}

function identifier(value) {
  const name = text(value).replace(/\[1m\]$/i, "").trim();
  if (!name || name.length > 1024 || /[\u0000-\u001f\u007f]/.test(name)) throw new Error("Invalid model identifier");
  return name;
}

function member(value) {
  if (typeof value === "string") return identifier(value);
  if (value?.fullModel) return identifier(value.fullModel);
  return identifier(value?.provider) + "/" + identifier(value?.model);
}

function hash(value) {
  let n = 5381;
  for (let i = 0; i < value.length; i++) n = (33 * n + value.charCodeAt(i)) >>> 0;
  return n;
}

function rotationState(input) {
  const state = { accounts: Object.create(null), combos: Object.create(null), proxies: Object.create(null) };
  for (const [key, v] of Object.entries(input?.combos || {})) {
    state.combos[identifier(key)] = { index: integer(v?.index), consecutiveUseCount: integer(v?.consecutiveUseCount) };
  }
  for (const [key, v] of Object.entries(input?.accounts || {})) {
    state.accounts[identifier(key)] = { lastUsedAt: integer(v?.lastUsedAt), consecutiveUseCount: integer(v?.consecutiveUseCount) };
  }
  for (const [key, v] of Object.entries(input?.proxies || {})) state.proxies[identifier(key)] = integer(v);
  return state;
}

const unavailable = { status: "noCredentials", httpStatus: 503, accountOrder: [] };
const denied = { status: "policyDenied", httpStatus: 403, terminal: true, accountOrder: [] };
const incomplete = { status: "eligibilityUnavailable", httpStatus: 503, terminal: true, accountOrder: [] };

function selectPublic(ctx, provider, rule, selected) {
  const { input, exclude, state, now } = ctx;
  const strategy = rule.rotateStrategy || "none";
  const pin = text(rule.proxyPoolId);
  if (strategy === "none" && (!pin || pin === "__none__")) {
    return exclude.has("noauth") ? unavailable : { status: "ready", httpStatus: 200, connectionId: "noauth", accountOrder: ["noauth"] };
  }
  const pools = list(input.proxyPools).filter(active).map(p => text(p.id)).filter(id =>
    id && (strategy !== "none" || id === pin) && !exclude.has("noauth:" + provider + ":" + id));
  if (!pools.length || !["random", "round-robin", "none"].includes(strategy)) return unavailable;
  const index = (strategy === "random" ? hash([now, provider, input.requestId || ""].join(":")) : state.proxies[provider] || 0) % pools.length;
  if (selected && strategy === "round-robin") state.proxies[provider] = (index + 1) % pools.length;
  const accountOrder = [...pools.slice(index), ...pools.slice(0, index)].map(id => "noauth:" + provider + ":" + id);
  return { status: "ready", httpStatus: 200, connectionId: accountOrder[0], accountOrder, proxyPoolId: pools[index], strictProxy: true };
}

const bare = model => model.replace(/\([^()]+\)$/, "");
const mismatch = { ...denied, mismatch: true };

function eligibility(row, ctx, rule, provider, model, upstreamModel) {
  const data = row.providerSpecificData || {};
  const info = row.subscriptionInfo || data.subscriptionInfo;
  if (policyDenied(row) || policyDenied(data) || policyDenied(info)) return denied;
  const matches = key => {
    const parts = text(key).split("/");
    if (parts.length > 1 && ctx.resolve(parts[0]) === provider) parts.shift();
    return [model, bare(model), upstreamModel, bare(upstreamModel)].includes(parts.join("/"));
  };
  if (Object.entries(ctx.input.entitlementDenials?.[row.id] || {}).some(([key, until]) =>
    matches(key) && (until === true || timestamp(until) > ctx.now))) return mismatch;

  const known = row.googleEligibility || data.googleEligibility;
  if (known?.state === "restricted") return denied;
  if (known?.state === "tier_mismatch") return mismatch;
  if (known && (!known.eligible || known.state !== "eligible" || !known.tierId || known.stale || known.unavailable
      || (known.expiresAt != null && !(timestamp(known.expiresAt) > ctx.now)))) return incomplete;
  const projectId = row.projectId || data.projectId;
  let tier = known?.tierId || row.accountTier || data.accountTier;
  if (["gemini-cli", "antigravity"].includes(provider) && (info || !known)) {
    const result = assessGoogleEligibility({ provider, subscriptionInfo: info || row, projectId, requiredTierId: rule.requiredTierId });
    if (result.state === "tier_mismatch") return mismatch;
    if (!result.eligible) return result.httpStatus === 403 ? denied : incomplete;
    if (tier && tier !== result.tierId) return incomplete;
    tier = result.tierId;
  }
  if (rule.requireKnownTier && !tier) return incomplete;
  if (rule.projectRequired && !projectId && !info?.cloudaicompanionProject && !known) return incomplete;
  const accepts = allowed => tier && (allowed === tier || list(allowed).includes(tier));
  if (rule.allowedTiers != null && !accepts(rule.allowedTiers)) return mismatch;
  for (const source of [rule, row, data]) {
    if (source.requiredTierId != null && source.requiredTierId !== tier) return mismatch;
    if (source.allowedModels != null && !list(source.allowedModels).some(matches)) return mismatch;
    if (list(source.deniedModels).some(matches)) return mismatch;
    if (source.tierRequirements != null && !record(source.tierRequirements)) return incomplete;
    for (const [key, allowed] of Object.entries(source.tierRequirements || {})) {
      if ((key === "*" || matches(key)) && !accepts(allowed)) return mismatch;
    }
  }
  return null;
}

function offlineQuota(provider, model, upstreamModel, quotas, now, caps, evidence) {
  // The Rust fixture format also accepts epoch milliseconds. The live
  // selector consumes ISO dates, so convert before normalizing the snapshot.
  if (["antigravity", "gemini-cli", "gemini", "vertex"].includes(provider)) {
    const wire = bare(upstreamModel);
    const family = wire.startsWith("gemini") ? "gemini" : "claude_gpt";
    let until = now;
    for (const key of [wire, family + "_weekly", family + "_session"]) {
      const q = quotas[key];
      if (isQuotaExhausted(q) && timestamp(q.resetAt) > until) until = timestamp(q.resetAt);
    }
    return until > now ? { blockingExhausted: true, blockingResetAt: until } : null;
  }
  const normalized = Object.fromEntries(Object.entries(quotas).map(([key, q]) => {
    if (typeof q?.resetAt !== "number" || Math.abs(q.resetAt) > 8.64e15) return [key, q];
    return [key, { ...q, resetAt: new Date(q.resetAt).toISOString() }];
  }));
  const usage = { quotas: normalized, extraUsage: evidence?.extraUsage, organizationUsage: evidence?.organizationUsage };
  if (caps != null) {
    const cap = evaluateQuotaCaps(provider, caps, usage, model, now);
    if (cap.blocked) return { blockingExhausted: true, blockingResetAt: cap.resetAt, unknownCap: cap.unknown };
  }
  return normalizeQuotasToSnapshot(provider, usage, model, now);
}

function selectAccount(ctx, provider, model, upstreamModel, selected, intent) {
  const { input, now, settings, exclude, state } = ctx;
  const rule = settings.providerStrategies?.[provider] || {};
  if (policyDenied(input.failure)) return denied;
  if (!input.configuredProfilesOnly && providers.get(provider)?.noAuth) return selectPublic(ctx, provider, rule, selected);
  if (input.connections == null && !input.configuredProfilesOnly) return { status: "unbound", httpStatus: 200, accountOrder: [] };
  const pins = [input.retryConnectionId, input.preferredConnectionId || input.headers?.["x-connection-id"]];
  const target = admissionModel(provider, model, intent);
  const lock = createModelLockReader(provider, target);
  const tierRequest = provider === "codex" || provider === "openai"
    ? { body: input.body || input, mode: settings.providerServiceTier?.[provider]?.mode } : null;
  const quota = settings.quotaAwareSelection !== false && (settings.quotaAwareProviders || ["claude", "codex", "glm", "glm-cn", "ollama"]).includes(provider);
  const pool = [];
  const seen = new Set();
  let rejection;
  let blocked = false;
  let quotaOnly = true;
  let unknownCap = false;
  let tierError;
  let retryAtMs = null;
  for (const row of list(input.connections)) {
    if (!active(row) || !text(row.id) || ctx.resolve(row.provider) !== provider || exclude.has(row.id)) continue;
    if (input.configuredProfilesOnly && (row.active === false ||
        (list(row.models).length && !row.models.some(v => v === model || v?.id === model)))) continue;
    if (seen.has(row.id)) throw new Error("Duplicate provider connection ID");
    seen.add(row.id);
    if (!routableAccount(row) || (hasAccountModelAllowlist(provider) && !isConnectionModelEnabled(row, provider, target))) continue;
    const issue = eligibility(row, ctx, rule, provider, model, upstreamModel);
    if (issue) {
      if (issue === denied || pins.includes(row.id)) return issue.mismatch ? denied : issue;
      if (!rejection || issue.mismatch) rejection = issue.mismatch ? denied : issue;
      continue;
    }
    const deniedTier = accountTierError(provider, model, tierRequest, row);
    if (deniedTier) {
      tierError ??= deniedTier;
      continue;
    }
    const snapshot = input.quotaSnapshots?.[row.id];
    const age = now - timestamp(snapshot?.fetchedAt);
    const strict = supportsQuotaCaps(provider) && row.quotaCaps != null;
    // The offline command never asks a provider. Only an explicitly supplied
    // observation at the simulated selection instant can stand in for a fresh
    // cap check. A saved row or an earlier advisory value cannot authorize it.
    const fresh = strict ? age === 0 && !snapshot.stale && !snapshot.unknown && snapshot.error == null
      : snapshot?.fetchedAt == null || (age >= 0 && age < Math.max(settings.quotaCacheTtlMs || DEFAULT_QUOTA_CACHE_TTL_MS, DEFAULT_STALE_OK_MS));
    const quotas = snapshot?.usage?.quotas || snapshot?.quotas || (!strict && row.quotas);
    const checkQuota = strict || quota || ["antigravity", "gemini-cli", "gemini", "vertex"].includes(provider);
    const usage = checkQuota && fresh && quotas ? offlineQuota(provider, target, upstreamModel, quotas, now,
      strict ? row.quotaCaps : null, snapshot?.usage ?? snapshot) : null;
    const locked = timestamp(lock(row, now)) || 0;
    const gate = accountDeadline(row, now);
    if (locked || gate || usage?.blockingExhausted || (strict && !usage)) {
      blocked = true;
      const until = Math.max(locked, gate, timestamp(usage?.blockingResetAt) || 0);
      if (strict && (!usage || usage.unknownCap) && !gate && !locked) unknownCap = true;
      if ((locked && locked === until && classifyAvailabilityError(row.errorCode, row.lastError).kind !== "quota")
        || (gate && timestamp(row.pausedUntil) === until)) quotaOnly = false;
      if (until > now && (!retryAtMs || until < retryAtMs)) retryAtMs = until;
      continue;
    }
    const last = timestamp(row.lastUsedAt) || 0;
    const previous = state.accounts[row.id];
    const runtime = previous?.lastUsedAt >= last ? previous : row;
    pool.push({ id: row.id, priority: integer(row.priority) || 999, last: timestamp(runtime.lastUsedAt) || 0,
      lastUsedAt: runtime.lastUsedAt, count: integer(runtime.consecutiveUseCount), backoffLevel: row.backoffLevel,
      busy: integer(input.inFlight?.[row.id]), _quotaSnapshot: usage });
  }
  if (!pool.length) {
    if (rejection) return rejection;
    if (unknownCap) return { status: "eligibilityUnavailable", httpStatus: 503, retryAtMs, accountOrder: [] };
    if (blocked) return { status: "blocked", httpStatus: quotaOnly ? 429 : 503, retryAtMs, accountOrder: [] };
    return tierError ? { status: tierError.code, httpStatus: 400, accountOrder: [] } : unavailable;
  }
  const option = rule.fallbackStrategy || settings.fallbackStrategy;
  const strategy = ["auto", "least-loaded", "round-robin", "session-sticky", "fill-first"].includes(option) ? option : "auto";
  const session = strategy === "session-sticky" && (text(input.sessionKey)
    || resolveAffinityKey(input.headers, input.body || input, provider) || text(pins[1]));
  const order = session ? orderStickyAccounts(pool, session)
    : pool.sort(quota ? compareConnectionsByRemaining : (a, b) => a.priority - b.priority);
  let chosen = pins.map(id => order.find(a => a.id === id)).find(Boolean);
  let count = 1;
  if (!chosen) {
    if (strategy === "session-sticky") {
      chosen = order[0];
      count = chosen.count;
    } else if (strategy === "fill-first") chosen = pool[0];
    else {
      pool.sort((a, b) => a.busy - b.busy);
      const ties = pool.filter(a => a.busy === pool[0].busy);
      if (strategy === "round-robin") {
        const sticky = integer(rule.stickyRoundRobinLimit || settings.stickyRoundRobinLimit) || 3;
        const latest = ties.reduce((best, a) => a.last > best.last ? a : best);
        if (latest.last && latest.count < sticky) {
          chosen = latest;
          count = latest.count + 1;
        }
      }
      chosen ??= strategy === "auto" ? ties[0] : ties.reduce((best, a) => a.last < best.last ? a : best);
    }
    if (selected && !["auto", "fill-first"].includes(strategy)) {
      const lastUsedAt = pool.reduce((at, row) => Math.max(at, row.last + 1), now);
      state.accounts[chosen.id] = { lastUsedAt, consecutiveUseCount: count };
    }
  }
  const accountOrder = [chosen.id, ...order.filter(a => a !== chosen).map(a => a.id)];
  return { status: "ready", httpStatus: 200, connectionId: chosen.id, accountOrder, strategy };
}

async function plan(input) {
  const settings = input.settings || {};
  const now = integer(input.nowMs, Date.now());
  const state = rotationState(input.state);
  if (input.cancelled) return { kind: "cancelled", httpStatus: 499, routes: [], state };
  if (input.connections != null && !Array.isArray(input.connections)) throw new Error("Connections must be an array");
  const model = identifier(input.model || input.body?.model);
  const required = detectRequiredCapabilities(input.body || input);
  const hard = [...required].filter(key => ["vision", "audioInput", "videoInput", "pdf"].includes(key));
  const combos = new Map();
  const nodes = new Map();
  for (const row of [...list(input.nodes), ...list(input.providerNodes)]) {
    if (!row?.prefix || !row.id) continue;
    if (nodes.has(row.prefix) && nodes.get(row.prefix) !== row.id) throw new Error("Ambiguous provider prefix");
    nodes.set(identifier(row.prefix), identifier(row.id));
  }
  const resolve = prefix => {
    const id = resolveProviderAlias(text(prefix));
    if (typeof id !== "string") throw new Error("Invalid provider prefix");
    return providers.has(id) ? id : nodes.get(id) || id;
  };
  const ctx = { input, settings, now, state, resolve, exclude: new Set(list(input.excludeConnectionIds)) };
  const groups = Array.isArray(input.combos) ? input.combos.map(c => [c?.name, c]) : Object.entries(input.combos || {});
  for (const [name, group] of groups) {
    if (combos.has(name)) throw new Error("Duplicate combo name");
    combos.set(identifier(name), Array.isArray(group) ? { models: group } : group);
  }
  const aliases = new Map(Object.entries({ ...input.modelAliases, ...input.aliases }));
  const activeNames = new Set();
  let visits = 0;

  // Build and rank without selecting accounts. A nested combo is as capable
  // as its best single member, not a union across incompatible members.
  async function expand(name) {
    if (++visits > 512 || activeNames.size >= 24) throw new Error("Routing graph exceeds limits");
    if (activeNames.has(name)) throw new Error("Cycle in model routing");
    activeNames.add(name);
    try {
      const group = !name.includes("/") && combos.get(name);
      if (group) {
        const rows = list(group.models);
        if (!rows.length || rows.length > 512) throw new Error("Invalid combo member list");
        const rule = settings.comboStrategies?.[name] || {};
        const option = rule.fallbackStrategy || group.strategy || settings.comboStrategy;
        const strategy = ["round-robin", "fusion"].includes(option) ? option : "fallback";
        let entries = [];
        for (const row of rows) entries.push(await expand(member(row)));
        const tier = Math.min(...entries.map(entry => entry.tier));
        if (strategy === "fusion") {
          if (tier < 2) entries = entries.filter(entry => entry.tier < 2);
          if (entries.length === 1) return entries[0];
          const judge = await expand(identifier(rule.judgeModel || group.judgeModel || entries[0].name));
          const t = rule.fusionTuning || group.fusionTuning || {};
          const tuning = { minPanel: Math.max(2, Math.min(entries.length, integer(t.minPanel, 2))),
            stragglerGraceMs: integer(t.stragglerGraceMs, 8000), panelHardTimeoutMs: integer(t.panelHardTimeoutMs) || 90000,
            panelSettlementMs: integer(t.panelSettlementMs, 250) };
          return { name, entries, tier, strategy, judge, tuning };
        }
        return { name, entries, tier, strategy };
      }
      if (!name.includes("/") && aliases.has(name)) {
        const entry = await expand(member(aliases.get(name)));
        return entry.entries ? entry : { ...entry, name };
      }
      const parsed = await getModelInfoCore(name, Object.create(null));
      const provider = identifier(resolve(parsed.provider));
      const target = identifier(parsed.model);
      const caps = { ...getCapabilitiesForModel(provider, target), ...input.capabilities?.[provider + "/" + target], ...input.capabilities?.[name] };
      const tier = hard.some(key => caps[key] !== true) ? 2 : [...required].every(key => caps[key] === true) ? 0 : 1;
      return { name, provider, target, tier };
    } finally {
      activeNames.delete(name);
    }
  }

  let root = await expand(model);
  if (root.tier === 2 && !root.judge && settings.capacityAdapter) {
    const { getCapacityAdapterModels, getActiveAdapterStrategy } = await import("../../open-sse/services/capacityAdapter.js");
    const originals = root.entries || [root];
    const additional = [];
    for (const value of getCapacityAdapterModels(settings, required)) {
      const name = member(value);
      if (name === model || originals.some(entry => entry.name === name)) continue;
      const candidate = await expand(name);
      if (candidate.tier < 2) additional.push({ ...candidate, adapter: true });
    }
    if (additional.length) root = { name: model, entries: [...additional, ...originals],
      strategy: root.strategy || getActiveAdapterStrategy(required, settings) || "fallback" };
  }
  const routes = [];
  function visit(entry, selected) {
    const { name, provider, target, strategy } = entry;
    if (entry.judge) return { kind: "fusion", name, members: entry.entries.map(item => visit(item, selected)),
      judge: visit(entry.judge, false), tuning: entry.tuning };
    if (entry.entries) {
      const entries = [...entry.entries];
      if (strategy === "round-robin" && entries.length > 1) {
        const current = state.combos[name] || { index: 0, consecutiveUseCount: 0 };
        const index = current.index % entries.length;
        entries.push(...entries.splice(0, index));
        if (selected) {
          const rotate = current.consecutiveUseCount + 1 >= (integer(settings.comboStickyRoundRobinLimit) || 1);
          state.combos[name] = { index: rotate ? (index + 1) % entries.length : index,
            consecutiveUseCount: rotate ? 0 : current.consecutiveUseCount + 1 };
        }
      }
      entries.sort((a, b) => a.tier - b.tier);
      return { kind: "combo", name, strategy, members: entries.map((item, i) => visit(item, selected && i === 0)) };
    }
    const body = input.body || input;
    const hints = [target.match(/\(([^()]+)\)$/)?.[1], body.reasoning_effort, body.reasoning?.effort,
      body.generationConfig?.thinkingConfig?.thinkingLevel].map(value => text(value).toLowerCase()).filter(Boolean);
    const presetMode = provider === "antigravity" ? text(settings.providerThinking?.[provider]?.mode).toLowerCase() : "";
    const effort = hints[0] || (presetMode !== "auto" ? presetMode : "");
    const intent = effort ? { mode: "level", level: effort } : null;
    const upstreamModel = getModelUpstreamId(provider, target, intent);
    let conflict = false;
    if (provider === "antigravity" && effort) {
      const catalog = providers.get(provider).models;
      const modelInfo = catalog.find(row => row.id === bare(target));
      const preset = modelInfo?.upstreamModelId?.match(/\(([^()]+)\)$/)?.[1];
      conflict = hints.some(hint => hint !== effort) || (modelInfo?.resolveThinkingTier
        ? !catalog.some(row => row.id === modelInfo.id + "-" + effort)
        : !!preset && preset !== effort);
    }
    const disabled = Object.entries(input.disabledModels || {}).some(([key, ids]) => resolve(key) === provider &&
      list(ids).some(id => [target, upstreamModel, target.replace(/\([^()]+\)$/, "")].includes(id)));
    const result = disabled ? { status: "disabled", httpStatus: 403, accountOrder: [] }
      : isModelRetired(provider, target, now, text(input.kind) || "llm") ? { status: "retired", httpStatus: 410, accountOrder: [] }
      : conflict ? denied : selectAccount(ctx, provider, target, upstreamModel, selected, intent);
    const flags = entry.adapter ? { capacityAdapter: true } : {};
    const index = routes.push({ ...result, provider, route: name, model: target, upstreamModel, ...flags }) - 1;
    return { kind: "model", index, ...flags };
  }
  const tree = visit(root, true);
  const output = { model, kind: tree.kind, tree, routes, requiredCapabilities: [...required].sort(), state };
  const terminal = routes.filter(r => r.terminal).sort((a, b) => a.httpStatus - b.httpStatus)[0];
  if (terminal) {
    const { status, httpStatus } = terminal;
    Object.assign(output, { terminal: true, status, httpStatus, state: rotationState(input.state) });
    for (const route of routes) {
      Object.assign(route, { terminal: true, status, httpStatus, accountOrder: [] });
      delete route.connectionId;
      delete route.proxyPoolId;
    }
  }
  if (input.failure != null) {
    if (!record(input.failure)) throw new Error("Expected failure metadata");
    output.retry = retryDecision({ nowMs: now, ...input.failure });
  }
  return output;
}

function routingSnapshot(db) {
  const kv = scope => Object.fromEntries(db.query("SELECT key, value FROM kv WHERE scope = ?").all(scope).map(row => [row.key, JSON.parse(row.value)]));
  const accounts = db.query(`SELECT c.id, c.provider, c.priority, c.isActive, c.data, r.data AS runtime
    FROM providerConnections c LEFT JOIN connectionRuntime r ON r.connectionId = c.id AND r.provider = c.provider
    ORDER BY COALESCE(NULLIF(c.priority, 0), 999), c.rowid`).all();
  return {
    connections: accounts.map(({ id, provider, priority, isActive, data, runtime }) => ({
      ...JSON.parse(data), ...JSON.parse(runtime || "{}"), id, provider, priority, isActive,
    })),
    settings: JSON.parse(db.query("SELECT data FROM settings WHERE id = 1").get()?.data || "{}"),
    aliases: kv("modelAliases"), disabledModels: kv("disabledModels"),
    combos: db.query("SELECT name, models FROM combos").all().map(row => ({ name: row.name, models: JSON.parse(row.models) })),
    nodes: db.query("SELECT id, data FROM providerNodes").all().map(row => ({ id: row.id, prefix: JSON.parse(row.data).prefix })),
    proxyPools: db.query("SELECT id, isActive FROM proxyPools").all(),
  };
}

export async function planCommand(command, args) {
  if (!["plan", "retry"].includes(command)) throw new Error("Unknown offline routing command");
  let file;
  let database;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (command === "plan" && arg === "--database" && !database && args[i + 1]) database = args[++i];
    else if (!file && (arg === "-" || !arg.startsWith("-"))) file = arg;
    else throw new Error("Invalid offline routing arguments");
  }
  let input;
  try {
    input = await (!file || file === "-" ? Bun.stdin : Bun.file(file)).json();
  } catch {
    throw new Error("Could not read offline routing JSON");
  }
  if (!record(input)) throw new Error("Expected a JSON object");
  if (command === "retry") return retryDecision(input);
  if (database) {
    const { withSnapshot } = await import("./db-commands.mjs");
    Object.assign(input, withSnapshot(database, routingSnapshot));
  }
  return plan(input);
}
