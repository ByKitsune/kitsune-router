"use client";

import "../profile/operations.css";

import { memo, Suspense, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import RuntimeI18nBoundary from "@/i18n/RuntimeI18nBoundary";
import { Card, CardSkeleton, Button } from "@/shared/components";
import { CONSOLE_LOG_CONFIG } from "@/shared/constants/config";

const LEVELS = {
  LOG: "text-emerald-300",
  INFO: "text-emerald-300",
  WARN: "text-amber-300",
  ERROR: "text-rose-300",
  DEBUG: "text-violet-300",
};
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const fieldStyle = "h-10 w-full min-w-0 rounded-lg border border-border-subtle bg-surface px-3 text-sm text-text-main focus-visible:outline-2 focus-visible:outline-primary";

function parseLine(raw, key) {
  // Only the server prefix carries correlation data. A quoted ID or level in
  // the message must never attribute the line to another request.
  const prefix = /^\[(LOG|INFO|WARN|ERROR|DEBUG)\](?: \[request_id=([A-Za-z0-9._:-]{1,128})\](?: \[attempt=([1-9]\d{0,15})\])?)?(?:\s+|$)/.exec(raw);
  const body = raw.slice(prefix?.[0].length ?? 0);
  const clock = /^\[(\d{2}:\d{2}:\d{2}(?:\.\d+)?)\]\s*/.exec(body);
  const text = body.slice(clock?.[0].length ?? 0);
  const context = /^(?:[\p{Extended_Pictographic}\uFE0F]\s*){0,6}(?:\[([A-Za-z][\w.:-]{0,47})\]\s*|(POST|GET|PUT|PATCH|DELETE|DONE)\b)/u.exec(text);
  return {
    key, raw, level: prefix?.[1] ?? "LOG", requestId: prefix?.[2], attempt: prefix?.[3],
    time: clock?.[1], category: context?.[1] || context?.[2] || "",
    message: context ? text.slice(context[0].length).trimStart() : text,
  };
}

// The stream has no per-line IDs. Only reuse keys for a contiguous suffix
// replayed at the start of a replacement snapshot, never by message alone.
function replayLength(rows, lines, start) {
  for (let n = Math.min(rows.length, lines.length - start); n > 0; n--) {
    const from = rows.length - n;
    let i = 0;
    while (i < n && rows[from + i].raw === lines[start + i]) i++;
    if (i === n) return n;
  }
  return 0;
}

// A paused view holds one immutable snapshot, not an unbounded queue. A
// reconnect supplies a replacement snapshot, never a batch to append.
export function updateConsoleFeed(state, event) {
  if (event.type === "pause") return { ...state, frozen: state.frozen ? null : state.rows };
  if (event.type === "clear") {
    const keep = rows => event.through == null ? [] : rows.filter(row => (row.received ?? row.key) > event.through);
    return { ...state, rows: keep(state.rows), frozen: state.frozen && keep(state.frozen) };
  }
  const init = event.type === "init";
  const lines = init ? event.logs : event.type === "line" ? [event.line] : event.type === "lines" ? event.lines : null;
  if (!Array.isArray(lines)) return state;
  const max = CONSOLE_LOG_CONFIG.maxLines;
  let sequence = state.sequence;
  const incoming = [];
  const start = Math.max(0, lines.length - max);
  const replay = init ? replayLength(state.rows, lines, start) : 0;
  for (let i = start; i < lines.length; i++) {
    if (typeof lines[i] !== "string") continue;
    // A stable display key isn't the DELETE boundary: even a repeated line
    // belongs to the newer snapshot if a clear response is still in flight.
    const offset = i - start;
    incoming.push(offset < replay
      ? { ...state.rows[state.rows.length - replay + offset], received: ++sequence }
      : parseLine(lines[i], ++sequence));
  }
  if (!init && !incoming.length) return state;
  const overflow = state.rows.length + incoming.length - max;
  const rows = init || incoming.length === max ? incoming
    : (overflow > 0 ? state.rows.slice(overflow) : state.rows).concat(incoming);
  return { rows, sequence, frozen: state.frozen };
}

export function filterConsoleRows(rows, { level, category, search, requestId }) {
  const term = search.toLowerCase();
  return rows.filter(row => (!level || level === row.level)
    && (!category || category === (row.category || "-"))
    && (!requestId || requestId === row.requestId)
    && (!term || row.raw.toLowerCase().includes(term)));
}

export const ConsoleRow = memo(function ConsoleRow({ row }) {
  return (
    <div data-i18n-skip className={`px-3 py-1 font-mono sm:px-4 ${row.level === "ERROR" ? "bg-rose-500/10" : "hover:bg-white/5"}`}>
      {row.time && <span className="text-slate-400">{row.time} </span>}
      <span className={`inline-block min-w-[6ch] font-bold ${LEVELS[row.level]}`}>{row.level}</span>{" "}
      {row.category && <span className="text-sky-300">[{row.category}] </span>}
      {row.requestId && <>
        <Link
          prefetch={false}
          href={`/dashboard/usage?tab=details&requestId=${encodeURIComponent(row.requestId)}`}
          className="text-slate-300 underline decoration-slate-500 underline-offset-2 hover:text-white focus-visible:outline-2 focus-visible:outline-white"
        >{row.requestId}</Link>{" "}
        {row.attempt && <span className="text-slate-400">[attempt={row.attempt}] </span>}
      </>}
      <span className={LEVELS[row.level]}>{row.message}</span>
    </div>
  );
});

// Only a reader's scroll changes follow mode. Layout, filtering or clipping
// can temporarily clamp the panel to the bottom even while reading history.
function restoreScroll(panel, view) {
  if (!panel.clientHeight) return;
  view.width = panel.clientWidth;
  view.height = panel.clientHeight;
  const { anchor, rows } = view;
  let top = panel.scrollHeight - view.height;
  if (anchor && rows.length) {
    const index = rows.findIndex(row => row.key >= anchor.key);
    if (index >= 0) {
      const line = panel.children[index];
      if (rows[index].key === anchor.key) {
        top = line.offsetTop + (anchor.offset < line.offsetHeight ? anchor.offset : 0);
      } else {
        // The anchor was filtered or evicted. Start at the next surviving
        // entry; keep the original key in case the filter is cleared.
        top = index === 0 ? 0 : line.offsetTop;
      }
    }
  }
  if (panel.scrollTop !== top) panel.scrollTop = top;
  view.top = panel.scrollTop;
}

function ConsoleStream() {
  const linkedId = useSearchParams().get("requestId");
  const [lastLink, setLastLink] = useState(linkedId);
  const [requestId, setRequestId] = useState(linkedId ?? "");
  const [level, setLevel] = useState("");
  const [category, setCategory] = useState("");
  const [search, setSearch] = useState("");
  if (linkedId !== lastLink) {
    setLastLink(linkedId);
    if (linkedId !== null) {
      // A newly opened trace must not be hidden by an earlier local search.
      setLevel("");
      setCategory("");
      setSearch("");
      setRequestId(linkedId);
    } else if (requestId === lastLink) setRequestId("");
  }
  const [wrap, setWrap] = useState(true);
  const [feed, dispatch] = useReducer(updateConsoleFeed, { rows: [], sequence: 0, frozen: null });
  const [connection, setConnection] = useState("connecting");
  const [generation, setGeneration] = useState(0);
  const [clearing, setClearing] = useState(false);
  const [message, setMessage] = useState("");
  const logRef = useRef(null);
  const scroll = useRef({ anchor: null, top: 0 });
  const paused = feed.frozen !== null;
  const logs = feed.frozen ?? feed.rows;
  const invalidId = (requestId !== "" || linkedId === "") && !REQUEST_ID.test(requestId);
  const visible = useMemo(() => invalidId ? [] : filterConsoleRows(logs, { level, category, search, requestId }),
    [logs, level, category, search, requestId, invalidId]);
  const lines = useMemo(() => visible.map(row => <ConsoleRow key={row.key} row={row} />), [visible]);
  const { categories, counts } = useMemo(() => {
    const categories = new Map();
    const counts = {};
    for (const row of logs) {
      const tag = row.category || "-";
      categories.set(tag, (categories.get(tag) || 0) + 1);
      counts[row.level] = (counts[row.level] || 0) + 1;
    }
    // An active filter can outlive the last matching line in the buffer.
    if (category && !categories.has(category)) categories.set(category, 0);
    return { categories: [...categories.keys()].sort().map(tag => [tag, categories.get(tag)]), counts };
  }, [logs, category]);

  useEffect(() => {
    const source = new EventSource("/api/translator/console-logs/stream");
    source.onopen = () => setConnection("open");
    source.onerror = () => setConnection(source.readyState === EventSource.CLOSED ? "closed" : "retrying");
    source.onmessage = ({ data }) => {
      let message;
      try { message = JSON.parse(data); } catch { return; }
      if (!["init", "line", "lines", "clear"].includes(message?.type)) return;
      if (message.type === "clear") {
        scroll.current.anchor = null;
        dispatch({ type: "clear" });
      } else dispatch(message);
    };
    return () => {
      source.onopen = source.onmessage = source.onerror = null;
      source.close();
    };
  }, [generation]);

  function rememberScroll({ currentTarget: panel }) {
    const view = scroll.current;
    const top = panel.scrollTop;
    if (top === view.top || !visible.length || !panel.clientHeight ||
        panel.clientWidth !== view.width || panel.clientHeight !== view.height) return;
    view.top = top;
    if (panel.scrollHeight - panel.clientHeight - top <= 4) {
      view.anchor = null;
      return;
    }
    // Find the first partially visible row without reading every preceding
    // row's layout during a wheel, keyboard or touch scroll.
    let low = 0;
    let high = visible.length - 1;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (panel.children[mid + 1].offsetTop <= top) low = mid + 1;
      else high = mid;
    }
    view.anchor = { key: visible[low].key, offset: top - panel.children[low].offsetTop };
  }

  useLayoutEffect(() => {
    scroll.current.rows = visible;
    restoreScroll(logRef.current, scroll.current);
  }, [visible, wrap]);

  useLayoutEffect(() => {
    const panel = logRef.current;
    const observer = new ResizeObserver(() => restoreScroll(panel, scroll.current));
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);

  function jumpToLatest() {
    scroll.current.anchor = null;
    restoreScroll(logRef.current, scroll.current);
  }

  function scrollBoundary(event) {
    if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === "End") {
      event.preventDefault();
      jumpToLatest();
    } else if (event.key === "Home" && visible.length) {
      event.preventDefault();
      const panel = event.currentTarget;
      scroll.current.anchor = { key: visible[0].key, offset: -panel.firstElementChild.offsetTop };
      restoreScroll(panel, scroll.current);
    }
  }

  async function clearBuffer() {
    setClearing(true);
    setMessage("");
    const through = feed.sequence;
    try {
      const response = await fetch("/api/translator/console-logs", { method: "DELETE" });
      if (!response.ok || (await response.json()).success !== true) throw new Error();
      // The stream normally delivers the exact boundary first. If it was
      // disconnected, still remove old rows, never rows received since click.
      const { anchor, rows } = scroll.current;
      if (anchor?.key <= through && !rows.some(row => row.key === anchor.key && row.received > through)) {
        scroll.current.anchor = null;
      }
      dispatch({ type: "clear", through });
    } catch {
      setMessage("Could not confirm that the console buffer was cleared.");
    } finally {
      setClearing(false);
    }
  }

  function editRequestId(value) {
    setRequestId(value);
    // Drop a stale deep link, but don't put an operator's draft in history.
    if (linkedId !== null) {
      const url = new URL(window.location.href);
      url.searchParams.delete("requestId");
      window.history.replaceState(null, "", url);
    }
  }

  function clearFilters() {
    setLevel("");
    setCategory("");
    setSearch("");
    editRequestId("");
  }

  const visibleText = () => visible.map(row => row.raw).join("\n");
  async function copyVisible() {
    try {
      await navigator.clipboard.writeText(visibleText());
      setMessage("Visible lines copied.");
    } catch {
      setMessage("Could not copy the visible lines. Check clipboard permissions.");
    }
  }

  function downloadVisible() {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([visibleText()], { type: "text/plain;charset=utf-8" }));
    link.download = "kitsune-console.log";
    link.click();
    URL.revokeObjectURL(link.href);
  }

  return (
    <Card padding="none" className="min-w-0 overflow-hidden">
      <div className="flex flex-col gap-3 p-4">
        <div className="operations-toolbar">
          <div className="flex min-w-0 items-center gap-2 text-xs font-medium text-text-muted" role="status">
            <span aria-hidden="true" className={`size-2 shrink-0 rounded-full ${connection === "open" ? "bg-success" : "bg-warning"}`} />
            <span>{connection === "open" ? "Connected" : connection === "connecting" ? "Connecting..."
              : connection === "closed" ? "Disconnected" : "Live updates disconnected. Reconnecting automatically."}</span>
            {paused && <span className="font-semibold text-text-main">Paused</span>}
            {connection === "closed" && (
              <Button size="sm" variant="outline" onClick={() => {
                setConnection("connecting");
                setGeneration(value => value + 1);
              }}>Reconnect</Button>
            )}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" icon={paused ? "play_arrow" : "pause"} onClick={() => dispatch({ type: "pause" })}>
              {paused ? "Resume" : "Pause"}
            </Button>
            <Button size="sm" variant="outline" icon="delete" title="Clear all buffered lines, including hidden ones" loading={clearing} onClick={clearBuffer}>Clear buffer</Button>
          </div>
        </div>
        <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-[1.5fr_1.25fr_0.8fr_1fr]">
          <input type="search" aria-label="Search console" placeholder="Search messages" value={search} onChange={event => setSearch(event.target.value)} className={fieldStyle} />
          <input type="search" aria-label="Request ID" placeholder="Exact request ID" autoComplete="off" spellCheck={false} value={requestId}
            aria-invalid={invalidId} aria-describedby={invalidId ? "console-id-error" : undefined}
            onChange={event => editRequestId(event.target.value)} className={fieldStyle} />
          <select aria-label="Log level" value={level} onChange={event => setLevel(event.target.value)} className={fieldStyle}>
            <option value="">All levels</option>
            {Object.keys(LEVELS).map(name => <option data-i18n-skip key={name} value={name}>{name} ({counts[name] || 0})</option>)}
          </select>
          <select aria-label="Log category" value={category} onChange={event => setCategory(event.target.value)} className={fieldStyle}>
            <option value="">All categories</option>
            {categories.map(([tag, count]) => tag === "-"
              ? <option key={tag} value={tag}>Untagged</option>
              : <option data-i18n-skip key={tag} value={tag}>{tag} ({count})</option>)}
          </select>
        </div>
        {invalidId && <p id="console-id-error" role="alert" className="text-sm text-red-600 dark:text-red-300">Enter a valid request ID.</p>}
        <div className="operations-toolbar text-xs text-text-muted">
          <div className="flex flex-wrap items-center gap-3">
            <span className="tabular-nums">{visible.length} / {logs.length}</span>
            <label className="flex min-h-8 cursor-pointer items-center gap-2"><input type="checkbox" checked={wrap} onChange={event => setWrap(event.target.checked)} className="size-4 accent-primary" />Wrap lines</label>
            <Button size="sm" variant="ghost" disabled={!level && !category && !search && !requestId && linkedId === null} onClick={clearFilters}>Clear Filters</Button>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <Button variant="ghost" size="sm" icon="content_copy" aria-label="Copy visible lines" title="Copy visible lines" disabled={!visible.length} onClick={copyVisible} />
            <Button variant="ghost" size="sm" icon="download" aria-label="Download visible lines" title="Download visible lines" disabled={!visible.length} onClick={downloadVisible} />
            <Button variant="ghost" size="sm" icon="vertical_align_bottom" aria-label="Jump to latest" title="Jump to latest" disabled={!visible.length}
              onClick={jumpToLatest} />
          </div>
        </div>
        {message && <p role="status" className="text-xs text-text-muted">{message}</p>}
      </div>
      <div
        ref={logRef} role="region" aria-label="Console output" tabIndex={0} aria-keyshortcuts="Home End"
        onScroll={rememberScroll} onKeyDown={scrollBoundary}
        className={`operations-console relative max-w-full overflow-auto overscroll-contain bg-[#15191e] py-2 text-xs leading-5 text-slate-200 [overflow-anchor:none] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary ${wrap ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "whitespace-pre"}`}
      >
        {visible.length ? lines : (
          <p className="whitespace-normal p-4 text-slate-300">{logs.length ? "No lines match these filters." : "No console logs yet."}</p>
        )}
      </div>
    </Card>
  );
}

export default function ConsoleLogClient() {
  return (
    <div className="operations-page">
      <div className="page-heading">
        <div className="min-w-0">
          <h2 className="page-title">Console log</h2>
          <p className="page-description">Select a request ID to see its recorded attempts in Usage.</p>
        </div>
      </div>
      <Suspense fallback={<CardSkeleton />}><RuntimeI18nBoundary><ConsoleStream /></RuntimeI18nBoundary></Suspense>
    </div>
  );
}
