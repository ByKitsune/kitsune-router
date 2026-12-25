import { getDeclaredUpstreamModelId } from "../providers/identity.js";

// Admission limits only. A response already being generated is never aborted.
export class AttemptWindowExpired extends Error {
  constructor() {
    super("Account attempt budget exhausted");
  }
}

export function checkAttemptWindow(budget, signal) {
  signal?.throwIfAborted();
  if (budget?.expired()) throw new AttemptWindowExpired();
}

const isRecord = value => !!value && typeof value === "object" && !Array.isArray(value);
const positive = value => Number.isSafeInteger(value) && value > 0;
const transient = new Set(["500", "502", "503", "504"]);
const validRetry = value => typeof value === "boolean" || (isRecord(value)
  && Object.entries(value).every(([status, entry]) => transient.has(status)
    && isRecord(entry) && Object.keys(entry).length === 1 && entry.attempts === 0));

export function validAttemptBudgets(map) {
  return isRecord(map) && Object.entries(map).every(([id, policy]) =>
    id.trim() && id === id.trim() && !(id in Object.prototype) && id !== "prototype"
    && isRecord(policy) && Object.keys(policy).length > 0
    && Object.entries(policy).every(([key, value]) => key === "retry"
      ? validRetry(value) : ["maxAttempts", "maxWindowMs"].includes(key) && positive(value)));
}

// All paths to one resolved provider/model share its counter, including
// parallel seats and nested aliases. Combo limits can tighten, never loosen it.
export function getAttemptBudget(context, provider, model, ancestors = []) {
  const { providerAttemptBudget, comboAttemptBudget } = context.settings;
  if (!providerAttemptBudget && !comboAttemptBudget) return null;
  const policies = [];
  let target;
  const add = (map, id, combo) => {
    if (!map || !Object.hasOwn(map, id) || !isRecord(map[id])) return;
    // A registry synonym must not buy a fresh window or another credential
    // attempt. Match declared aliases only; never guess at custom wire IDs.
    target ??= getDeclaredUpstreamModelId(provider, model);
    const key = JSON.stringify([provider, target, combo]);
    const counters = context.attemptCounters ??= new Map();
    if (!counters.has(key)) {
      const { maxAttempts = Infinity, maxWindowMs = Infinity, retry } = map[id];
      counters.set(key, { attempts: 0, maxAttempts, deadline: Date.now() + maxWindowMs, retry });
    }
    policies.push(counters.get(key));
  };
  add(providerAttemptBudget, provider, null);
  for (const name of ancestors) add(comboAttemptBudget, name, name);
  if (!policies.length) return null;
  const deadline = Math.min(...policies.map(rule => rule.deadline));
  // Each invocation owns its backoff decision. Sibling Fusion seats share
  // counters only and a new account may make its own retry decision.
  let deferred = false;
  return {
    deferRetry() { deferred = true; },
    expired: (delay = 0) => Date.now() + delay >= deadline,
    canRetry: status => !deferred && Date.now() < deadline && policies.every(({ retry }) => retry !== false && retry?.[status]?.attempts !== 0),
    atLimit: () => policies.some(rule => rule.attempts >= rule.maxAttempts),
    admit() {
      deferred = false;
      for (const rule of policies) rule.attempts++;
    },
  };
}
