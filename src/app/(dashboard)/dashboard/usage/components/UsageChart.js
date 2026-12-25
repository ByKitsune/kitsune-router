"use client";

import { memo, useId, useState } from "react";
import PropTypes from "prop-types";
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import Card from "@/shared/components/Card";
import { fmt, fmtCompact } from "@/shared/utils/format.js";

const known = value => Number.isFinite(value) && value >= 0;
const tokenValue = row => Number.isSafeInteger(row?.tokens) && row.tokens >= 0 ? row.tokens : null;
const costValue = row => known(row?.cost) ? row.cost : null;
const hasUsage = row => row.requests > 0 || row.tokens !== 0 || row.cost !== 0;
const fmtTokens = n => known(n) ? fmtCompact(n, 1_000) : "Not specified";
const dollars = new Intl.NumberFormat("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 12 });
const fmtCost = n => !known(n) ? "Not specified"
  : n > 0 && n < 1e-12 ? `$${n.toExponential(3)}` : `$${dollars.format(n)}`;
const costTick = n => !known(n) ? "Not specified"
  : n >= 1_000 ? `$${fmtCompact(n, 1_000)}`
    : n > 0 && n < 0.0001 ? `$${n.toExponential(1)}` : `$${n.toFixed(4)}`;

const partialLabel = { today: "Partial hour", "7d": "Partial day", "30d": "Partial day", "60d": "Partial day" };

function UsageChart({ period, periodLabel, snapshot, snapshotPeriodLabel, error, fetching, onRetry }) {
  const [viewMode, setViewMode] = useState("tokens");
  const gradientId = useId().replace(/:/g, "");
  const data = snapshot?.data || [];
  // A recorded zero is data. Older charts didn't supply request counts, so
  // only a non-empty signal in either series distinguishes them from idle time.
  const tokens = viewMode === "tokens";
  const readValue = tokens ? tokenValue : costValue;
  const hasActivity = data.some(hasUsage);
  // Idle hours aren't evidence that any of the requests were priced.
  const hasData = hasActivity && data.some(row => hasUsage(row) && readValue(row) !== null);
  const formatValue = value => tokens ? (known(value) ? fmt(value) : "Not specified") : fmtCost(value);
  const color = tokens ? "var(--color-primary)" : "var(--color-success)";
  const last = data.at(-1);
  const partial = partialLabel[snapshot?.period];

  // One elapsed hour and isolated samples either side of a gap have no
  // horizontal step. Show their actual points, never a synthetic next hour.
  const bucketDot = ({ cx, cy, index }) => {
    if (readValue(data[index]) === null || !Number.isFinite(cx) || !Number.isFinite(cy)) return null;
    if (readValue(data[index - 1]) !== null && readValue(data[index + 1]) !== null) return null;
    return <circle key={index} className="usage-chart-bucket" cx={cx} cy={cy} r={4} fill={color} stroke="var(--color-surface)" strokeWidth={1.5} />;
  };

  return (
    <Card padding="none" className="usage-chart min-w-0 overflow-hidden p-4 sm:p-5" aria-busy={fetching}>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">Usage over time</h2>
          <p className="mt-1 text-xs leading-5 text-text-muted">{tokens ? "Recorded token totals. Gaps indicate missing counts." : "Local estimates. Gaps indicate unspecified pricing."}</p>
        </div>
        <div className="inline-flex max-w-full gap-1 rounded-lg border border-border-subtle bg-surface-2 p-1" role="group" aria-label="Chart metric">
          {[{ value: "tokens", label: "Tokens" }, { value: "cost", label: "Cost" }].map((option) => (
            <button key={option.value} type="button" aria-pressed={viewMode === option.value} onClick={() => setViewMode(option.value)} className={`min-h-8 rounded-md px-3 text-xs font-semibold transition-colors ${viewMode === option.value ? "bg-surface text-text-main shadow-sm" : "text-text-muted hover:text-text-main"}`}>{option.label}</button>
          ))}
        </div>
      </div>
      {error ? (
        <div role="alert" className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-text-main">
          <span>Could not load the {periodLabel} chart. {error.message}{snapshot && ` Showing last successful ${snapshotPeriodLabel} data.`}</span>
          <button type="button" onClick={onRetry} className="font-semibold text-primary underline">Retry chart</button>
        </div>
      ) : snapshot && snapshot.period !== period ? (
        <p role="status" className="mb-4 text-sm text-text-muted">Showing {snapshotPeriodLabel} chart data while {periodLabel} loads.</p>
      ) : null}
      {hasData && partial && (
        <div className="mb-2 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-xs text-text-muted">
          <span>{partial}</span>{" "}
          <span className="tabular-nums" data-i18n-skip="true">{last.label}</span>{" "}
          <strong className="break-all tabular-nums text-text-main">{formatValue(readValue(last))}</strong>
        </div>
      )}
      <div className="h-[250px] min-w-0 sm:h-[280px]">
        {!snapshot || !hasData ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 rounded-lg bg-surface-2/30 px-4 text-center">
            <span aria-hidden="true" className="material-symbols-outlined rounded-xl bg-surface-2 p-3 text-2xl text-text-subtle">{error ? "cloud_off" : "show_chart"}</span>
            <p role="status" className="text-sm font-medium text-text-muted">
              {!snapshot && fetching && !error ? "Loading your activity…"
                : !snapshot ? "Chart data is unavailable."
                  : !hasActivity ? `No data for ${snapshotPeriodLabel}`
                    : tokens ? "No complete token counts were recorded." : "No complete cost estimates were recorded."}
            </p>
            {snapshot && !hasActivity && !error && <p className="max-w-xs text-xs leading-5 text-text-subtle">Requests through your gateway will appear in this chart.</p>}
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%" minWidth={0} debounce={80}>
            <AreaChart data={data} margin={{ top: 10, right: 8, left: 0, bottom: 0 }} accessibilityLayer>
              <defs>
                <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={color} stopOpacity={0.24} />
                  <stop offset="100%" stopColor={color} stopOpacity={0.015} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="var(--color-border-subtle)" strokeDasharray="4 6" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 11, fill: "var(--color-text-subtle)" }} tickMargin={12} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={36} />
              <YAxis tick={{ fontSize: 10, fill: "var(--color-text-subtle)" }} tickMargin={8} tickLine={false} axisLine={false} allowDecimals={!tokens} tickFormatter={tokens ? fmtTokens : costTick} width={62} />
              <Tooltip
                filterNull={false}
                cursor={{ stroke: "var(--color-text-subtle)", strokeDasharray: "4 4" }}
                contentStyle={{ backgroundColor: "var(--color-surface)", border: "1px solid var(--color-border-subtle)", borderRadius: "10px", boxShadow: "var(--shadow-elevated)", padding: "12px 16px", fontSize: "12px", whiteSpace: "normal" }}
                labelStyle={{ color: "var(--color-text-muted)", marginBottom: 6 }}
                itemStyle={{ color: "var(--color-text-main)" }}
                formatter={value => [formatValue(value), tokens ? "Tokens" : "Estimated cost"]}
              />
              {/* Don't animate old bucket values into another period's data. */}
              <Area type="stepAfter" dataKey={readValue} name={viewMode} connectNulls={false} stroke={color} strokeWidth={2.5} fill={`url(#${gradientId})`} dot={bucketDot} activeDot={{ r: 5, stroke: "var(--color-surface)", strokeWidth: 3 }} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        )}
      </div>
    </Card>
  );
}

UsageChart.propTypes = {
  period: PropTypes.string.isRequired,
  periodLabel: PropTypes.string.isRequired,
  snapshot: PropTypes.shape({ period: PropTypes.string.isRequired, data: PropTypes.array.isRequired }),
  snapshotPeriodLabel: PropTypes.string.isRequired,
  error: PropTypes.shape({ message: PropTypes.string.isRequired }),
  fetching: PropTypes.bool.isRequired,
  onRetry: PropTypes.func.isRequired,
};

// Activity-only stream messages don't change the selected period.
export default memo(UsageChart);
