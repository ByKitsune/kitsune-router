import { getDisabledModels, getProviderConnections } from "@/lib/db/index.js";
import { isShuttingDown } from "@/lib/shutdownLifecycle.js";
import { createDisabledModelMatcher, disabledModelIdsByProvider } from "@/shared/utils/disabledModels.js";
import { isConnectionModelEnabled, routableAccount } from "@/shared/utils/enabledModels.js";
import { withAccountLoad } from "@/sse/services/accountLoad.js";
import { getProviderCredentials, markAccountUnavailable, revalidateAccountAdmission } from "@/sse/services/auth.js";
import { getModelInfo } from "@/sse/services/model.js";
import { getRetiredModelResponse } from "@/sse/utils/modelLifecycle.js";
import { countPreflight, countResponse, withTokenCount } from "@/sse/utils/tokenCount.js";
import { KITSUNE_API_USER_AGENT } from "open-sse/config/clientVersions.js";
import { PROVIDER_MODELS } from "open-sse/config/providerModels.js";
import { FETCH_CONNECT_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
import { awaitProvider } from "open-sse/handlers/embeddingVideoResponse.js";
import { modelKind, modelSupportedFormats } from "open-sse/providers/models/schema.js";
import { getAttemptBudget } from "open-sse/services/attemptBudget.js";
import { nativeProfileAllows } from "open-sse/services/nativeProfileGuard.js";
import { resolveTransport } from "open-sse/services/provider.js";
import { FORMATS } from "open-sse/translator/formats.js";
import { createAccountTransport, discardAccountResponse } from "open-sse/utils/accountTransport.js";
import { publicMessage } from "open-sse/utils/clientErrors.js";
import {
  createErrorResult, errorResponse, extractResetsAtMs, MAX_UPSTREAM_ERROR_BYTES, readBoundedErrorBody, unavailableResponse,
} from "open-sse/utils/error.js";
import { invalidCountParameter, validInputCount } from "./contract.js";

const PROVIDER = "openai";
const registered = new Set(PROVIDER_MODELS[PROVIDER].filter(row => modelKind(row) === "llm"
  && modelSupportedFormats(row)?.includes(FORMATS.OPENAI_RESPONSES) !== false).map(row => row.id));
const unavailable = () => errorResponse(503, publicMessage("no_credentials"));
const terminal = (status, message, reset, code) => createErrorResult(status, message, reset, { code, noReplay: true }).response;

export function OPTIONS() {
  return countPreflight();
}

function disabled(table, model, prefix) {
  return createDisabledModelMatcher(PROVIDER, disabledModelIdsByProvider(table, PROVIDER, prefix))(model);
}

function eligible(account, model, table) {
  const data = account.providerSpecificData;
  return account.provider === PROVIDER && account.authType === "apikey" && routableAccount(account)
    && !data?.baseUrl && typeof account.apiKey === "string" && /^[\x21-\x7e]+$/.test(account.apiKey)
    && nativeProfileAllows(PROVIDER, account.id, model, "llm") && isConnectionModelEnabled(account, PROVIDER, model)
    && (!data?.prefix || !disabled(table, model, data.prefix));
}

// Freeze the eligible IDs and import before scheduling. The shared selector
// also enforces live account and model locks, quota, pins and proxy policy.
async function countPool(model, table, pin, signal) {
  const snapshot = {};
  const accounts = await awaitProvider(getProviderConnections({ provider: PROVIDER, isActive: true }, snapshot), signal);
  const candidates = new Set(), excluded = new Set();
  for (const account of accounts) {
    if (pin && pin !== account.id) continue;
    (eligible(account, model, table) ? candidates : excluded).add(account.id);
  }
  return { candidates, excluded, importRevision: snapshot.importRevision };
}

async function sendCount(url, payload, credentials, signal) {
  const transport = createAccountTransport(credentials, { signal });
  const response = await awaitProvider(transport.fetch(url, {
    method: "POST", body: payload,
    headers: { "Content-Type": "application/json", Accept: "application/json", "User-Agent": KITSUNE_API_USER_AGENT,
      Authorization: `Bearer ${credentials.apiKey}` },
  }), signal, discardAccountResponse);
  const { status } = response;
  const reset = extractResetsAtMs(response, null);
  let result;
  if (!signal.aborted && (status === 200 || status === 429) && /^application\/json(?:\s*;|$)/i.test(response.headers.get("content-type"))) {
    const document = await readBoundedErrorBody(response, MAX_UPSTREAM_ERROR_BYTES, signal);
    signal.throwIfAborted();
    if (document.timedOut && status === 200) return terminal(504, "Token count timed out");
    if (document.complete) {
      try { result = JSON.parse(document.body); } catch { /* Not a count or evidence of a credential limit. */ }
    }
  } else {
    discardAccountResponse(response);
    signal.throwIfAborted();
  }
  if (status === 200 && validInputCount(result)) return countResponse(result, "upstream");
  if (status === 429) {
    // A tokenizer rejection must not suspend generation. Only a complete
    // typed throttle and real reset can establish this operation's lock.
    const error = result?.error;
    if (reset && error?.code === "rate_limit_exceeded" && Object.keys(result).length === 1
        && error.param == null && (error.type == null || ["requests", "tokens", "rate_limit_error"].includes(error.type))) {
      const fence = credentials._healthWriteFence;
      await awaitProvider(markAccountUnavailable(credentials.connectionId, 429, "Rate limit exceeded", PROVIDER,
        fence.model, reset, null, fence), signal);
    }
    return terminal(429, "Rate limit exceeded", reset);
  }
  if (status === 404 || status === 501) return terminal(status, publicMessage("provider_unsupported_modality"), null, "unsupported_operation");
  if ([400, 403, 409, 413, 415, 422].includes(status)) return terminal(status, publicMessage("upstream_rejected"));
  if (status === 503 || status === 504) return terminal(status, publicMessage("upstream_failed"), reset);
  return terminal(502, status === 200 ? "Invalid upstream token count" : publicMessage("upstream_failed"));
}

const count = withAccountLoad(async (accountLoad, request, body, settings) => {
  const param = invalidCountParameter(body);
  if (param) return errorResponse(400, "Invalid or unsupported parameter for input token counting", { code: "unsupported_parameter", param });
  const deadline = new AbortController();
  const signal = AbortSignal.any([request.signal, deadline.signal]);
  const timeout = setTimeout(() => deadline.abort(), FETCH_CONNECT_TIMEOUT_MS);
  let sent = false;
  try {
    const { provider, model } = await awaitProvider(getModelInfo(body.model), signal);
    const transport = provider === PROVIDER && registered.has(model) && resolveTransport(PROVIDER, FORMATS.OPENAI_RESPONSES, model);
    if (!transport) return errorResponse(404, publicMessage("provider_unsupported_modality"), { param: "model" });
    const retirement = getRetiredModelResponse(PROVIDER, model, "llm");
    if (retirement) return retirement;
    const prefix = body.model.includes("/") ? body.model.slice(0, body.model.indexOf("/")) : null;
    const table = await awaitProvider(getDisabledModels(), signal);
    if (disabled(table, model, prefix)) return errorResponse(403, publicMessage("model_disabled"));
    const budget = getAttemptBudget({ settings }, PROVIDER, model);
    const requiredConnectionId = request.headers.get("x-connection-id");
    const { candidates, excluded, importRevision } = await countPool(model, table, requiredConnectionId, signal);
    const lockModel = `responses/input_tokens:${model}`;
    let payload;
    while (candidates.size) {
      signal.throwIfAborted();
      if (isShuttingDown() || budget?.expired()) return unavailable();
      const credentials = await awaitProvider(getProviderCredentials(PROVIDER, excluded, model, {
        accountLoad, signal, service: "llm", requiredConnectionId, lockModel,
      }), signal);
      if (credentials?.allRateLimited) return unavailableResponse(Number(credentials.lastErrorCode) === 429 ? 429 : 503,
        publicMessage("all_accounts_unavailable"), credentials.retryAfter);
      if (!credentials || !candidates.delete(credentials.connectionId)) return unavailable();
      const fence = credentials._healthWriteFence;
      if (!fence || fence.importRevision !== importRevision) return unavailable();
      excluded.add(credentials.connectionId);
      if (!await awaitProvider(revalidateAccountAdmission(credentials, credentials, model), signal)) continue;
      const resolved = await awaitProvider(getModelInfo(body.model), signal);
      if (resolved.provider !== PROVIDER || resolved.model !== model) return unavailable();
      const current = await awaitProvider(getDisabledModels(), signal);
      if (disabled(current, model, prefix)) return errorResponse(403, publicMessage("model_disabled"));
      const account = fence.connection;
      if (account.id !== credentials.connectionId || credentials.apiKey !== account.apiKey || !eligible(account, model, current)) continue;
      // Only unused reservations can fall through. Never POST a second time,
      // even for a timeout, a broken body or an unsupported tokenizer.
      payload ??= JSON.stringify({ ...body, model });
      signal.throwIfAborted();
      // A model-policy read can outlive a deactivation or credential edit.
      if (!fence.isCurrent()) continue;
      if (isShuttingDown() || budget?.expired() || budget?.atLimit()) return unavailable();
      budget?.admit();
      sent = true;
      return await sendCount(`${transport.baseUrl}/input_tokens`, payload, credentials, signal);
    }
    return unavailable();
  } catch (error) {
    if (request.signal.aborted) return terminal(499, "Client Closed Request");
    if (deadline.signal.aborted || (error?.cause?.code ?? error?.code) === "UND_ERR_HEADERS_TIMEOUT") return terminal(504, "Token count timed out");
    return sent ? terminal(502, publicMessage("upstream_failed")) : unavailable();
  } finally { clearTimeout(timeout); }
});

/** POST /v1/responses/input_tokens — a tokenizer measurement, never billable generation usage. */
export function POST(request) {
  return withTokenCount(request, (body, settings) => count(request, body, settings));
}
