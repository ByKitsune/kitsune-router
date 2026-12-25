"use client";

import { useEffect, useState } from "react";
import { fmtCompact } from "@/shared/utils/format.js";
import UsageCost from "@/shared/components/UsageCost";

const periods = [["today", "Today"], ["30d", "30 days"], ["all", "All time"]];

// One request for the whole list, independent of the credential fetch. Never
// fetch all-time aggregates on page load or when the operator only needs a key.
export function useKeyUsage(keys) {
  const [request, setRequest] = useState(null);
  const [snapshot, setSnapshot] = useState(null);
  useEffect(() => {
    if (!request || !keys.length) return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 15000);
    let active = true;
    async function load() {
      try {
        const response = await fetch("/api/usage/keys?view=summary", { cache: "no-store", signal: controller.signal });
        if (!response.ok) throw new Error("Usage unavailable");
        const data = await response.json();
        controller.signal.throwIfAborted();
        if (data?.view !== "summary" || !Array.isArray(data.keys)) throw new Error("Invalid usage report");
        const byId = new Map(data.keys.map(row => [row.keyId, row]));
        if (active) setSnapshot({ request, byId });
      } catch {
        if (active) setSnapshot({ request, failed: true });
      } finally {
        clearTimeout(timeout);
      }
    }
    void load();
    return () => { active = false; clearTimeout(timeout); controller.abort(); };
  }, [request, keys.length]);

  const current = snapshot?.request === request ? snapshot : null;
  return {
    visible: !!request, loading: !!request && !current, failed: current?.failed, byId: current?.byId,
    refresh: () => setRequest({}), hide: () => { setRequest(null); setSnapshot(null); },
  };
}

export default function KeyUsageSummary({ row }) {
  if (!periods.every(([period]) => Number.isSafeInteger(row?.[period]?.requests))) {
    return <p className="mt-2 text-xs text-text-muted">Usage unavailable for this key.</p>;
  }
  if (!row.all.requests) return <p className="mt-2 text-xs text-text-muted">No usage yet.</p>;
  return (
    <div className="mt-3 max-w-lg text-xs text-text-muted">
      <p className="mb-1">Last Used: <time dateTime={row.lastUsed}>{new Date(row.lastUsed).toLocaleString()}</time></p>
      <table className="w-full table-fixed text-right tabular-nums wrap-anywhere">
        <caption className="sr-only">Usage by period</caption>
        <thead>
          <tr className="border-b border-border-subtle">
            <th className="py-1 text-left font-medium" scope="col">Period</th>
            <th className="font-medium" scope="col">Requests</th>
            <th className="font-medium" scope="col">Tokens</th>
            <th className="font-medium" scope="col">Estimated cost</th>
          </tr>
        </thead>
        <tbody className="text-text-main">
          {periods.map(([period, label]) => {
            const { requests, promptTokens, completionTokens, totalTokens, cost } = row[period];
            const tokens = totalTokens === undefined && Number.isSafeInteger(promptTokens) && Number.isSafeInteger(completionTokens)
              ? promptTokens + completionTokens : totalTokens;
            return (
              <tr key={period}>
                <th className="py-1 text-left font-normal" scope="row">{label}</th>
                <td title={String(requests)}>{fmtCompact(requests)}</td>
                {Number.isSafeInteger(tokens) && tokens >= 0
                  ? <td title={String(tokens)}>{fmtCompact(tokens)}</td>
                  : <td>Not specified</td>}
                <td><UsageCost value={cost} coverage={row[period].costCoverage?.totalCost} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
