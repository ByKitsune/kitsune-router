"use client";

import { useMemo, useRef, useState } from "react";
import { translate } from "@/i18n/runtime";
import Button from "@/shared/components/Button";
import { moveSelection } from "./comboOrder";

// A selected saved row is a snapshot, not permission to act on a different
// route reusing the same ID after a refresh. Draft IDs only live in one modal.
export function useRowSelection(rows, same) {
  const [checked, setChecked] = useState(() => new Map());
  const anchor = useRef(null);
  const selected = useMemo(() => {
    const current = new Map();
    if (checked.size) for (const row of rows) {
      const snapshot = checked.get(row.id);
      if (snapshot && (!same || same(row, snapshot))) current.set(row.id, row);
    }
    return current;
  }, [checked, rows, same]);
  const clear = () => { anchor.current = null; setChecked(new Map()); };
  const toggleAll = enabled => {
    anchor.current = null;
    setChecked(enabled ? new Map(rows.map(row => [row.id, row])) : new Map());
  };
  const toggle = (row, event) => {
    const next = new Map(selected);
    const set = item => event.target.checked ? next.set(item.id, item) : next.delete(item.id);
    const from = event.nativeEvent.shiftKey ? rows.indexOf(anchor.current) : -1;
    if (from < 0) set(row);
    else {
      const to = rows.indexOf(row);
      for (let i = Math.min(from, to); i <= Math.max(from, to); i++) set(rows[i]);
    }
    anchor.current = row;
    setChecked(next);
  };
  return { selected, clear, toggle, toggleAll };
}

export function SelectAllRows({ selection, count, disabled, children }) {
  const size = selection.selected.size;
  return <label className="flex min-h-9 items-center gap-2 text-xs text-text-muted">
    <input type="checkbox" disabled={disabled || !count} checked={!!count && size === count}
      ref={node => { if (node) node.indeterminate = size > 0 && size < count; }}
      onChange={event => selection.toggleAll(event.target.checked)} />
    {children}
  </label>;
}

export function MoveToPosition({ rows, selected, onMove, listRef, disabled }) {
  const position = useRef(null);
  const max = rows.length - selected.size + 1;
  if (!selected.size || max < 2) return null;
  const move = () => {
    const input = position.current;
    if (!input.reportValidity()) return;
    onMove(moveSelection(rows, selected, input.valueAsNumber));
    input.value = "";
    requestAnimationFrame(() => listRef.current?.querySelector("[data-order-select]:checked")?.focus());
  };
  return <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs text-text-muted">
    <label className="flex flex-wrap items-center gap-2">
      {translate("Start at position (1–{max})", { max })}
      <input ref={position} type="number" min={1} max={max} required step={1} inputMode="numeric" disabled={disabled}
        aria-label="Move to position" className="min-h-9 w-20 rounded border border-border bg-surface px-2 tabular-nums text-text-main focus-visible:ring-2 focus-visible:ring-primary"
        onKeyDown={event => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          move();
        }} />
    </label>
    <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={move}>Move selected</Button>
  </div>;
}
