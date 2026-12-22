export const supportsQuotaCaps = provider => provider === "codex" || provider === "claude";

export function validQuotaCaps(value) {
  return value === null || (value && typeof value === "object" && !Array.isArray(value)
    && Object.keys(value).length > 0 && Object.entries(value).every(([window, percent]) =>
      (window === "session" || window === "weekly") && Number.isFinite(percent) && percent > 0 && percent <= 100));
}
