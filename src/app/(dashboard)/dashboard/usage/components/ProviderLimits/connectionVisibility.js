import { useCallback, useEffect, useRef, useState } from "react";
import { ACCOUNT_PAGE_SIZE_MAX, getConnectionLabel } from "./utils";

const STORAGE_KEY = "quotaHiddenConnectionIds";

// Only IDs cross the storage boundary. Labels come from the authenticated
// tracker response, never from localStorage or a request made with a stored ID.
export function readHiddenConnections() {
  const hidden = new Map();
  try {
    const ids = JSON.parse(window.localStorage.getItem(STORAGE_KEY));
    if (Array.isArray(ids)) {
      for (const id of ids) {
        if (typeof id === "string" && /^[\w.:-]+$/.test(id)) hidden.set(id, null);
      }
    }
  } catch {
    // Storage may be blocked or contain an invalid preference.
  }
  return hidden;
}

export function saveHiddenConnections(hidden) {
  try {
    if (hidden.size) window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...hidden.keys()]));
    else window.localStorage.removeItem(STORAGE_KEY);
    return true;
  } catch {
    return false;
  }
}

export function connectionVisibilityLabel(connection) {
  return `${connection.provider} · ${getConnectionLabel(connection) || connection.id.slice(-8)}`;
}

export function visibleConnections(connections, hidden) {
  return hidden.size ? connections.filter(({ id }) => !hidden.has(id)) : connections;
}

// A filtered or paginated response cannot prove that an absent ID was deleted.
export function matchHiddenConnections(hidden, connections, eligibleCount, invalidateLabels = false) {
  if (!hidden.size) return hidden;
  const complete = connections.length === eligibleCount;
  const next = complete ? new Map() : new Map(hidden);
  if (!complete && invalidateLabels) {
    for (const id of next.keys()) next.set(id, null);
  }
  for (const connection of connections) {
    if (hidden.has(connection.id)) next.set(connection.id, connectionVisibilityLabel(connection));
  }
  return next;
}

// Resolve off-page labels only when needed, without fetching their quotas.
// Prune only after a complete, consistent enumeration of the eligible IDs.
export async function resolveHiddenConnections(hidden, eligibleCount, signal) {
  const seen = new Set();
  const found = new Map();
  const pages = Math.ceil(eligibleCount / ACCOUNT_PAGE_SIZE_MAX);
  for (let page = 1; page <= pages; page++) {
    const response = await fetch(`/api/providers/client?page=${page}&pageSize=${ACCOUNT_PAGE_SIZE_MAX}`, { signal });
    if (!response.ok) return null;
    const data = await response.json();
    if (data.totals?.eligibleConnections !== eligibleCount || !Array.isArray(data.connections)) return null;
    for (const connection of data.connections) {
      seen.add(connection.id);
      if (hidden.has(connection.id)) found.set(connection.id, connectionVisibilityLabel(connection));
    }
    if (found.size === hidden.size) return found;
  }
  return seen.size === eligibleCount ? found : null;
}

export function useConnectionVisibility() {
  const [hidden, setHidden] = useState(() => new Map());
  const [unsaved, setUnsaved] = useState(false);
  // Refreshes need the latest selection when the page response arrives, but
  // changing visibility must not restart polling or refetch sibling accounts.
  const current = useRef(null);
  const eligibleCount = useRef(null);

  const update = useCallback((next, persist = true) => {
    current.current = next;
    setHidden(next);
    if (persist) setUnsaved(!saveHiddenConnections(next));
  }, []);

  const acceptPage = useCallback((connections, total) => {
    const previous = current.current ?? readHiddenConnections();
    const next = matchHiddenConnections(previous, connections, total, eligibleCount.current !== total);
    eligibleCount.current = total;
    if (current.current !== next) update(next, next.size !== previous.size);
    return visibleConnections(connections, next);
  }, [update]);

  useEffect(() => {
    if (!eligibleCount.current || !hidden.size || ![...hidden.values()].includes(null)) return;
    const controller = new AbortController();
    resolveHiddenConnections(hidden, eligibleCount.current, controller.signal)
      .then((next) => {
        if (next && !controller.signal.aborted && current.current === hidden) {
          update(next, next.size !== hidden.size);
        }
      })
      .catch(() => { /* Keep the saved IDs until the next successful refresh. */ });
    return () => controller.abort();
  }, [hidden, update]);

  return { hidden, unsaved, update, acceptPage };
}
