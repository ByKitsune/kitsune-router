"use client";

import { useState, Fragment } from "react";
import PropTypes from "prop-types";
import Card from "@/shared/components/Card";
import UsageCost from "@/shared/components/UsageCost";
import { fmt, fmtCompact, fmtCost, fmtTime } from "@/shared/utils/format";

function SortIcon({ field, currentSort, currentOrder }) {
  if (currentSort !== field) return <span aria-hidden="true" className="ml-1 opacity-20">↕</span>;
  return <span aria-hidden="true" className="ml-1">{currentOrder === "asc" ? "↑" : "↓"}</span>;
}

SortIcon.propTypes = {
  field: PropTypes.string.isRequired,
  currentSort: PropTypes.string.isRequired,
  currentOrder: PropTypes.string.isRequired,
};

const TOKEN_COLUMNS = [
  { field: "promptTokens", label: "Input Tokens" },
  { field: "cachedTokens", label: "Cached" },
  { field: "completionTokens", label: "Output Tokens" },
  { field: "totalTokens", label: "Total Tokens" },
];
const COST_COLUMNS = [
  { field: "inputCost", label: "Input Cost" },
  { field: "cachedCost", label: "Cached Cost" },
  { field: "outputCost", label: "Output Cost" },
  { field: "cost", label: "Total Cost" },
];
const number = new Intl.NumberFormat();
const tokenCount = value => Number.isSafeInteger(value) && value >= 0 ? number.format(value) : "Not specified";

function ValueCells({ item, viewMode }) {
  if (viewMode === "tokens") {
    return (
      <>
        <td className="px-6 py-3 text-right text-text-muted">
          {tokenCount(item.promptTokens)}
        </td>
        <td className="px-6 py-3 text-right text-text-muted">
          {tokenCount(item.cachedTokens)}
        </td>
        <td className="px-6 py-3 text-right text-text-muted">
          {tokenCount(item.completionTokens)}
        </td>
        <td className="px-6 py-3 text-right font-medium">
          {tokenCount(item.totalTokens)}
        </td>
      </>
    );
  }
  return (
    <>
      <td className="px-6 py-3 text-right text-text-muted">
        <UsageCost value={item.inputCost} coverage={item.costCoverage?.inputCost} />
      </td>
      <td className="px-6 py-3 text-right text-text-muted">
        <UsageCost value={item.cachedCost} coverage={item.costCoverage?.cachedCost} />
      </td>
      <td className="px-6 py-3 text-right text-text-muted">
        <UsageCost value={item.outputCost} coverage={item.costCoverage?.outputCost} />
      </td>
      <td className="px-6 py-3 text-right font-medium text-text-main">
        <UsageCost value={item.totalCost !== undefined ? item.totalCost : item.cost} coverage={item.costCoverage?.totalCost} />
      </td>
    </>
  );
}

ValueCells.propTypes = {
  item: PropTypes.object.isRequired,
  viewMode: PropTypes.string.isRequired,
};

function readExpanded(storageKey) {
  if (typeof window === "undefined") return new Set();
  try {
    const keys = JSON.parse(window.localStorage.getItem(storageKey));
    if (Array.isArray(keys)) return new Set(keys.filter(key => typeof key === "string"));
  } catch {
    // Unavailable storage or a malformed preference must not block the table.
  }
  return new Set();
}

// UsageStats mounts after the first browser fetch. A change of grouping owns
// a new set of expansion keys, never the last table's state.
export default function UsageTable(props) {
  return <UsageTablePanel key={props.storageKey} {...props} />;
}

