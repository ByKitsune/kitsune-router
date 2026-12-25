import { createHash } from "node:crypto";
import { retryVetoed } from "../config/accountTransport.js";
import { googleOAuthProfile } from "../config/googleOAuth.js";
import { unmarkedManagedRelayDenials } from "../config/managedRelay.js";
import { MODEL_CATALOG_MAX_BYTES } from "../config/modelCatalog.js";
import { canonicalizeProviderId } from "../providers/identity.js";
import { completeErrorFraming, parseUpstreamError } from "../utils/error.js";
import { readModelCatalogResponse } from "../utils/modelCatalog.js";
import { requiresOfficialAgent } from "./antigravityAccess.js";
import { CLAUDE_ACCESS, claudeAccessDetails, classifyClaudeRequestDenial } from "./claudeAccountPolicy.js";
import { ACCESS_DECISION, classifyProviderAccess, providerAccessDetails } from "./providerAccess.js";

export const catalogProvider = provider => googleOAuthProfile(provider) || canonicalizeProviderId(provider);

export function catalogAllowed(connection, provider) {
  return !!connection && (!connection.provider || catalogProvider(connection.provider) === provider)
    && !requiresOfficialAgent(provider) && connection.isActive !== false && !connection.providerAccessFailure
    && connection.testStatus !== "restricted" && connection.testStatus !== "needs_reauth"
    && !(provider === "claude" && connection.claudeAccessFailure !== CLAUDE_ACCESS.refused && claudeAccessDetails(connection.claudeAccessFailure));
}

// Reused access tokens alone do not establish that a grant, route, project or
// registration is unchanged. Never retain these credentials in a cache key.
export function catalogIdentity(connection, importRevision = connection?._writeFence?.importRevision) {
  return createHash("sha256").update(JSON.stringify([
    importRevision, connection.id ?? connection.connectionId, connection.provider, connection.authType,
    connection.credentialEpoch, connection.apiKey, connection.accessToken, connection.refreshToken, connection.idToken,
    connection.projectId, connection.project_id, connection.providerSpecificData,
  ])).digest("hex");
}

// Cross-bundle flights can reject in a different Next module instance. Only
// a private in-process mark, never a field on arbitrary JSON/errors, is trusted.
const denial = Symbol.for("kitsunerouter.catalog.access");
export const catalogDenial = error => error?.[denial];

export function rejectCatalogAccess(decision) {
  if (decision) throw Object.assign(new Error(decision.message), { status: decision.status, [denial]: decision });
}

export function claudeCatalogDecision(reason) {
  const details = claudeAccessDetails(reason);
  if (!details) return null;
  return { status: details.status, message: details.message, code: details.clientCode,
    claudeAccessFailure: reason, requestScoped: reason === CLAUDE_ACCESS.refused };
}

// A refused request cannot acquire a replacement grant. Transient failures
// still use the resolver's normal error policy, not an account restriction.
export async function inspectCatalogResponse(provider, response, signal) {
  if (signal.aborted || response.redirected || unmarkedManagedRelayDenials.has(response)) {
    void response.body?.cancel().catch(() => {});
    signal.throwIfAborted();
    throw new Error("Unverified catalog response");
  }
  if (response.ok) return;
  if (![400, 401, 403].includes(response.status)) {
    void response.body?.cancel().catch(() => {});
    return;
  }
  const details = await parseUpstreamError(response, { provider }, null, { signal });
  signal.throwIfAborted();
  rejectCatalogAccess(claudeCatalogDecision(details.claudeAccessFailure) || providerAccessDetails(details[ACCESS_DECISION], provider));
  if (details.requestScoped || details.claudeExtraUsageExhausted || retryVetoed(response)) {
    rejectCatalogAccess({ status: response.status, message: "The upstream service declined the catalog request.",
      code: "upstream_request_blocked", requestScoped: true });
  }
}

// Call only after the complete response's framing and UTF-8 have been checked.
// A row or echoed failure alongside a listing cannot establish a restriction.
export function inspectCatalogPage(provider, body) {
  if (!body?.error && !body?.response?.error && body?.type !== "error") return;
  if (body.models == null && body.data == null && body.results == null && body.messages == null
      && body.choices == null && body.role == null && body.error?.param == null) {
    if (provider === "claude") rejectCatalogAccess(claudeCatalogDecision(classifyClaudeRequestDenial(200, body)));
    rejectCatalogAccess(classifyProviderAccess(provider, 200, body));
  }
  throw new Error("Invalid catalog response");
}

export async function readAccountCatalog(provider, response, signal) {
  const budget = { remaining: MODEL_CATALOG_MAX_BYTES };
  const data = await readModelCatalogResponse(response, signal, budget);
  signal.throwIfAborted();
  if (response.status !== 200 || !completeErrorFraming(response, MODEL_CATALOG_MAX_BYTES - budget.remaining)) {
    throw new Error("Incomplete catalog response");
  }
  inspectCatalogPage(provider, data);
  return data;
}
