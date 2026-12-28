"use client";

import { useState, useEffect } from "react";
import { readUsageJson } from "@/app/(dashboard)/dashboard/usage/components/useUsageReport";
import Button from "./Button";
import Card from "./Card";
import Toggle from "./Toggle";

function logRow(line) {
  // The history endpoint returns seven delimited fields, not free-form
  // console text. An ambiguous row cannot be attributed to an account.
  if (typeof line !== "string") return null;
  const fields = line.split(" | ");
  return fields.length === 7 ? fields : null;
}

export default function RequestLogger() {
  const [logs, setLogs] = useState(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [mode, setMode] = useState({ auto: true });

  useEffect(() => {
    if (!mode.auto && !mode.manual) return;
    let timer;
    let controller;
    async function load() {
      if (controller || (mode.auto && document.hidden)) return;
      clearTimeout(timer);
      controller = new AbortController();
      const { signal } = controller;
      try {
        const data = await readUsageJson("/api/usage/request-logs", signal);
        if (signal.aborted) return;
        if (!Array.isArray(data)) throw new Error("Invalid log response");
        const rows = [];
        for (const line of data) {
          const row = logRow(line);
          if (row) rows.push(row);
        }
        if (rows.length || !data.length) setLogs(rows);
        setFailed(rows.length !== data.length);
      } catch {
        if (!signal.aborted) setFailed(true);
      } finally {
        controller = null;
        if (!signal.aborted) {
          setLoading(false);
          // Schedule from completion. A slow response cannot overtake a new
          // one, and pausing cancels the pending read as well as this timer.
          if (mode.auto) timer = setTimeout(load, 3000);
        }
      }
    }
    if (mode.auto) document.addEventListener("visibilitychange", load);
    void load();
    return () => {
      clearTimeout(timer);
      controller?.abort();
      document.removeEventListener("visibilitychange", load);
    };
  }, [mode]);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Request Logs</h2>
        <div className="flex flex-wrap items-center gap-3">
          <Toggle label="Auto Refresh (3s)" size="sm" checked={mode.auto} onChange={auto => {
            setLoading(auto);
            setMode({ auto });
          }} />
          <Button type="button" variant="outline" size="sm" icon="refresh" loading={loading} onClick={() => {
            setLoading(true);
            setMode({ auto: mode.auto, manual: true });
          }}>Refresh</Button>
        </div>
      </div>
      {failed && <p role="alert" className="text-sm text-warning">Could not load request history. Refresh to try again.</p>}
      <Card padding="none" className="min-w-0 overflow-hidden">
        <div role="region" aria-label="Request Logs" aria-busy={loading} tabIndex={0} className="max-h-[600px] overflow-auto overscroll-contain text-xs">
          {!logs || !logs.length ? (
            <p role="status" className="p-8 text-center text-text-muted">
              {loading ? "Loading logs..." : failed ? "Unavailable" : logs ? "No logs recorded yet." : "Paused"}
            </p>
          ) : (
            <table className="usage-data-table w-full border-collapse whitespace-nowrap text-left">
              <thead className="sticky top-0 z-10 border-b border-border bg-surface-2 text-text-muted">
                <tr>
                  <th scope="col" className="py-3">DateTime</th>
                  <th scope="col">Model</th>
                  <th scope="col">Provider</th>
                  <th scope="col">Account</th>
                  <th scope="col" className="text-right">In</th>
                  <th scope="col" className="text-right">Out</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-subtle font-mono" data-i18n-skip>
                {logs.map(([timestamp, model, provider, account, input, output, status], index) => {
                  const color = /^(ok|success)\b/i.test(status) ? "text-success"
                    : /^(failed|error)\b/i.test(status) ? "text-danger" : "text-text-muted";
                  return (
                    <tr key={index} className="hover:bg-surface-2/50">
                      <td className="py-2 text-text-muted">{timestamp}</td>
                      <td>{model}</td>
                      <td>{provider}</td>
                      <td className="max-w-[180px] truncate" title={account}>{account}</td>
                      <td className="text-right text-primary">{input}</td>
                      <td className="text-right text-success">{output}</td>
                      <td className={`font-bold ${color}`}>{status}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </Card>
      <p className="text-xs text-text-muted">Logs are loaded from the request history database.</p>
    </div>
  );
}
