export const USAGE_PERIODS = new Set(["today", "24h", "7d", "30d", "60d", "all"]);

export function usagePeriodStart(period, now) {
  if (!USAGE_PERIODS.has(period)) throw new RangeError("Invalid usage period");
  if (period === "all") return null;
  if (period === "24h") return new Date(now.getTime() - 86400000).toISOString();
  const days = { today: 1, "7d": 7, "30d": 30, "60d": 60 }[period];
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1).toISOString();
}
