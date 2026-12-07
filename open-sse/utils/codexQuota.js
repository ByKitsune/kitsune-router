import { CODEX_SUBSCRIPTION_SHARING_QUOTA_CODE } from "../config/errorConfig.js";

export const CODEX_USAGE_LIMIT_CODE = "usage_limit_reached";

export function codexQuotaCode(error) {
  if (error?.code === CODEX_SUBSCRIPTION_SHARING_QUOTA_CODE) return error.code;
  if (error?.code === CODEX_USAGE_LIMIT_CODE || error?.type === CODEX_USAGE_LIMIT_CODE) return CODEX_USAGE_LIMIT_CODE;
  return null;
}

export function codexQuotaResetAtMs(error, now = Date.now()) {
  if (!codexQuotaCode(error)) return null;
  const absolute = typeof error.resets_at === "number" ? error.resets_at * 1000 : 0;
  if (Number.isSafeInteger(absolute) && absolute > now) return absolute;
  const relative = typeof error.resets_in_seconds === "number" ? now + error.resets_in_seconds * 1000 : 0;
  return Number.isSafeInteger(relative) && relative > now ? relative : null;
}
