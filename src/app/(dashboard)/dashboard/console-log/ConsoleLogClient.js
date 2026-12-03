"use client";

import "../profile/operations.css";

import { useState, useEffect, useRef } from "react";
import { Card, Button } from "@/shared/components";
import { CONSOLE_LOG_CONFIG } from "@/shared/constants/config";

const LOG_LEVEL_COLORS = {
  LOG: "text-green-400",
  INFO: "text-blue-400",
  WARN: "text-yellow-400",
  ERROR: "text-red-400",
  DEBUG: "text-purple-400",
};

function colorLine(line) {
  const level = /^\[(LOG|INFO|WARN|ERROR|DEBUG)\]/.exec(line)?.[1];
  const color = LOG_LEVEL_COLORS[level] || LOG_LEVEL_COLORS.LOG;
  return <span className={color}>{line}</span>;
}

export default function ConsoleLogClient() {
  const [logs, setLogs] = useState([]);
  const [connected, setConnected] = useState(false);
  const logRef = useRef(null);
  const followTail = useRef(true);

  const handleClear = async () => {
    try {
      await fetch("/api/translator/console-logs", { method: "DELETE" });
      // UI cleared via SSE "clear" event
    } catch (err) {
      console.error("Failed to clear console logs:", err);
    }
  };

  useEffect(() => {
    const es = new EventSource("/api/translator/console-logs/stream");

    es.onopen = () => setConnected(true);

    es.onmessage = (e) => {
      const msg = JSON.parse(e.data);
      if (msg.type === "init") {
        setLogs(msg.logs.slice(-CONSOLE_LOG_CONFIG.maxLines));
      } else if (msg.type === "line") {
        setLogs((prev) => {
          const next = [...prev, msg.line];
          return next.length > CONSOLE_LOG_CONFIG.maxLines ? next.slice(-CONSOLE_LOG_CONFIG.maxLines) : next;
        });
      } else if (msg.type === "lines") {
        setLogs((prev) => {
          const next = [...prev, ...msg.lines];
          return next.length > CONSOLE_LOG_CONFIG.maxLines ? next.slice(-CONSOLE_LOG_CONFIG.maxLines) : next;
        });
      } else if (msg.type === "clear") {
        setLogs([]);
      }
    };

    es.onerror = () => setConnected(false);

    return () => es.close();
  }, []);

  // Auto-scroll to bottom on new logs
  useEffect(() => {
    if (!followTail.current || !logRef.current) return;
    logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [logs]);

  return (
    <div className="operations-page">
      <div className="operations-heading">
        <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-primary">Developer workspace</p>
        <h2 className="text-2xl font-semibold tracking-[-0.045em] text-text-main sm:text-3xl">A clear view of the runtime</h2>
        <p className="max-w-2xl text-sm leading-6 text-text-muted">Inspect local server activity as it happens. Clear the buffer when you need a fresh view.</p>
      </div>
      <Card padding="none" className="min-w-0 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-subtle px-5 py-4">
          <div className="flex items-center gap-2 text-xs font-medium text-text-muted"><span aria-hidden="true" className={`size-2 rounded-full ${connected ? "bg-success" : "bg-warning"}`} />Console output
            <span className="text-text-muted">{connected ? "Connected" : "Live updates disconnected. Reconnecting automatically."}</span></div>
          <Button size="sm" variant="outline" icon="delete" onClick={handleClear}>
            Clear
          </Button>
        </div>
        <div
          ref={logRef}
          onScroll={event => {
            const { scrollTop, scrollHeight, clientHeight } = event.currentTarget;
            followTail.current = scrollHeight - scrollTop - clientHeight <= 4;
          }}
          className="operations-console max-w-full overflow-auto bg-[#15191e] p-4 font-mono text-xs leading-6 text-slate-200 sm:p-6"
        >
          {logs.length === 0 ? (
            <span className="text-text-muted">No console logs yet.</span>
          ) : (
            <div className="space-y-0.5" data-i18n-skip>
              {logs.map((line, i) => (
                <div key={i}>{colorLine(line)}</div>
              ))}
            </div>
          )}
        </div>
      </Card>
    </div>
  );
}
