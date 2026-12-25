import { getDbImportGeneration } from "@/lib/db/helpers/importGeneration.js";
import { CACHE_LIMITS, setBounded } from "open-sse/utils/boundedCache.js";

// Next can load a separate copy of a route module for each endpoint. The
// scheduling state and the selector lock must still belong to the same worker.
// Only opaque database IDs are used, never request strings or credentials.
const state = globalThis[Symbol.for("kitsunerouter.accountLoad.v1")] ??= {
  generation: null, active: new Map(), recent: new Map(), sequence: 0,
};

// SQLite timestamps have millisecond resolution. The immediate predecessor
// breaks ties without inventing a future lastUsedAt or storing request IDs.
state.rotation ??= new Map();

function currentState() {
  const generation = getDbImportGeneration();
  if (state.generation !== generation) {
    state.generation = generation;
    // An old attempt's release closes over the old map. It must never
    // decrement a new connection that reused its ID after an import.
    state.active = new Map();
    state.recent.clear();
    state.rotation.clear();
    state.sequence = 0;
  }
  return state;
}

// Call only after filtering locks, quota, entitlement, explicit retry and
// account pins. Each request including nested combo/fusion attempts owns its
// own reservation. The original priority/quota ordering breaks equal ties
// unless the operator explicitly selected least-loaded.
export function leastBusyAccounts(provider, candidates, rotateTies) {
  if (candidates.length < 2) return candidates;
  const { active, recent } = currentState();
  const counts = active.get(provider);
  const order = rotateTies && recent.get(provider);
  if (!counts && !order) return candidates;
  let lowest = Infinity;
  let oldest = Infinity;
  const available = [];
  for (const account of candidates) {
    const count = counts?.get(account.id) || 0;
    const last = order ? order.get(account.id) || 0 : 0;
    if (count > lowest || (count === lowest && last > oldest)) continue;
    if (count < lowest || last < oldest) {
      available.length = 0;
      lowest = count;
      oldest = last;
    }
    available.push(account);
  }
  return available;
}

// The selector lock covers candidate ordering and the subsequent DB write.
// On equal times use the cyclic successor; sorting by timestamp alone can
// repeatedly select the first row during a fast burst with a fixed clock.
export function chooseRoundRobin(provider, candidates, stickyLimit) {
  const { rotation } = currentState();
  const last = rotation.get(provider);
  const cursor = last ? candidates.findIndex(row => row.id === last.id && row.lastUsedAt === last.at) : -1;
  let recent;
  let oldest;
  let oldestTime = Infinity;
  let newestTime = -Infinity;
  for (let i = 1; i <= candidates.length; i++) {
    const index = (cursor + i) % candidates.length;
    const row = candidates[index];
    const time = row.lastUsedAt ? Date.parse(row.lastUsedAt) : NaN;
    const used = Number.isFinite(time) ? time : -Infinity;
    if (used < oldestTime || (used === -Infinity && (row.priority ?? Infinity) < (oldest.priority ?? Infinity))) {
      oldest = row;
      oldestTime = used;
    }
    if (used > newestTime || (index === cursor && used === newestTime)) {
      recent = row;
      newestTime = used;
    }
  }
  const sticky = recent && (recent.consecutiveUseCount || 0) < stickyLimit;
  const connection = sticky ? recent : oldest;
  const lastUsedAt = new Date().toISOString();
  const consecutiveUseCount = sticky ? (connection.consecutiveUseCount || 0) + 1 : 1;
  setBounded(rotation, provider, { id: connection.id, at: lastUsedAt }, CACHE_LIMITS.providerMutexes);
  return { connection, lastUsedAt, consecutiveUseCount };
}

function reserve(provider, id, signal, rotateTies) {
  if (signal?.aborted) return null;
  const { active, recent } = currentState();
  let counts = active.get(provider);
  if (!counts) {
    counts = new Map();
    active.set(provider, counts);
  }
  counts.set(id, (counts.get(id) || 0) + 1);
  if (rotateTies) {
    // LRU tie-breaking stays in memory; a burst must not write one
    // lastUsedAt update per selection. Live counts are never evicted.
    const order = recent.get(provider) || new Map();
    setBounded(order, id, ++state.sequence, CACHE_LIMITS.usageCache);
    setBounded(recent, provider, order, CACHE_LIMITS.providerMutexes);
  }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    signal?.removeEventListener("abort", release);
    const remaining = counts.get(id) - 1;
    if (remaining) counts.set(id, remaining);
    else counts.delete(id);
    if (!counts.size) active.delete(provider);
  };
  signal?.addEventListener("abort", release, { once: true });
  return release;
}

// Wrap each individual model dispatch, not the combo. Give streaming paths
// ownership of an idempotent release without adding another reader or tee.
export function withAccountLoad(dispatch) {
  return async (...args) => {
    let current = null;
    const accountLoad = {
      reserve(provider, id, signal, rotateTies) {
        current = reserve(provider, id, signal, rotateTies);
      },
      release() {
        current?.();
        current = null;
      },
      detach() {
        const release = current;
        current = null;
        return release;
      },
      until(completion) {
        if (!completion?.then) return;
        const release = accountLoad.detach();
        const settle = () => release?.();
        void completion.then(settle, settle);
      },
    };
    try {
      return await dispatch(accountLoad, ...args);
    } finally {
      accountLoad.release();
    }
  };
}
