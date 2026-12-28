"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Input, Select } from "@/shared/components";
import { useVisibleSelection } from "@/shared/hooks/useVisibleSelection.js";
import { translate } from "@/i18n/runtime";
import { isConnectionPaused } from "@/shared/utils/quotaCaps.js";
import { CONNECTIONS_PER_PAGE } from "../useConnectionMove";
import { connectionHold, connectionName, connectionPlan, INITIAL_VIEW, projectConnections } from "../connectionView.js";
import ConnectionRow from "../[id]/ConnectionRow";

const statusOptions = [
  { value: "all", label: "All" },
  { value: "enabled", label: "Enabled" },
  { value: "disabled", label: "Disabled" },
  { value: "healthy", label: "Healthy" },
  { value: "error", label: "Error" },
  { value: "auth", label: "401 / 403" },
  { value: "restricted", label: "Restricted or needs sign-in" },
  { value: "paused", label: "Paused" },
  { value: "unknown", label: "Unverified" },
];
const probeOptions = [...statusOptions, { value: "failed", label: "Failed checks" }];
const sortOptions = [
  { value: "priority", label: "Priority" },
  { value: "name", label: "Name" },
  { value: "enabled", label: "Enabled first" },
  { value: "disabled", label: "Disabled first" },
  { value: "healthy", label: "Healthy first" },
  { value: "error", label: "Errors first" },
];

export function useConnectionView(connections, probes, onViewChange) {
  const [filters, setFilters] = useState(INITIAL_VIEW);
  const [now, setNow] = useState(() => Date.now());
  const rangeRef = useRef(null);
  const headingRef = useRef(null);
  const { matches, nextExpiry: filterExpiry } = useMemo(() => projectConnections(connections, filters, probes, now),
    [connections, filters, probes, now]);
  // The model picker needs eligible accounts in routing order, never display
  // order. A temporary pause expires without changing the operator switch.
  const { available, nextResume } = useMemo(() => {
    const available = [];
    let nextResume = Infinity;
    if (probes) for (const row of connections) {
      if (row.isActive === false || connectionHold(row, probes[row.id])) continue;
      if (isConnectionPaused(row, now)) nextResume = Math.min(nextResume, Date.parse(row.pausedUntil));
      else available.push(row);
    }
    return { available, nextResume };
  }, [connections, now, probes]);
  const nextExpiry = Math.min(filterExpiry, nextResume);
  const plans = useMemo(() => {
    if (connections[0]?.provider !== "codex") return [];
    const values = new Set();
    for (const row of connections) {
      const plan = connectionPlan(row);
      if (plan) values.add(plan);
    }
    return [...values].sort();
  }, [connections]);
  const selection = useVisibleSelection(matches, CONNECTIONS_PER_PAGE);
  // A status filter must include expiring rows that are not currently mounted.
  // Only deadline changes need a new view; the row ticker owns seconds.
  useEffect(() => {
    if (!Number.isFinite(nextExpiry)) return;
    const delay = Math.max(1, Math.min(2147483647, nextExpiry - Date.now()));
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [nextExpiry, now]);

  const goToPage = page => {
    selection.goToPage(page);
    onViewChange?.();
    if (page === 0 || page === selection.lastPage) rangeRef.current?.focus();
  };
  const change = patch => {
    setFilters(patch ? { ...filters, ...patch } : INITIAL_VIEW);
    if (patch?.sort || patch?.status) setNow(Date.now());
    selection.goToPage(0);
    onViewChange?.();
    if (!patch) headingRef.current?.focus();
  };
  const filtered = !!filters.query.trim() || filters.status !== "all" || !!filters.plan;
  return { selection, matches, filters, filtered, canMove: !filtered && filters.sort === "priority",
    change, goToPage, plans, headingRef, rangeRef, probes, available, now, total: connections.length };
}

export function ConnectionTools({ view, busy, selectingDisabled = false, serviceRetired = false, children }) {
  const { selection, matches, filters, canMove, change, goToPage, plans, rangeRef, probes, total } = view;
  const { rows, pageIndex, pageStart, lastPage, selected, selectAllRef, allSelected, selectAll, clearSelection } = selection;
  const showPlans = plans.length > 1 || !!filters.plan;
  const hasFilters = !canMove || !!filters.query;
  return (
    <>
      {(total > 1 || hasFilters) && (
        <div className="mb-2 flex min-w-0 flex-wrap items-center gap-2">
          <Input type="search" icon="search" aria-label="Search connections" placeholder="Search connections"
            title="Search by name, email, plan or last error" className="flex-[1_1_14rem]" inputClassName="sm:min-h-9 sm:py-1.5"
            value={filters.query} disabled={busy} onChange={event => change({ query: event.target.value })} />
          {!serviceRetired && <Select aria-label="Filter connections by status" options={probes ? probeOptions : statusOptions}
            className="max-w-full grow sm:grow-0" selectClassName="sm:min-h-9 sm:py-1.5" value={filters.status}
            disabled={busy} onChange={event => change({ status: event.target.value })} />}
          {showPlans && <select aria-label="Filter connections by plan" value={filters.plan} disabled={busy}
            className="min-h-11 min-w-0 grow rounded-lg border border-border bg-surface px-3 text-base sm:min-h-9 sm:grow-0 sm:text-sm"
            onChange={event => change({ plan: event.target.value })}>
            <option value="">All plans</option>
            {filters.plan && !plans.includes(filters.plan) && <option data-i18n-skip value={filters.plan}>{filters.plan}</option>}
            {plans.map(plan => <option key={plan} data-i18n-skip value={plan}>{plan}</option>)}
          </select>}
          {!serviceRetired && <Select aria-label="Sort connections" options={sortOptions} className="max-w-full grow sm:grow-0" selectClassName="sm:min-h-9 sm:py-1.5"
            value={filters.sort} disabled={busy} onChange={event => change({ sort: event.target.value })} />}
          {hasFilters && <Button size="sm" variant="ghost" disabled={busy} onClick={() => change(null)}>Clear filters</Button>}
        </div>
      )}
      {!rows.length ? <p role="status" className="py-2 text-sm text-text-muted">No connections match your filters.</p>
        : <>
          {!canMove && !serviceRetired && <p className="mb-2 text-xs text-text-muted">Clear filters to change priority.</p>}
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border-subtle pb-2">
            {!serviceRetired && <label className="flex min-h-10 cursor-pointer items-center gap-2 pl-1 text-xs text-text-muted sm:pl-2">
              <input ref={selectAllRef} type="checkbox" checked={allSelected} disabled={busy || selectingDisabled}
                onChange={selectAll} className="size-4 accent-primary" />
              {lastPage > 0 ? "Select page" : "Select all"}
            </label>}
            <div className="flex flex-wrap items-center gap-x-2">
              <span ref={rangeRef} tabIndex={-1} className="text-xs tabular-nums text-text-muted" aria-live="polite" aria-atomic="true">
                {pageStart + 1}–{pageStart + rows.length} / {matches.length}
              </span>
              {lastPage > 0 && <div className="flex items-center">
                {lastPage > 1 && <Button variant="ghost" size="sm" icon="first_page" className="w-11" aria-label="First Page" disabled={busy || !pageIndex} onClick={() => goToPage(0)} />}
                <Button variant="ghost" size="sm" icon="chevron_left" className="w-11" aria-label="Previous page" disabled={busy || !pageIndex} onClick={() => goToPage(pageIndex - 1)} />
                <Button variant="ghost" size="sm" icon="chevron_right" className="w-11" aria-label="Next page" disabled={busy || pageIndex === lastPage} onClick={() => goToPage(pageIndex + 1)} />
                {lastPage > 1 && <Button variant="ghost" size="sm" icon="last_page" className="w-11" aria-label="Last Page" disabled={busy || pageIndex === lastPage} onClick={() => goToPage(lastPage)} />}
              </div>}
            </div>
          </div>
          {!serviceRetired && selected.length > 0 && <div className="flex min-w-0 flex-wrap items-center gap-2 border-b border-border-subtle py-2">
            <span role="status" className="mr-auto text-xs tabular-nums text-text-muted">{translate("{count} selected", { count: selected.length })}</span>
            {children}
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { clearSelection(); rangeRef.current?.focus(); }}>Clear selection</Button>
          </div>}
        </>}
    </>
  );
}

