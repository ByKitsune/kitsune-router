"use client";

import { useCallback, useMemo, useState } from "react";

const EMPTY = { ids: new Set(), anchor: null };

// Anchor by ID, not position: a refreshed or reordered page may have changed.
export function selectVisibleRange(rows, selection, id, checked, extend) {
  const end = rows.findIndex(row => row.id === id);
  if (end < 0) return selection;
  const start = extend ? rows.findIndex(row => row.id === selection.anchor) : -1;
  const ids = new Set(selection.ids);
  for (let i = start < 0 ? end : Math.min(start, end); i <= Math.max(start, end); i++) {
    if (checked) ids.add(rows[i].id);
    else ids.delete(rows[i].id);
  }
  return { ids, anchor: start < 0 ? id : selection.anchor };
}

export function useVisibleSelection(filteredRows, pageSize) {
  const [page, setPage] = useState(0);
  const [selection, setSelection] = useState(EMPTY);
  const lastPage = Math.max(0, Math.ceil(filteredRows.length / pageSize) - 1);
  const pageIndex = Math.min(page, lastPage);
  const pageStart = pageIndex * pageSize;
  const rows = useMemo(() => filteredRows.slice(pageStart, pageStart + pageSize), [filteredRows, pageStart, pageSize]);
  const selected = useMemo(() => rows.filter(row => selection.ids.has(row.id)), [rows, selection]);
  const allSelected = rows.length > 0 && selected.length === rows.length;
  const partlySelected = !allSelected && selected.length > 0;
  const selectAllRef = useCallback(input => {
    if (input) input.indeterminate = partlySelected;
  }, [partlySelected]);

  // Don't let a stale selection silently reappear when a later refresh restores
  // a hidden row. Reconcile before committing the controls, not in an effect.
  if (pageIndex !== page) {
    setPage(pageIndex);
    setSelection(EMPTY);
  } else if (selected.length !== selection.ids.size || (selection.anchor && !rows.some(row => row.id === selection.anchor))) {
    setSelection({ ids: new Set(selected.map(row => row.id)), anchor: null });
  }

  const goToPage = index => {
    setSelection(EMPTY);
    setPage(index);
  };
  const selectAll = () => setSelection(allSelected ? EMPTY : { ids: new Set(rows.map(row => row.id)), anchor: null });
  const retainSelection = ids => setSelection({ ids, anchor: null });
  const clearSelection = () => setSelection(EMPTY);
  const checkboxProps = id => ({
    checked: selection.ids.has(id),
    onChange(event) {
      const { checked } = event.target;
      const { shiftKey } = event.nativeEvent;
      setSelection(prev => selectVisibleRange(rows, prev, id, checked, shiftKey));
    },
    onKeyDown(event) {
      if (!event.shiftKey || event.key !== " ") return;
      event.preventDefault();
      if (event.repeat) return;
      const checked = !event.currentTarget.checked;
      setSelection(prev => selectVisibleRange(rows, prev, id, checked, true));
    },
  });
  return { rows, selected, allSelected, selectAllRef, checkboxProps, selectAll, clearSelection, retainSelection,
    pageStart, pageIndex, lastPage, goToPage };
}

// Limit management requests independently of pool size. A route change stops
// new dispatch; the caller also gives the same signal to every in-flight fetch.
export async function forEachRow(rows, signal, visit, concurrency = 4) {
  let cursor = 0;
  const worker = async () => {
    while (!signal.aborted && cursor < rows.length) await visit(rows[cursor++]);
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, rows.length) }, worker));
}

// Both management PUTs echo the stored object. A redirect to login, malformed
// success, or success for a different account must not flip the dashboard switch.
export async function setRowsActive(resource, rows, isActive, signal) {
  const updated = new Set();
  const failed = new Set();
  const body = JSON.stringify({ isActive });
  await forEachRow(rows, signal, async ({ id }) => {
    try {
      const response = await fetch(`/api/${resource}/${encodeURIComponent(id)}`, {
        method: "PUT", headers: { "Content-Type": "application/json" }, body, signal,
      });
      const data = response.ok ? await response.json() : null;
      const row = resource === "providers" ? data?.connection : data?.proxyPool;
      if (row?.id === id && row.isActive === isActive) updated.add(id);
      else failed.add(id);
    } catch {
      if (!signal.aborted) failed.add(id);
    }
  });
  return { updated, failed };
}
