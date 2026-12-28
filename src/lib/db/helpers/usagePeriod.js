export const USAGE_CALENDAR_DAYS = { "7d": 7, "30d": 30, "60d": 60 };
export const USAGE_PERIODS = new Set(["today", "24h", ...Object.keys(USAGE_CALENDAR_DAYS), "all"]);

// An explicit report spans whole server-local days, like the retained daily
// buckets. Count civil dates, not elapsed hours across a DST transition.
export function usageDateRange(startDate, endDate, now = new Date()) {
  function localDay(value) {
    if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return null;
    const [year, month, day] = value.split("-").map(Number);
    const date = new Date(year, month - 1, day);
    return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date : null;
  }
  const first = localDay(startDate);
  const last = localDay(endDate);
  if (!first || !last || first > last || last > now) return null;
  const days = (Date.parse(endDate) - Date.parse(startDate)) / 86400000 + 1;
  if (days > USAGE_CALENDAR_DAYS["60d"]) return null;
  const next = new Date(last.getFullYear(), last.getMonth(), last.getDate() + 1);
  return { startDate, endDate, days, start: first.toISOString(), end: new Date(Math.min(now.getTime(), next.getTime() - 1)) };
}

export function usagePeriodStart(period, now) {
  if (!USAGE_PERIODS.has(period)) throw new RangeError("Invalid usage period");
  if (period === "all") return null;
  if (period === "24h") return new Date(now.getTime() - 86400000).toISOString();
  const days = USAGE_CALENDAR_DAYS[period] ?? 1;
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1).toISOString();
}
