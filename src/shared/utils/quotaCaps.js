export const supportsQuotaCaps = provider => provider === "codex" || provider === "claude";

// Operator pauses are independent of observed quota, account enablement and
// model cooldowns. Evaluate at admission, including on an otherwise warm row.
export function isConnectionPaused(connection, now = Date.now()) {
  return !!connection?.pausedUntil && Date.parse(connection.pausedUntil) > now;
}

export function validQuotaCaps(value, provider) {
  return value === null || (value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length > 0 && Object.entries(value).every(([window, limit]) =>
      window === "requireExtraUsageOff" ? provider === "claude" && limit === true
        : (window === "session" || window === "weekly") && Number.isFinite(limit) && limit > 0 && limit <= 100));
}

// A zero balance or a healthy session meter does not prove auto-spend is
// disabled. Only the explicit flag from the account's usage response does.
export function claudeUsageCreditsOff(usage) {
  return usage?.extraUsage?.is_enabled === false && usage.extraUsage.isEnabled !== true &&
    usage.organizationUsage !== true && usage.error == null && usage.stale !== true;
}
