"use client";

import { useMemo, useState, useSyncExternalStore } from "react";
import { formatResetTime, getQuotaVisibilityKey, getRemainingPercentage } from "./utils";
import { getCurrentLocale, onLocaleChange, translate } from "@/i18n/runtime";

const serverLocale = () => "en";
const PAGE_SIZE = 10;
const percentageProviders = new Set(["claude", "codex", "antigravity", "gemini-cli", "glm", "glm-cn", "ollama"]);

function formatters(locale) {
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 6 });
  const percent = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const currencies = new Map();
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" });
  return {
    date,
    amount(value, unit) {
      if (!Number.isFinite(value)) return "—";
      if (!/^[A-Z]{3}$/.test(unit)) return number.format(value);
      if (!currencies.has(unit)) currencies.set(unit, new Intl.NumberFormat(locale, {
        style: "currency", currency: unit, maximumFractionDigits: 8,
      }));
      const currency = currencies.get(unit);
      if (value > 0 && value < 1e-8) return `<${currency.format(1e-8)}`;
      return currency.format(value);
    },
    percentage(value) {
      if (value > 0 && value < 0.01) return `<${percent.format(0.01)}%`;
      if (value < 100 && value > 99.99) return `>${percent.format(99.99)}%`;
      return `${percent.format(value)}%`;
    },
  };
}

function quotaValues(row, remaining, provider, format) {
  if (row.isCreditBalance) return [row.unavailable ? translate("Unavailable") : translate("Remaining balance"), format.amount(row.balance, row.unit)];
  if (row.isSpend) return [translate("Reported spend"), format.amount(row.used, row.unit)];
  const used = format.amount(row.used, row.unit);
  if (row.unlimited) return [row.used == null ? "" : translate("{used} used", { used }), translate("Unlimited")];
  if (remaining === null) {
    const measured = `${used} / ${format.amount(row.total, row.unit)}`;
    return [measured, row.total === 0 && provider === "openrouter" ? translate("Zero limit") : translate("Not reported")];
  }
  const amount = !row.unit && (percentageProviders.has(provider) || row.modelKey || row.total == null || row.used == null)
    ? translate("{used} used", { used: format.percentage(100 - remaining) })
    : `${used} / ${format.amount(row.total, row.unit)}`;
  return [amount, format.percentage(remaining)];
}

function color(remaining) {
  if (remaining === null) return { text: "text-text-main" };
  if (remaining > 70) return { text: "text-emerald-700 dark:text-emerald-300", fill: "bg-emerald-500" };
  if (remaining >= 30) return { text: "text-amber-800 dark:text-amber-300", fill: "bg-amber-500" };
  return { text: "text-red-700 dark:text-red-300", fill: "bg-red-500" };
}