const testing = { state: "testing" };
const queued = { state: "queued" };

export function ConnectionRows({ view, listRef, busy, serviceRetired = false, autoPing, testingId, ...rowProps }) {
  const { selection, canMove, probes, total } = view;
  const { rows, pageIndex, pageStart } = selection;
  if (!rows.length) return null;
  return (
    <fieldset key={pageIndex} ref={listRef} disabled={busy} aria-busy={busy} aria-label="Connections" tabIndex={-1}
      className="flex min-w-0 flex-col divide-y divide-border-subtle max-h-[min(500px,65dvh)] overflow-y-auto pr-1">
      {/* Pagination already bounds the DOM. Reserve the actual row heights
          so a jump to a distant control cannot land on another account. */}
      {rows.map((row, offset) => (
        <div key={row.id} className="flex min-w-0 shrink-0 items-stretch">
          {!serviceRetired && <label className="flex shrink-0 cursor-pointer items-center px-1 sm:px-2">
            <input type="checkbox" aria-label={translate("Select {name}", { name: connectionName(row) || `#${row.priority ?? pageStart + offset + 1}` })}
              {...selection.checkboxProps(row.id)} className="size-4 accent-primary" />
          </label>}
          <div className="min-w-0 flex-1">
            <ConnectionRow {...rowProps} connection={row} serviceRetired={serviceRetired}
              isFirst={!canMove || pageStart + offset === 0} isLast={!canMove || pageStart + offset === total - 1}
              index={pageStart + offset} oneByOneStatus={probes?.[row.id] || (testingId ? testingId === row.id ? testing : queued : null)}
              autoPingOn={autoPing && row.authType === "oauth" ? autoPing[row.id] === true : null}
              blockAutoPing={!!autoPing && isConnectionPaused(row, view.now)} />
          </div>
        </div>
      ))}
    </fieldset>
  );
}
