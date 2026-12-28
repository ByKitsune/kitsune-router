"use client";

import { useEffect, useState } from "react";
import PropTypes from "prop-types";
import UsageCost from "./UsageCost";
import UsageRepricing from "./UsageRepricing";
import { fmt } from "@/shared/utils/format";
import { translate } from "@/i18n/runtime";

const REFRESH_INTERVAL_MS = 60_000;
const REQUEST_TIMEOUT_MS = 20_000;

function Comparison({ item, credits = false }) {
  if (!item) return "—";
  const value = item.subtotal;
  return (
    <div className="tabular-nums">
      {credits ? (value === null ? "—" : new Intl.NumberFormat(undefined, { maximumSignificantDigits: 7 }).format(value))
        : <UsageCost value={value} />}
      <div className="text-[11px] font-normal text-text-muted">
        {translate("{priced} of {total} priced", { priced: fmt(item.priced), total: fmt(item.requests) })}
      </div>
    </div>
  );
}
Comparison.propTypes = { item: PropTypes.object, credits: PropTypes.bool };

function ModelCosts({ models, recordedModels }) {
  const api = models.some(entry => entry.apiEquivalent);
  const credits = models.some(entry => entry.purchasedCredits);
  return (
    <div className="mt-2 max-h-80 overflow-auto rounded-lg border border-border-subtle">
      <table className="w-full min-w-[28rem] text-left text-xs">
        <thead className="sticky top-0 bg-surface-2 text-text-muted">
          <tr>
            <th scope="col" className="px-3 py-2">Model</th>
            <th scope="col" className="px-3 py-2 text-right">Stored requests</th>
            <th scope="col" className="px-3 py-2 text-right">Recorded estimate</th>
            <th scope="col" className="px-3 py-2 text-right">Estimate at current rates</th>
            {api && <th scope="col" className="px-3 py-2 text-right">API equivalent</th>}
            {credits && <th scope="col" className="px-3 py-2 text-right">Codex credits</th>}
          </tr>
        </thead>
        <tbody className="divide-y divide-border-subtle">
          {models.map((entry) => {
            const key = entry.provider ? `${entry.model} (${entry.provider})` : entry.model;
            const recorded = recordedModels?.[key];
            return (
              <tr key={JSON.stringify([entry.provider, entry.model])}>
                <th scope="row" className="px-3 py-2 font-normal">
                  <code className="break-all">{entry.model}</code>
                  {entry.provider && <p className="text-text-muted" data-i18n-skip="true">{entry.provider}</p>}
                </th>
                <td className="px-3 py-2 text-right tabular-nums">{fmt(entry.totalRequests)}</td>
                <td className="px-3 py-2 text-right tabular-nums"><UsageCost value={recorded?.totalCost === undefined ? recorded?.cost : recorded.totalCost} coverage={recorded?.costCoverage?.totalCost} /></td>
                <td className="px-3 py-2 text-right tabular-nums"><UsageCost value={entry.totalCost} coverage={entry.costCoverage?.totalCost} /></td>
                {api && <td className="px-3 py-2 text-right"><Comparison item={entry.apiEquivalent} /></td>}
                {credits && <td className="px-3 py-2 text-right"><Comparison item={entry.purchasedCredits} credits /></td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

export default function UsageCurrentPricing({ period, recordedUsage, onRepriced }) {
  const [snapshot, setSnapshot] = useState(null);
  const [attempt, setAttempt] = useState(0);
  const [showModels, setShowModels] = useState(false);

  useEffect(() => {
    let active = true;
    let request = null;
    let timeout = null;
    const refresh = async () => {
      if (!active || request || document.visibilityState === "hidden") return;
      const controller = new AbortController();
      request = controller;
      setSnapshot(previous => ({ period, pending: true, data: previous?.period === period ? previous.data : null }));
      let timedOut = false;
      timeout = setTimeout(() => { timedOut = true; controller.abort(); }, REQUEST_TIMEOUT_MS);
      try {
        const response = await fetch(`/api/usage/current-pricing?period=${encodeURIComponent(period)}`, { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Current price estimate request failed");
        const data = await response.json();
        if (timedOut || !Number.isSafeInteger(data?.totalRequests) || data.totalRequests < 0
            || (data.period !== undefined && data.period !== period) || !Number.isFinite(Date.parse(data.pricedAt))
            || (data.models !== undefined && (!Array.isArray(data.models) || data.models.some(entry =>
              !Number.isSafeInteger(entry?.totalRequests) || entry.totalRequests < 0 ||
              (entry.model != null && typeof entry.model !== "string") || (entry.provider != null && typeof entry.provider !== "string"))))) {
          throw new Error("Invalid current price estimate");
        }
        if (active && !controller.signal.aborted) setSnapshot({ period, data, failed: false });
      } catch {
        if (active && (!controller.signal.aborted || timedOut)) {
          setSnapshot((previous) => ({ period, data: previous?.period === period ? previous.data : null, failed: true }));
        }
      } finally {
        clearTimeout(timeout);
        request = null;
      }
    };
    const interval = setInterval(refresh, REFRESH_INTERVAL_MS);
    document.addEventListener("visibilitychange", refresh);
    void refresh();
    return () => {
      active = false;
      clearInterval(interval);
      clearTimeout(timeout);
      document.removeEventListener("visibilitychange", refresh);
      request?.abort();
    };
  }, [period, attempt]);

  const current = snapshot?.period === period ? snapshot : null;
  const data = current?.data;
  const models = Array.isArray(data?.models) ? data.models : [];

  return (
    <section aria-label="Usage at current rates" aria-busy={!current || Boolean(current.pending)} className="min-w-0 rounded-xl border border-border-subtle bg-surface p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">Usage at current rates</h2>
          <p className="mt-1 text-xs leading-5 text-text-muted">Current rates apply to requests retained in history for this period. Recorded totals can include older requests kept only in daily summaries.</p>
        </div>
        <button type="button" disabled={current?.pending} onClick={() => setAttempt((value) => value + 1)} className="min-h-9 rounded-lg border border-border-subtle px-3 text-xs font-semibold hover:border-primary/40 hover:text-primary disabled:opacity-60">
          Refresh current rates
        </button>
      </div>
      {(!current || current.pending) && <p role="status" className="mt-3 text-xs text-text-muted">Estimating usage at current rates…</p>}
      {current?.failed && <p role="status" className="mt-3 text-xs text-warning">{data ? "Current rates could not be refreshed. Showing the last estimate for this period." : "Current price estimate could not be loaded."}</p>}
      {data && (data.totalRequests === 0 ? (
        <p className="mt-3 text-xs text-text-muted">No stored usage to estimate for this period.</p>
      ) : (
        <>
          <dl className="mt-4 grid gap-3 sm:grid-cols-2">
            <div>
              <dt className="text-xs text-text-muted">Recorded estimate</dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums"><UsageCost value={recordedUsage?.totalCost} coverage={recordedUsage?.costCoverage?.totalCost} /></dd>
              {Number.isSafeInteger(recordedUsage?.totalRequests) && recordedUsage.totalRequests !== data.totalRequests && (
                <dd className="mt-1 text-xs text-text-muted">{translate("{count} recorded requests", { count: fmt(recordedUsage.totalRequests) })}</dd>
              )}
            </div>
            <div>
              <dt className="text-xs text-text-muted">Estimate at current rates</dt>
              <dd className="mt-1 text-xl font-semibold text-primary tabular-nums"><UsageCost value={data.totalCost} coverage={data.costCoverage?.totalCost} /></dd>
            </div>
          </dl>
          <p className="mt-2 text-xs leading-5 text-text-muted">
            {translate("Rates as of {time}", { time: new Intl.DateTimeFormat(undefined, { dateStyle: "short", timeStyle: "short" }).format(new Date(data.pricedAt)) })}
            {" · "}{translate("{count} stored requests", { count: fmt(data.totalRequests) })}
          </p>
          {data.apiEquivalent && (
            <div className="mt-3 rounded-lg bg-surface-2 p-3 text-xs">
              <dl className="grid gap-3 sm:grid-cols-2">
                <div><dt>Codex and Claude Code · API equivalent</dt>
                  <dd className="mt-1 text-base font-semibold"><Comparison item={data.apiEquivalent} /></dd></div>
                {data.purchasedCredits && <div><dt>Codex · estimated purchased credits</dt>
                  <dd className="mt-1 text-base font-semibold"><Comparison item={data.purchasedCredits} credits /></dd></div>}
              </dl>
              <p className="mt-2 text-text-muted">These subtotals cover priced requests only. Credits are separate from USD.</p>
            </div>
          )}
          {models.length > 0 && (
            <details className="mt-3 text-xs text-text-muted" open={showModels} onToggle={(event) => setShowModels(event.currentTarget.open)}>
              <summary className="cursor-pointer font-semibold text-text-main">Compare estimates by model</summary>
              {showModels && <ModelCosts models={models} recordedModels={recordedUsage?.byModel} />}
            </details>
          )}
        </>
      ))}
      {typeof data?.subscriptionApiEstimates === "boolean" && (
        <UsageRepricing key={period} period={period} enabled={data.subscriptionApiEstimates}
          onChange={enabled => {
            if (typeof enabled === "boolean") {
              setSnapshot(previous => previous?.period === period && previous.data
                ? { ...previous, data: { ...previous.data, subscriptionApiEstimates: enabled } } : previous);
            } else onRepriced?.();
            setAttempt(value => value + 1);
          }} />
      )}
    </section>
  );
}

ModelCosts.propTypes = { models: PropTypes.arrayOf(PropTypes.object).isRequired, recordedModels: PropTypes.object };
UsageCurrentPricing.propTypes = { period: PropTypes.string.isRequired, recordedUsage: PropTypes.object, onRepriced: PropTypes.func };