function UsageTablePanel({
  title,
  columns,
  groupedData,
  tableType,
  sortBy,
  sortOrder,
  onToggleSort,
  viewMode,
  storageKey,
  renderDetailCells,
  renderSummaryCells,
  emptyMessage,
}) {
  const [expanded, setExpanded] = useState(() => readExpanded(storageKey));
  const toggleGroup = groupKey => {
    const next = new Set(expanded);
    if (!next.delete(groupKey)) next.add(groupKey);
    setExpanded(next);
    try {
      window.localStorage.setItem(storageKey, JSON.stringify([...next]));
    } catch {
      // Expansion still works for this view if the browser blocks storage.
    }
  };

  const valueColumns = viewMode === "tokens" ? TOKEN_COLUMNS : COST_COLUMNS;
  const totalColSpan = columns.length + valueColumns.length;

  return (
    <Card padding="none" className="usage-breakdown-panel min-w-0 overflow-hidden">
      {title && <div className="border-b border-border-subtle p-5 sm:px-6">
        <h3 className="font-semibold tracking-tight">{title}</h3>
      </div>}
      <div className="max-h-[560px] overflow-auto overscroll-contain" role="region" aria-label={title || "Usage breakdown table"} tabIndex={0}>
        <table className="usage-data-table w-full min-w-[760px] text-left text-xs">
          <caption className="sr-only">{title || "Usage breakdown table"}</caption>
          <thead className="sticky top-0 z-10 bg-surface-2 text-[11px] font-medium text-text-muted">
            <tr>
              {columns.map((col) => (
                <th
                  key={col.field}
                  scope="col"
                  aria-sort={sortBy === col.field ? (sortOrder === "asc" ? "ascending" : "descending") : "none"}
                  className={`px-6 py-2 ${col.align === "right" ? "text-right" : ""}`}
                >
                  <button type="button" onClick={() => onToggleSort(tableType, col.field)} className="min-h-10 whitespace-nowrap text-left hover:text-primary">
                    {col.label}{" "}<SortIcon field={col.field} currentSort={sortBy} currentOrder={sortOrder} />
                  </button>
                </th>
              ))}
              {valueColumns.map((col) => (
                <th
                  key={col.field}
                  scope="col"
                  aria-sort={sortBy === col.field ? (sortOrder === "asc" ? "ascending" : "descending") : "none"}
                  className="px-6 py-2 text-right"
                >
                  <button type="button" onClick={() => onToggleSort(tableType, col.field)} className="min-h-10 whitespace-nowrap hover:text-primary">
                    {col.label}{" "}<SortIcon field={col.field} currentSort={sortBy} currentOrder={sortOrder} />
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-border-subtle">
            {groupedData.map((group) => (
              <Fragment key={group.groupKey}>
                {/* Group summary row */}
                <tr
                  className={`group-summary transition-colors ${group.items.length ? "cursor-pointer hover:bg-surface-2/60" : ""}`}
                  onClick={group.items.length ? () => toggleGroup(group.groupKey) : undefined}
                >
                  <td className="px-6 py-3">
                    <button
                      type="button"
                      disabled={!group.items.length}
                      aria-expanded={group.items.length ? expanded.has(group.groupKey) : undefined}
                      onClick={event => { event.stopPropagation(); toggleGroup(group.groupKey); }}
                      className="flex min-h-10 max-w-xs items-center gap-2 text-left"
                    >
                      <span aria-hidden="true" className={`material-symbols-outlined shrink-0 text-[18px] text-text-muted transition-transform duration-150 ${group.items.length ? "" : "invisible"} ${expanded.has(group.groupKey) ? "rotate-90" : ""}`}>
                        chevron_right
                      </span>
                      <span className="min-w-0">
                        <span title={group.groupLabel} data-i18n-skip="true" className={`block truncate font-semibold transition-colors ${group.summary.pending > 0 ? "text-primary" : ""}`}>
                          {group.groupLabel ?? group.groupKey}
                        </span>
                        {group.groupDescription && <span title={group.groupDescription} data-i18n-skip="true" className="mt-0.5 block w-max max-w-[14rem] break-all font-mono text-[10px] text-text-muted">{group.groupDescription}</span>}
                        {group.summary.pending > 0 && (
                          <span className="mt-1 block text-[11px] font-medium text-primary">
                            <span>Active</span>: {fmt(group.summary.pending)}
                          </span>
                        )}
                      </span>
                    </button>
                  </td>
                  {renderSummaryCells(group)}
                  <ValueCells item={group.summary} viewMode={viewMode} />
                </tr>
                {/* Detail rows */}
                {expanded.has(group.groupKey) && group.items.map((item) => (
                  <tr
                    key={`detail-${item.key}`}
                    className="group-detail usage-request-row bg-surface-2/20 transition-colors hover:bg-surface-2/50"
                  >
                    {renderDetailCells(item)}
                    <ValueCells item={item} viewMode={viewMode} />
                  </tr>
                ))}
              </Fragment>
            ))}
            {groupedData.length === 0 && (
              <tr>
                <td colSpan={totalColSpan} className="px-6 py-14 text-center text-text-muted">
                  {emptyMessage}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {viewMode === "tokens" && groupedData.length > 0 && (
        <p className="border-t border-border-subtle px-4 py-2.5 text-xs text-text-muted">Cached tokens are included in input, not added to the total.</p>
      )}
    </Card>
  );
}

UsageTable.propTypes = UsageTablePanel.propTypes = {
  title: PropTypes.string.isRequired,
  columns: PropTypes.arrayOf(PropTypes.shape({
    field: PropTypes.string.isRequired,
    label: PropTypes.string.isRequired,
    align: PropTypes.string,
  })).isRequired,
  groupedData: PropTypes.array.isRequired,
  tableType: PropTypes.string.isRequired,
  sortBy: PropTypes.string.isRequired,
  sortOrder: PropTypes.string.isRequired,
  onToggleSort: PropTypes.func.isRequired,
  viewMode: PropTypes.string.isRequired,
  storageKey: PropTypes.string.isRequired,
  renderDetailCells: PropTypes.func.isRequired,
  renderSummaryCells: PropTypes.func.isRequired,
  emptyMessage: PropTypes.string.isRequired,
};

// Re-export utilities for use in UsageStats orchestrator
export { fmt, fmtCompact, fmtCost, fmtTime };
