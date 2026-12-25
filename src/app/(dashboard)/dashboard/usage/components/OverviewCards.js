"use client";

import { memo } from "react";
import PropTypes from "prop-types";
import Card from "@/shared/components/Card";
import Tooltip from "@/shared/components/Tooltip";
import UsageCost from "@/shared/components/UsageCost";
import { fmt, fmtCompact } from "@/shared/utils/format";

const reported = value => Number.isSafeInteger(value) && value >= 0;

// Render each snapshot atomically. Interpolating counts can leave the cards
// showing different periods or a number that no provider ever reported.
function OverviewCards({ stats }) {
  const missingSplit = !reported(stats.totalPromptTokens) || !reported(stats.totalCompletionTokens);
  const metrics = [
    { label: "Total requests", value: stats.totalRequests, icon: "swap_vert", note: "Gateway requests", color: "text-primary" },
    { label: "Input tokens", value: stats.totalPromptTokens, icon: "north_east", note: "Includes cached input", color: "text-primary" },
    { label: "Cached tokens", value: stats.totalCachedTokens, icon: "database", note: "Reused context", color: "text-info" },
    { label: "Output tokens", value: stats.totalCompletionTokens, icon: "south_west", note: "Generated responses", color: "text-success" },
  ];
  return (
    <Card className="usage-metrics overflow-hidden" padding="none">
      <div className="usage-metric-grid grid min-w-0 grid-cols-2 xl:grid-cols-5">
      {metrics.map((metric) => (
        <div key={metric.label} className="usage-metric flex min-w-0 flex-col gap-3 p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-text-muted">{metric.label}</span>
            <span aria-hidden="true" className={`material-symbols-outlined text-[18px] ${metric.color}`}>{metric.icon}</span>
          </div>
          <Tooltip text={reported(metric.value) ? `${fmt(metric.value)} ${metric.label.toLowerCase()}` : null}>
            <span className="block truncate text-[clamp(1.55rem,2.1vw,2rem)] font-semibold leading-tight tracking-[-0.055em] text-text-main tabular-nums">
              {reported(metric.value) ? fmtCompact(metric.value) : "—"}
            </span>
          </Tooltip>
          <span className="mt-auto text-xs text-text-subtle">{reported(metric.value) ? metric.note : "Not specified"}</span>
        </div>
      ))}
      <div className="usage-metric usage-cost-card col-span-2 flex min-w-0 flex-col gap-3 p-4 sm:p-5 xl:col-span-1">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-text-muted">Estimated cost</span>
          <span aria-hidden="true" className="material-symbols-outlined text-[18px] text-primary">payments</span>
        </div>
        <div className="break-words text-2xl font-semibold leading-tight tracking-[-0.04em] text-primary tabular-nums">
          <UsageCost value={stats.totalCost} coverage={stats.costCoverage?.totalCost} />
        </div>
        <span className="mt-auto text-xs leading-5 text-text-subtle">Estimated, not actual billing</span>
      </div>
      </div>
      {missingSplit && reported(stats.totalTokens) && (
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 border-t border-border-subtle px-4 py-3 text-xs sm:px-5">
          <span className="font-medium">Total tokens</span>
          <strong className="tabular-nums">{fmt(stats.totalTokens)}</strong>
          <span className="text-text-muted">The input and output breakdown is incomplete.</span>
        </div>
      )}
    </Card>
  );
}

OverviewCards.propTypes = {
  stats: PropTypes.object.isRequired,
};

export default memo(OverviewCards);
