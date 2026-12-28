"use client";

import withRuntimeI18nPage from "@/i18n/withRuntimeI18nPage";
import RuntimeI18nBoundary from "@/i18n/RuntimeI18nBoundary";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import { motion, useReducedMotion } from "motion/react";
import { UsageStats, RequestLogger, CardSkeleton } from "@/shared/components";
import RequestDetailsTab from "./components/RequestDetailsTab";
import "./usage.css";

const PERIODS = [
  { value: "today", label: "Today" },
  { value: "24h", label: "24h" },
  { value: "7d", label: "7D" },
  { value: "30d", label: "30D" },
  { value: "60d", label: "60D" },
];
const TABS = [
  { value: "overview", label: "Overview", icon: "space_dashboard" },
  { value: "details", label: "Request details", icon: "receipt_long" },
  { value: "logs", label: "Live logs", icon: "terminal" },
];

function UsagePage() {
  return <Suspense fallback={<CardSkeleton />}><RuntimeI18nBoundary><UsageContent /></RuntimeI18nBoundary></Suspense>;
}

const RANGE_HINT = "Choose up to 60 calendar days in the gateway’s time zone, ending today or earlier.";
const dateField = "h-11 min-w-0 rounded-lg border border-border-subtle bg-surface px-3 text-sm text-text-main focus-visible:outline-2 focus-visible:outline-primary";

function validDate(value) {
  const time = Date.parse(value);
  return /^[1-9]\d{3}-\d{2}-\d{2}$/.test(value) && Number.isFinite(time) && new Date(time).toISOString().startsWith(value);
}

function DateRange({ startDate, endDate, invalid }) {
  const [start, setStart] = useState(startDate);
  const [end, setEnd] = useState(endDate);
  // Bare ISO dates count civil days independently of the browser's zone or
  // daylight-saving transitions. Only the gateway can reject a future day.
  const max = validDate(start) ? new Date(Date.parse(start) + 59 * 86_400_000).toISOString().slice(0, 10) : undefined;
  function apply(event) {
    event.preventDefault();
    const url = new URL(window.location.href);
    url.searchParams.delete("period");
    url.searchParams.set("startDate", start);
    url.searchParams.set("endDate", end);
    window.history.replaceState(null, "", url);
  }
  return (
    <form aria-label="Custom" onSubmit={apply} className="min-w-0 space-y-2">
      <div className="grid grid-cols-1 items-end gap-3 sm:grid-cols-[1fr_1fr_auto]">
        <label className="flex min-w-0 flex-col gap-1.5 text-xs font-semibold">Start Date
          <input type="date" required className={dateField} value={start} onChange={event => setStart(event.target.value)} aria-describedby="usage-date-help" />
        </label>
        <label className="flex min-w-0 flex-col gap-1.5 text-xs font-semibold">End Date
          <input type="date" required className={dateField} value={end} min={start || undefined} max={max} onChange={event => setEnd(event.target.value)} aria-describedby="usage-date-help" />
        </label>
        <button type="submit" className="min-h-11 rounded-lg bg-primary px-5 text-sm font-semibold text-[var(--color-on-primary)]">Apply</button>
      </div>
      <p role={invalid ? "alert" : undefined} className={`text-xs ${invalid ? "text-warning" : "text-text-muted"}`} id="usage-date-help">{RANGE_HINT}</p>
    </form>
  );
}

