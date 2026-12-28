"use client";

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";

export const CONNECTIONS_PER_PAGE = 40;

// Both provider views pass absolute indexes, including a neighbor off the
// current page. Never replay a write when the outcome is uncertain.
export function useConnectionMove(providerId, connections, setConnections, reload, canMove) {
  const scope = useMemo(() => ({ providerId }), [providerId]);
  const current = useRef(null);
  const listRef = useRef(null);
  const [move, setMove] = useState(null);
  const moving = move?.scope === scope && move.pending;

  useLayoutEffect(() => {
    const controller = new AbortController();
    current.current = { scope, signal: controller.signal };
    return () => {
      current.current = null;
      controller.abort();
    };
  }, [scope]);

  // Keep row callbacks stable on activation/proxy edits. Only use the order
  // from the committed render, not a render React may still discard.
  useLayoutEffect(() => {
    const view = current.current;
    view.connections = canMove ? connections : null;
    if (!moving && view.list) {
      const { list, button } = view;
      view.list = view.button = null;
      if (button && document.activeElement === document.body && list === listRef.current) {
        (button.isConnected && !button.disabled ? button : list).focus();
      }
    }
  }, [scope, connections, moving, canMove]);

  const handleSwapPriority = useCallback(async (from, to) => {
    const view = current.current;
    if (view?.scope !== scope || view.pending || !view.connections) return;
    const connection = view.connections[from];
    const neighbor = view.connections[to];
    if (connection?.provider !== providerId || neighbor?.provider !== providerId) return;
    view.pending = true;
    view.list = listRef.current;
    view.button = view.list?.contains(document.activeElement) ? document.activeElement : null;
    setMove({ scope, pending: true });
    const result = await fetch(`/api/providers/${encodeURIComponent(connection.id)}`, {
      method: "PUT", headers: { "Content-Type": "application/json" }, signal: view.signal,
      body: JSON.stringify({ move: { provider: providerId, direction: from < to ? "down" : "up", neighborId: neighbor.id } }),
    }).then(response => response.ok ? response.json() : null).catch(() => null);
    if (current.current !== view) return;

    const failed = result?.connection?.id !== connection.id || result?.neighbor?.id !== neighbor.id;
    const samePair = rows => rows?.[from]?.id === connection.id && rows[to]?.id === neighbor.id;
    if (failed || result.connection.priority !== to + 1 || result.neighbor.priority !== from + 1
      || !samePair(view.connections)) {
      // A conflict, lost response or shifted position needs a fresh snapshot.
      await reload();
    } else {
      setConnections(previous => {
        if (!samePair(previous)) return previous;
        // SQLite also closes gaps and ties. Reuse the other objects in an
        // already normalized pool, including activation changes in flight.
        const next = previous.slice();
        [next[from], next[to]] = [previous[to], previous[from]];
        for (let i = 0; i < next.length; i++) {
          if (next[i].priority !== i + 1) next[i] = { ...next[i], priority: i + 1 };
        }
        return next;
      });
    }
    view.pending = false;
    if (current.current === view) setMove({ scope, pending: false, failed });
  }, [scope, providerId, setConnections, reload]);

  return { handleSwapPriority, listRef, moving, moveFailed: move?.scope === scope && move.failed };
}