function Activity({ activity, format }) {
  const { requests, usageUsd, models } = activity;
  const hasModels = Array.isArray(models) && models.length > 0;
  const summary = (
    <span className="inline-flex max-w-full flex-wrap items-baseline gap-x-2 gap-y-1">
      <span>Usage (7d)</span>
      {Number.isSafeInteger(requests) && <span>{translate("{count} requests", { count: format.amount(requests) })}</span>}
      {Number.isFinite(usageUsd) && <strong className="text-text-main">{format.amount(usageUsd, "USD")}</strong>}
    </span>
  );
  return (
    <div className="mt-2 border-t border-border-subtle pt-2 text-xs text-text-muted">
      {hasModels ? (
        <details>
          <summary className="cursor-pointer rounded py-1.5 focus-visible:outline-2 focus-visible:outline-primary">{summary}</summary>
          <table className="w-full table-fixed text-right tabular-nums">
            <thead><tr>
              <th scope="col" className="w-2/5 py-1 text-left font-medium">Model</th>
              <th scope="col" className="py-1 font-medium [overflow-wrap:anywhere]">Requests</th>
              <th scope="col" className="py-1 font-medium [overflow-wrap:anywhere]">Usage (USD)</th>
            </tr></thead>
            <tbody>
              {models.map(row => (
                <tr key={row.model} className="border-t border-border-subtle [overflow-wrap:anywhere]">
                  <th data-i18n-skip="" scope="row" className="py-1.5 pr-1 text-left font-medium text-text-main">{row.model}</th>
                  <td>{format.amount(row.requests)}</td>
                  <td>{format.amount(row.usageUsd, "USD")}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="mt-2">Top models only. Totals include all models and may lag recent requests.</p>
        </details>
      ) : summary}
    </div>
  );
}

export default function QuotaTable({ quotas = [], provider, now, onHideQuota, saving, activity }) {
  const [requestedPage, setPage] = useState(1);
  const locale = useSyncExternalStore(onLocaleChange, getCurrentLocale, serverLocale);
  const format = useMemo(() => formatters(locale), [locale]);
  const totalPages = Math.max(1, Math.ceil(quotas.length / PAGE_SIZE));
  const page = Math.min(requestedPage, totalPages);
  const start = (page - 1) * PAGE_SIZE;
  if (!quotas.length && !activity) return null;

  return (
    <div className="@container min-w-0 tabular-nums">
      {quotas.length > 0 && (
        <div className="flex items-center justify-between gap-2 px-1 text-[11px] font-medium text-text-muted">
          <span>Quota</span>
          <span className={onHideQuota ? "mr-12 sm:mr-9" : ""}>{quotas.some(row => row.isSpend) ? "Value" : "Remaining"}</span>
        </div>
      )}
      <div className="divide-y divide-border-subtle">
        {quotas.slice(start, start + PAGE_SIZE).map(row => {
          const name = row.quotaType === "weekly" ? translate("Weekly") : row.name;
          const countdown = formatResetTime(row.resetAt, now);
          const expired = row.resetAt != null && countdown === "-";
          const remaining = expired ? null : getRemainingPercentage(row);
          const [amount, value] = expired ? ["", translate("Not reported")] : quotaValues(row, remaining, provider, format);
          const colors = color(remaining);
          const reset = Date.parse(row.resetAt);
          const deadline = Number.isFinite(reset) ? format.date.format(reset) : null;
          const resetLabel = countdown === "-"
            ? row.recurring === false ? translate("Expired") : translate("Reset time passed")
            : row.recurring === false ? translate("Expires in {time}", { time: countdown }) : translate("Resets in {time}", { time: countdown });

          return (
            <div key={getQuotaVisibilityKey(row)} className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-2 gap-y-1.5 px-1 py-2 text-xs @min-[26rem]:grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)_auto_auto]">
              <span className="col-start-1 row-start-1 min-w-0 font-medium text-text-main [overflow-wrap:anywhere] @min-[26rem]:row-span-2">
                {name}
                {row.isActive === false && <span className="block text-[11px] font-normal text-text-muted">Inactive</span>}
              </span>
              <span className={`col-start-2 row-start-1 max-w-36 text-right font-semibold [overflow-wrap:anywhere] @min-[26rem]:col-start-3 ${colors.text}`}>{value}</span>
              {onHideQuota && (
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => onHideQuota(row)}
                  className="col-start-3 row-start-1 inline-flex size-10 items-center justify-center rounded-md text-text-muted hover:bg-surface-2 hover:text-text-main focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50 sm:size-8 @min-[26rem]:col-start-4 @min-[26rem]:row-span-2"
                  title="Hide this quota row"
                  aria-label={translate("Hide quota {name}", { name })}
                >
                  <span aria-hidden="true" className="material-symbols-outlined text-[17px]">visibility_off</span>
                </button>
              )}
              {remaining !== null && (
                <div
                  role="meter" aria-label={translate("{name} remaining", { name })}
                  aria-valuenow={remaining} aria-valuemin={0} aria-valuemax={100} aria-valuetext={value}
                  className="col-span-full row-start-2 h-1.5 overflow-hidden rounded-full bg-surface-3 @min-[26rem]:col-span-1 @min-[26rem]:col-start-2 @min-[26rem]:row-start-1"
                >
                  <div className={`h-full rounded-full motion-safe:transition-[width] ${colors.fill}`} style={{ width: `${remaining}%` }} />
                </div>
              )}
              {amount && (
                <span className={`min-w-0 text-[11px] text-text-muted [overflow-wrap:anywhere] @min-[26rem]:col-start-2 ${remaining === null ? "col-start-1 row-start-2 @min-[26rem]:row-start-1" : "col-start-1 row-start-3 @min-[26rem]:row-start-2"}`}>{amount}</span>
              )}
              {deadline && (
                <time dateTime={row.resetAt} title={deadline} className="col-span-2 col-start-2 row-start-3 text-right text-[11px] text-text-muted @min-[26rem]:col-span-1 @min-[26rem]:col-start-3 @min-[26rem]:row-start-2">
                  {resetLabel}<span className="sr-only"> {deadline}</span>
                </time>
              )}
            </div>
          );
        })}
      </div>
      {totalPages > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border-subtle pt-2 text-xs text-text-muted">
          <span>Showing {start + 1}-{Math.min(start + PAGE_SIZE, quotas.length)} of {quotas.length}</span>
          <div className="flex gap-1.5">
            <button type="button" onClick={() => setPage(page - 1)} disabled={page === 1} className="min-h-9 rounded-lg border border-border-subtle px-2 hover:bg-surface-2 disabled:opacity-50">Prev</button>
            <button type="button" onClick={() => setPage(page + 1)} disabled={page === totalPages} className="min-h-9 rounded-lg border border-border-subtle px-2 hover:bg-surface-2 disabled:opacity-50">Next</button>
          </div>
        </div>
      )}
      {activity && <Activity activity={activity} format={format} />}
    </div>
  );
}
