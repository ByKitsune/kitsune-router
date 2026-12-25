export const supportsQuotaCaps = provider => provider === "codex" || provider === "claude";

// Operator pauses are independent of observed quota, account enablement and
// model cooldowns. Evaluate at admission, including on an otherwise warm row.
export function isConnectionPaused(connection, now = Date.now()) {
  return !!connection?.pausedUntil && Date.parse(connection.pausedUntil) > now;
}

export function validQuotaCaps(value) {
  return value === null || (value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length > 0 && Object.entries(value).every(([window, percent]) =>
      (window === "session" || window === "weekly") && Number.isFinite(percent) && percent > 0 && percent <= 100));
}
