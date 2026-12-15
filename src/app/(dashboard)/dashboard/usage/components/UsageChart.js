"use client";

import { memo, useId, useState } from "react";
import { useReducedMotion } from "motion/react";
import PropTypes from "prop-types";
import { AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from "recharts";
import Card from "@/shared/components/Card";
import { fmtCompact } from "@/shared/utils/format.js";

const fmtTokens = (n) => fmtCompact(n, 1_000);
const fmtCost = (n) => Number.isFinite(n) && n >= 0 ? `$${n.toFixed(4)}` : "Not specified";

function UsageChart({ period, periodLabel, snapshot, snapshotPeriodLabel, error, fetching, onRetry }) {
  const [viewMode, setViewMode] = useState("tokens");
  const reduceMotion = useReducedMotion();
  const gradientId = useId().replace(/:/g, "");
  const data = snapshot?.data || [];
  const hasData = data.some((d) => d.tokens > 0 || d.cost > 0 || d.cost === null);
  const color = viewMode === "tokens" ? "var(--color-primary)" : "var(--color-success)";

  return (
    <Card padding="none" className="usage-chart min-w-0 overflow-hidden p-4 sm:p-5" aria-busy={fetching}>
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold">Usage over time</h2>
          <p className="mt-1 text-xs leading-5 text-text-muted">{viewMode === "tokens" ? "Input and output tokens across your gateway." : "Local estimates. Gaps indicate unspecified pricing."}</p>
        </div>
        <div className="inline-flex max-w-full gap-1 rounded-lg border border-border-subtle bg-surface-2 p-1" aria-label="Chart metric">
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
      <div className={`h-[250px] min-w-0 transition-opacity duration-200 sm:h-[280px] ${fetching && hasData ? "opacity-40" : "opacity-100"}`}>
        {!snapshot || !hasData ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 rounded-lg bg-surface-2/30 px-4 text-center">
            <span aria-hidden="true" className="material-symbols-outlined rounded-xl bg-surface-2 p-3 text-2xl text-text-subtle">{error ? "cloud_off" : "show_chart"}</span>
            <p role="status" className="text-sm font-medium text-text-muted">{!snapshot && fetching && !error ? "Loading your activity…" : error ? "Chart data is unavailable." : `No data for ${snapshotPeriodLabel}`}</p>
            {snapshot && !hasData && !error && <p className="max-w-xs text-xs leading-5 text-text-subtle">Requests through your gateway will appear in this chart.</p>}
          </div>
        ) : (
          <ResponsiveContainer width="100%" height="100%" minWidth={0} debounce={80}>
            <AreaChart data={data} margin={{ top: 10, right: 8, left: -10, bottom: 0 }} accessibilityLayer>
              <defs>
                <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={color} stopOpacity={0.24} />
                  <stop offset="100%" stopColor={color} stopOpacity={0.015} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="var(--color-border-subtle)" strokeDasharray="4 6" vertical={false} />
              <XAxis dataKey="label" tick={{ fontSize: 11, fill: "var(--color-text-subtle)" }} tickMargin={12} tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={36} />
              <YAxis tick={{ fontSize: 10, fill: "var(--color-text-subtle)" }} tickMargin={8} tickLine={false} axisLine={false} tickFormatter={viewMode === "tokens" ? fmtTokens : fmtCost} width={62} />
              <Tooltip filterNull={false} cursor={{ stroke: "var(--color-text-subtle)", strokeDasharray: "4 4" }} contentStyle={{ backgroundColor: "var(--color-surface)", border: "1px solid var(--color-border-subtle)", borderRadius: "10px", boxShadow: "var(--shadow-elevated)", padding: "12px 16px", fontSize: "12px" }} labelStyle={{ color: "var(--color-text-muted)", marginBottom: 6 }} formatter={(value) => viewMode === "tokens" ? [fmtTokens(value), "Tokens"] : [fmtCost(value), "Estimated cost"]} />
              {/* Discrete buckets: a monotone spline interpolates invented values between the partial current bucket and its neighbours (decolua/9router#6093). */}
              <Area type="stepAfter" dataKey={viewMode} connectNulls={false} stroke={color} strokeWidth={2.5} fill={`url(#${gradientId})`} dot={false} activeDot={{ r: 5, stroke: "var(--color-surface)", strokeWidth: 3 }} isAnimationActive={!reduceMotion} animationDuration={450} animationEasing="ease-out" />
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

// Activity-only stream messages should not replay chart animations.
export default memo(UsageChart);
