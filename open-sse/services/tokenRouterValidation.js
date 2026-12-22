import { PROVIDERS } from "../config/providers.js";
import { MODEL_CATALOG_TIMEOUT_MS } from "../config/modelCatalog.js";

// TokenRouter exposes an authenticated, non-billable catalog. The same check
// is used for adding an account and for retesting it, including batch tests.
export async function validateTokenRouterKey(apiKey, fetcher) {
  if (typeof apiKey !== "string" || !apiKey.trim()) return { valid: false, error: "Missing API key" };
  const response = await fetcher(PROVIDERS.tokenrouter.validateUrl, {
    method: "GET",
    headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(MODEL_CATALOG_TIMEOUT_MS),
  });
  await response.body?.cancel().catch(() => {});
  if (response.ok) return { valid: true, error: null };
  const { status } = response;
  const error = status === 401 || status === 403 ? "Invalid API key" : `TokenRouter catalog unavailable (${status})`;
  return { valid: false, error, statusCode: status };
}
