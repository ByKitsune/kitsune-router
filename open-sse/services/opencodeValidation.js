import { BRAND } from "../../branding/identity.mjs";
import { OPENCODE_QUOTA_CODES } from "../config/errorConfig.js";
import { OPENCODE_KEY_CHECKS } from "../config/opencodeValidation.js";
import { parseQuotaTimestamp } from "../utils/quotaTimestamp.js";
import { readModelCatalogResponse } from "../utils/modelCatalog.js";

const invalid = (error, statusCode = 502) => ({ valid: false, error, statusCode, inconclusive: true });
const verified = (code) => ({ valid: true, error: null, ...(code && { code }) });
const malformed = "OpenCode returned an invalid verification response.";
const text = value => typeof value === "string" && value.trim().length > 0;
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

function checkGoUsage({ usage }) {
  const meters = ["rolling", "weekly", "monthly"].map(name => usage?.[name]);
  if (!meters.every(meter => record(meter) && ["ok", "rate-limited"].includes(meter.status)
      && Number.isInteger(meter.percent) && meter.percent >= 0 && meter.percent <= 100
      && parseQuotaTimestamp(meter.resetsAt) !== null)) return invalid(malformed);
  return verified(meters.some(meter => meter.status === "rate-limited") ? OPENCODE_QUOTA_CODES.go : null);
}

function checkZenModels(payload) {
  // Personal and service account keys share this map. Models Read authenticates
  // the key even if the workspace has no Zen models or lacks Models Request.
  if (!Object.keys(payload).length) return invalid(malformed);
  for (const [id, provider] of Object.entries(payload)) {
    if (id !== "opencode" && id !== "opencode-go" && !/^console-\S+$/.test(id)) return invalid(malformed);
    if (provider?.id !== id || !text(provider.name) || !record(provider.models)) return invalid(malformed);
    for (const [modelId, model] of Object.entries(provider.models)) {
      if (!text(modelId) || model?.id !== modelId || !text(model.name) || !text(model.type)) return invalid(malformed);
    }
  }
  return verified(Object.keys(payload.opencode?.models ?? {}).length ? null : "no_accessible_models");
}

export async function validateOpenCodeKey(provider, apiKey, fetchRequest, { signal: caller } = {}) {
  if (!Object.hasOwn(OPENCODE_KEY_CHECKS, provider) || !text(apiKey) || /[^\x21-\x7e]/.test(apiKey)) {
    return invalid("A valid OpenCode provider and API key are required.", 400);
  }
  const { url, maxBytes } = OPENCODE_KEY_CHECKS[provider];
  const timeout = AbortSignal.timeout(10000);
  const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
  let response;
  try {
    signal.throwIfAborted();
    response = await fetchRequest(url, {
      method: "GET", redirect: "error", cache: "no-store", signal,
      headers: { "User-Agent": BRAND.binary, Accept: "application/json", Authorization: `Bearer ${apiKey}` },
    });
    signal.throwIfAborted();
    // A configured relay can legitimately own response.url. Both probe transports
    // prohibit redirects and the request URL always comes from the fixed table.
    if (response.redirected) return invalid(malformed);
    if (response.status === 401) return { valid: false, error: "OpenCode rejected the API key.", statusCode: 401 };
    if (response.status === 403) return invalid(provider === "opencode-go"
      ? "Could not verify OpenCode Go coverage for this key."
      : "Could not list OpenCode models. Check Models Read permission.", 403);
    if (response.status === 429) return invalid("OpenCode rate limited the connection test.", 429);
    if (response.status !== 200) return invalid(`OpenCode connection test returned HTTP ${response.status}.`,
      response.status >= 400 ? response.status : 502);
    if (response.headers.has("content-range") ||
        !/^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type") || "")) return invalid(malformed);
    const encoding = response.headers.get("content-encoding");
    const length = !encoding || encoding.toLowerCase() === "identity" ? response.headers.get("content-length") : null;
    if (length !== null && (!/^\d+$/.test(length) || Number(length) > maxBytes)) return invalid(malformed);
    const budget = { remaining: maxBytes };
    const payload = await readModelCatalogResponse(response, signal, budget);
    if (length !== null && Number(length) !== maxBytes - budget.remaining) return invalid(malformed);
    if (!record(payload) || Object.hasOwn(payload, "error") || payload.type === "error" || payload.success === false
        || Number(payload.status) >= 400 || Number(payload.code) >= 400) return invalid(malformed);
    return provider === "opencode-go" ? checkGoUsage(payload) : checkZenModels(payload);
  } catch (error) {
    // Transport and parser errors may contain credentials or private workspace data.
    if (signal.aborted || error?.name === "TimeoutError" || error?.cause?.code === "ETIMEDOUT") {
      return invalid("OpenCode verification was cancelled or timed out.", 504);
    }
    if (error?.message?.startsWith("[ProxyFetch]")) return invalid("OpenCode verification proxy unavailable.", 503);
    return invalid(response ? malformed : "OpenCode verification request failed.");
  } finally {
    if (response?.body && !response.bodyUsed) void response.body.cancel().catch(() => {});
  }
}
