"use client";

import { memo } from "react";
import PropTypes from "prop-types";
import UsageCost from "@/shared/components/UsageCost";
import { BRAND } from "@/shared/constants/config";
import { fmt, fmtTime } from "@/shared/utils/format";
import { translate } from "@/i18n/runtime";

const count = value => Number.isSafeInteger(value) && value >= 0 ? fmt(value) : "Not specified";
const action = "min-h-10 rounded-lg px-3 text-xs font-semibold text-primary hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-primary";

// Configured keys (including unused ones) and retained request totals are a
// different report from the breakdown, which also includes legacy rollups,
// retired identities and keyless traffic. Never join the two by display name.
function UsageKeyReport({ open, onToggle, scoped, historical, selected, periodLabel, rows, error, fetching, onSelect, onRefresh }) {
  return (
    <section aria-label="API Keys" className="min-w-0">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <button type="button" aria-expanded={open} aria-controls="usage-keys" className={`${action} inline-flex items-center gap-1 border border-border-subtle bg-surface`} onClick={onToggle}>
          <span aria-hidden="true" className="material-symbols-outlined text-[18px]">key</span>
          <span>Select API key</span>
          <span aria-hidden="true" className="material-symbols-outlined text-[16px]">{open ? "expand_less" : "expand_more"}</span>
        </button>
        {selected && <span className="min-w-0 break-all text-xs font-medium" data-i18n-skip>{selected.keyName} <code>{selected.keyId}</code></span>}
        {scoped && <button type="button" className={action} onClick={() => onSelect(null)}>Clear Filters</button>}
        {(open || scoped || historical) && <button type="button" className={`${action} ml-auto`} onClick={onRefresh} disabled={fetching}>
          {fetching ? "Refreshing…" : "Refresh"}
        </button>}
      </div>
      {error ? <p role="alert" className="mt-2 text-sm text-warning">Could not load key usage.</p>
        : fetching && !rows ? <p role="status" className="mt-2 text-xs text-text-muted">Loading key usage…</p>
          : scoped && !selected ? <p role="alert" className="mt-2 text-sm text-warning">Usage unavailable for this key.</p> : null}
      <div id="usage-keys" hidden={!open} aria-busy={fetching}>
        <a className="mt-1 inline-flex min-h-10 items-center gap-1 text-xs font-medium text-primary underline underline-offset-4 focus-visible:outline-2"
          href={`${BRAND.repository}/blob/master/docs/OPERATIONS.md#per-key-usage-reports`} target="_blank" rel="noopener noreferrer">
          <span>Per-key usage API reference</span>
          <span aria-hidden="true" className="material-symbols-outlined text-[16px]">open_in_new</span>
        </a>
        {open && rows && (rows.length ? (
          <div className="mt-3 max-h-80 overflow-auto rounded-xl border border-border-subtle bg-surface" role="region" aria-label="Usage by API Key" tabIndex={0}>
            <table className="usage-data-table w-full text-left text-xs">
              <caption className="py-3 pl-4 text-left font-semibold">{translate("Stored requests · {period}", { period: periodLabel })}</caption>
              <thead className="sticky top-0 bg-surface-2 text-text-muted">
                <tr>
                  <th scope="col" className="py-3">API Key Name</th>
                  <th scope="col" className="text-right">Requests</th>
                  <th scope="col" className="text-right">Input Tokens</th>
                  <th scope="col" className="text-right">Output Tokens</th>
                  <th scope="col" className="text-right">Total Tokens</th>
                  <th scope="col" className="text-right">Recorded estimate</th>
                  <th scope="col" className="text-right">Last Used</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle">
                {rows.map(row => (
                  <tr key={row.keyId}>
                    <th scope="row" className="py-1">
                      <button type="button" aria-pressed={selected?.keyId === row.keyId} className={`${action} min-w-32 max-w-64 break-all text-left aria-pressed:bg-primary/10`} onClick={() => onSelect(row.keyId)} data-i18n-skip>
                        {row.keyName}<code className="block font-normal text-text-muted">{row.keyId}</code>
                      </button>
                    </th>
                    <td className="text-right">{fmt(row.requests)}</td>
                    <td className="text-right">{count(row.promptTokens)}</td>
                    <td className="text-right">{count(row.completionTokens)}</td>
                    <td className="text-right">{count(row.totalTokens)}</td>
                    <td className="text-right"><UsageCost value={row.cost} coverage={row.costCoverage?.totalCost} /></td>
                    <td className="whitespace-nowrap text-right">{fmtTime(row.lastUsed)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p role="status" className="mt-2 text-sm text-text-muted">No API keys yet</p>)}
      </div>
    </section>
  );
}

UsageKeyReport.propTypes = {
  open: PropTypes.bool.isRequired, scoped: PropTypes.bool.isRequired, historical: PropTypes.bool, selected: PropTypes.object,
  rows: PropTypes.array, error: PropTypes.object, fetching: PropTypes.bool.isRequired,
  periodLabel: PropTypes.string.isRequired, onToggle: PropTypes.func.isRequired,
  onSelect: PropTypes.func.isRequired, onRefresh: PropTypes.func.isRequired,
};

export default memo(UsageKeyReport);