function UsageContent() {
  const searchParams = useSearchParams();
  const reduceMotion = useReducedMotion();
  const [editingDates, setEditingDates] = useState(false);
  const periodFromUrl = searchParams.get("period");
  const period = PERIODS.some(option => option.value === periodFromUrl) ? periodFromUrl : "today";
  const custom = searchParams.has("startDate") || searchParams.has("endDate");
  const startDate = searchParams.get("startDate") || "";
  const endDate = searchParams.get("endDate") || "";
  const invalid = custom && (periodFromUrl !== null || searchParams.getAll("startDate").length !== 1 || searchParams.getAll("endDate").length !== 1
    || !validDate(startDate) || !validDate(endDate) || startDate > endDate || Date.parse(endDate) - Date.parse(startDate) >= 60 * 86_400_000);
  const setPeriod = (value) => {
    const url = new URL(window.location.href);
    setEditingDates(false);
    url.searchParams.delete("startDate");
    url.searchParams.delete("endDate");
    url.searchParams.set("period", value);
    window.history.replaceState(null, "", url);
  };
  const tabFromUrl = searchParams.get("tab");
  const activeTab = tabFromUrl && TABS.some((tab) => tab.value === tabFromUrl) ? tabFromUrl : "overview";
  const handleTabChange = (value) => {
    const url = new URL(window.location.href);
    if (value === (url.searchParams.get("tab") || "overview")) return;
    url.searchParams.set("tab", value);
    if (value !== "details") url.searchParams.delete("requestId");
    window.history.pushState(null, "", url);
  };
  return (
    <div className="usage-workspace flex min-w-0 flex-col gap-5 sm:gap-6">
      <div className="page-heading">
        <div className="min-w-0">
          <h2 className="page-title">Usage</h2>
          <p className="page-description">Understand your traffic, follow your routes, and keep an eye on consumption.</p>
        </div>
        {activeTab === "overview" && (
          <div className="usage-period-control flex w-full items-center gap-1 rounded-xl border border-border-subtle bg-surface p-1 min-[440px]:w-auto" role="group" aria-label="Usage period">
            {PERIODS.map((option) => (
              <button key={option.value} type="button" aria-pressed={!custom && period === option.value} onClick={() => setPeriod(option.value)} className={`min-h-10 grow rounded-lg px-1.5 text-xs font-semibold transition-colors sm:px-4 ${!custom && period === option.value ? "bg-primary/10 text-primary" : "text-text-muted hover:bg-surface-2 hover:text-text-main"}`}>{option.label}</button>
            ))}
            <button type="button" aria-pressed={custom} aria-expanded={custom || editingDates} aria-label="Custom" title="Custom"
              className="inline-flex min-h-10 min-w-10 items-center justify-center rounded-lg text-text-muted hover:bg-surface-2 aria-pressed:bg-primary/10 aria-pressed:text-primary"
              onClick={() => custom ? setPeriod(period) : setEditingDates(value => !value)}>
              <span className="material-symbols-outlined text-[18px]" aria-hidden="true">date_range</span>
            </button>
          </div>
        )}
      </div>
      <div className="usage-view-tabs flex min-w-0 gap-2 overflow-x-auto border-b border-border-subtle" role="group" aria-label="Usage views">
        {TABS.map((tab) => (
          <button key={tab.value} type="button" aria-pressed={activeTab === tab.value} onClick={() => handleTabChange(tab.value)} className={`relative flex min-h-11 shrink-0 items-center gap-2 px-3 pb-3 text-xs font-semibold transition-colors sm:px-4 sm:text-sm ${activeTab === tab.value ? "text-primary" : "text-text-muted hover:text-text-main"}`}>
            <span aria-hidden="true" className="material-symbols-outlined text-[18px]">{tab.icon}</span>
            {tab.label}
            {activeTab === tab.value && <motion.span layoutId="usage-tab-indicator" transition={reduceMotion ? { duration: 0 } : { type: "spring", stiffness: 360, damping: 34 }} className="absolute inset-x-3 bottom-0 h-0.5 rounded-full bg-primary" />}
          </button>
        ))}
      </div>
      {activeTab === "overview" && (custom || editingDates) && (
        <DateRange key={`${startDate}:${endDate}`} startDate={startDate} endDate={endDate} invalid={invalid} />
      )}
      <div key={activeTab} className="workspace-enter min-w-0">
        {activeTab === "overview" && !invalid && <Suspense fallback={<CardSkeleton />}><RuntimeI18nBoundary>
          <UsageStats period={period} setPeriod={setPeriod} hidePeriodSelector range={custom ? { startDate, endDate } : null} />
        </RuntimeI18nBoundary></Suspense>}
        {activeTab === "logs" && <RequestLogger />}
        {activeTab === "details" && <RequestDetailsTab />}
      </div>
    </div>
  );
}

export default withRuntimeI18nPage(UsagePage);
