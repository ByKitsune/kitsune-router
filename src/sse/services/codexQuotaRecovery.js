import { randomUUID } from "node:crypto";
import { getProviderConnectionById, updateProviderConnection } from "@/lib/localDb";
import { getDbImportGeneration } from "@/lib/db/helpers/importGeneration.js";
import { isConnectionModelEnabled } from "@/shared/utils/enabledModels.js";
import { evaluateQuotaCaps } from "./quotaAwareSelection.js";
import { isConnectionPaused } from "@/shared/utils/quotaCaps.js";
import { getModelQuotaFamily, getProviderModels, PROVIDER_ID_TO_ALIAS } from "open-sse/config/providerModels.js";
import { getModelLockKey, getModelLockUntil } from "open-sse/services/accountFallback.js";
import { CACHE_LIMITS, setBounded } from "open-sse/utils/boundedCache.js";
import { CODEX_USAGE_LIMIT_CODE, codexQuotaCode } from "open-sse/utils/codexQuota.js";
import { stripThinkingSuffix } from "open-sse/translator/concerns/thinkingUnified.js";
import { codexContextMatches, codexCredentialIdentity } from "./codexEntitlementScope.js";

const RECOVERY_DELAY_MS = 30_000;
const RECOVERY_PROBE_BUDGET_MS = 1500;
const RECOVERY_CONCURRENCY = 3;
const attempts = new Map();
let activeProbes = 0;

function getAccountId(connection) {
  const data = connection.providerSpecificData || {};
  const id = data.workspaceId || data.chatgptAccountId || data.accountId;
  return typeof id === "string" && /^[\w-]{1,256}$/.test(id) ? id : null;
}

function describeRoute(model) {
  if (!model || typeof model !== "string" || model.length > 256) return null;
  const alias = PROVIDER_ID_TO_ALIAS.codex;
  const id = stripThinkingSuffix(model);
  const entry = getProviderModels(alias).find(entry => entry.id === id && (entry.kind || "llm") === "llm");
  if (!entry) return null;
  const family = getModelQuotaFamily(alias, id) === "review" ? "review"
    : id === "gpt-5.3-codex-spark" ? "spark" : "normal";
  // One evidence entry per catalog route; the observed raw lock key is exact.
  return { key: getModelLockKey(model), evidenceKey: `codexQuotaLock_${id}`, family };
}

export async function markRecoverableCodexQuota(connectionId, model, status, evidence, resetsAtMs, lockUpdate, context) {
  if (Number(status) !== 429 || codexQuotaCode(evidence) !== CODEX_USAGE_LIMIT_CODE || !Number.isFinite(resetsAtMs)
    || resetsAtMs <= Date.now() || !context || context.connectionId !== connectionId) return {};
  const route = describeRoute(model);
  if (!route || !lockUpdate[route.key]) return {};
  const connection = await getProviderConnectionById(connectionId);
  if (!codexContextMatches(context, connection)) return null;
  const expected = connection._writeFence;
  const accountId = getAccountId(connection);
  if (!expected || !accountId) return {};
  const prior = connection[route.evidenceKey];
  if (connection.testStatus === "needs_reauth" || (getModelLockUntil(connection, model, "codex")
    && (!prior || prior.key !== route.key || prior.until !== connection[route.key]))) return null;
  const expectedValues = { [route.key]: connection[route.key], [route.evidenceKey]: connection[route.evidenceKey], testStatus: connection.testStatus };
  return { expected, expectedValues, patch: { [route.evidenceKey]: {
    nonce: randomUUID(), key: route.key, until: lockUpdate[route.key], recordedAt: Date.now(),
    ...(Date.parse(lockUpdate[route.key]) === resetsAtMs && { usageLimit: true, credentialEpoch: connection.credentialEpoch }),
    identity: context.identity, revision: context.importRevision, accountId,
  } } };
}

// Other SQLite workers have no access to this worker's attempt history. A
// persisted receipt can attest only its own exact, still-current lock; never
// adopt an imported, rewritten, unregistered or duration-clipped deadline.
export function hasCodexUsageLimit(connection, model, until, revision) {
  if (connection.provider !== "codex" || !connection.accessToken || connection.testStatus !== "unavailable") return false;
  const route = describeRoute(model);
  if (!route || connection[route.key] !== until) return false;
  const evidence = connection[route.evidenceKey];
  return evidence?.usageLimit === true && !!evidence.nonce && evidence.key === route.key && evidence.until === until &&
    evidence.revision === revision && evidence.credentialEpoch === connection.credentialEpoch &&
    !!evidence.accountId && evidence.accountId === getAccountId(connection) &&
    evidence.identity === codexCredentialIdentity(connection);
}

export function getCodexQuotaRecoveryTargets(connections, model, excludeSet, now = Date.now()) {
  const route = describeRoute(model);
  if (!route) return [];
  const targets = [];
  for (const connection of connections) {
    if (excludeSet.has(connection.id) || connection.isActive === false || isConnectionPaused(connection, now)
      || new Date(connection.rateLimitedUntil).getTime() > now
      || !isConnectionModelEnabled(connection, "codex", model)) continue;
    const evidence = connection[route.evidenceKey];
    const accountId = getAccountId(connection);
    if (!connection.accessToken || connection.testStatus !== "unavailable" || !accountId
      || !evidence?.nonce || evidence.accountId !== accountId || evidence.key !== route.key
      || evidence.until !== connection[route.key] || !(Date.parse(evidence.until) > now)
      || !(now - evidence.recordedAt >= RECOVERY_DELAY_MS)
      || evidence.identity !== codexCredentialIdentity(connection)
      || getModelLockUntil({ ...connection, [route.key]: null }, model, "codex")) continue;
    targets.push({ id: connection.id, model, ...route, evidence });
  }
  return targets;
}

export async function recoverCodexQuotaLocks(targets, callerSignal, fetchQuota) {
  const budget = AbortSignal.timeout(RECOVERY_PROBE_BUDGET_MS);
  const signal = callerSignal ? AbortSignal.any([callerSignal, budget]) : budget;
  const generation = getDbImportGeneration();
  const check = async (target) => {
    const { id, model, key, evidenceKey, family, evidence } = target;
    try {
      const connection = await getProviderConnectionById(id);
      const expected = connection?._writeFence;
      if (signal.aborted || generation !== getDbImportGeneration() || !connection?.isActive
        || expected?.importRevision !== evidence.revision || connection[evidenceKey]?.nonce !== evidence.nonce
        || !getCodexQuotaRecoveryTargets([connection], model, new Set()).length) return null;

      const { scope, usage } = await fetchQuota(connection, evidence.accountId, signal);
      if (signal.aborted || generation !== getDbImportGeneration()
        || usage?.recoveryEvidence?.accountId !== evidence.accountId
        || !usage.recoveryEvidence.families.includes(family)
        || (connection.quotaCaps != null && evaluateQuotaCaps("codex", connection.quotaCaps, usage, model, Date.now()).blocked)) return null;
      const cleared = await updateProviderConnection(id, { [key]: null, [evidenceKey]: null }, {
        expected,
        expectedValues: { [key]: evidence.until, [evidenceKey]: connection[evidenceKey], testStatus: connection.testStatus,
          rateLimitedUntil: connection.rateLimitedUntil, quotaCaps: connection.quotaCaps, pausedUntil: connection.pausedUntil },
        resolveHealth: (current, patch) => signal.aborted
          || getModelLockUntil({ ...current, [key]: null }, model, "codex") ? null : patch,
      });
      if (!cleared || generation !== getDbImportGeneration()) return null;
      return { scope, usage };
    } catch {
      // Observation and conditional write failures leave the cooldown in force.
      return null;
    } finally {
      activeProbes--;
    }
  };

  const now = Date.now();
  const available = targets.map(target => {
    const key = `${generation}:${target.id}:${target.evidence.identity}`;
    return { target, key, lastAttempt: attempts.get(key) ?? -Infinity };
  }).filter(item => now - item.lastAttempt >= RECOVERY_DELAY_MS)
    .sort((left, right) => left.lastAttempt - right.lastAttempt);
  const pending = [];
  const recovered = [];
  for (const { target, key } of available) {
    if (signal.aborted || activeProbes >= RECOVERY_CONCURRENCY) break;
    setBounded(attempts, key, now, CACHE_LIMITS.usageCache);
    activeProbes++;
    pending.push(check(target).then(result => { if (result) recovered.push(result); }));
  }
  if (!pending.length) return [];

  let stop;
  const stopped = new Promise(resolve => { stop = resolve; });
  signal.addEventListener("abort", stop, { once: true });
  try {
    if (!signal.aborted) await Promise.race([Promise.all(pending), stopped]);
    return [...recovered];
  } finally {
    signal.removeEventListener("abort", stop);
  }
}
