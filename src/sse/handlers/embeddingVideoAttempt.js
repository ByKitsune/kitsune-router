import { randomUUID } from "node:crypto";
import { enqueueRequestUsage } from "@/lib/usageDb.js";
import { ACCESS_DECISION, providerAccessDetails } from "open-sse/services/providerAccess.js";
import { retryVetoed } from "open-sse/config/accountTransport.js";
import { errorResponse } from "open-sse/utils/error.js";
import { discardAccountResponse } from "open-sse/utils/accountTransport.js";
import { reportedUsageCost } from "open-sse/translator/concerns/usage.js";
import { markAccountUnavailable, revalidateAccountAdmission } from "../services/auth.js";
import { recordProviderAccessFailure } from "../services/providerAccessState.js";
import { checkAndRefreshToken, updateProviderCredentials } from "../services/tokenRefresh.js";
import * as log from "../utils/logger.js";

export function terminalResponse(status, message, diagnostics) {
  const response = errorResponse(status, message, diagnostics);
  response.headers.set("x-should-retry", "false");
  return response;
}

export const cancelledResponse = () => terminalResponse(499, "Client closed request");

function stale() {
  return Object.assign(new Error("Credentials changed during refresh"), { code: "STALE_CONNECTION_WRITE" });
}

// The selection fence follows a committed renewal through revalidation. A
// refresh token's original write fence must not be reused after rotation.
export async function runAccountAttempt(selected, { provider, model, signal, proxyOptions }, dispatch) {
  const health = selected._healthWriteFence;
  const admit = async credentials => {
    signal?.throwIfAborted();
    if (health && !await revalidateAccountAdmission(selected, credentials, model)) throw stale();
    signal?.throwIfAborted();
  };
  let credentials;
  try {
    credentials = await checkAndRefreshToken(provider, selected, { signal, proxyOptions });
    await admit(credentials);
  } catch (error) {
    if (signal?.aborted) return { response: cancelledResponse() };
    // Proactive refresh owns the conditional write for its own grant. Never
    // repeat it against the older selection or try a different account.
    const denied = providerAccessDetails(error?.providerAccessFailure, provider);
    if (denied) return { response: terminalResponse(denied.status, denied.message, denied) };
    if (error?.code === "STALE_CONNECTION_WRITE") {
      return { response: terminalResponse(503, stale().message, { code: error.code }) };
    }
    return { response: terminalResponse(503, "Unable to verify the selected credentials") };
  }
  const expected = credentials._writeFence ?? health;
  const result = await dispatch({
    credentials, proxyOptions,
    beforeRefresh: () => admit(credentials),
    onCredentialsRefreshed: async next => {
      const committed = await updateProviderCredentials(selected.connectionId, {
        ...next, existingProviderSpecificData: expected?.connection?.providerSpecificData ?? selected.providerSpecificData,
      }, ...(expected ? [{ expected }] : []));
      if (committed === false) throw stale();
      await admit({ ...credentials, ...next });
    },
  });
  const reason = result.diagnostics?.[ACCESS_DECISION];
  if (reason && !signal?.aborted && (health || expected)) {
    await recordProviderAccessFailure(selected.connectionId, reason, health ?? expected);
  }
  return result;
}

function measurements(raw, embedding) {
  if (!raw || raw.estimated === true) return null;
  const cost = reportedUsageCost(raw);
  const amount = cost === undefined ? null : { cost, token_counts_missing: true,
    ...(raw.cost_in_usd_ticks !== undefined && { cost_in_usd_ticks: raw.cost_in_usd_ticks }) };
  const prompt = raw.prompt_tokens ?? raw.input_tokens;
  const output = raw.completion_tokens ?? raw.output_tokens;
  const total = raw.total_tokens;
  if (prompt === undefined && output === undefined && total === undefined) return amount;
  if (raw.usage_invalid || [prompt, output, total].some(value => value !== undefined && (!Number.isSafeInteger(value) || value < 0)) ||
      (raw.input_tokens !== undefined && raw.input_tokens !== prompt) || (raw.output_tokens !== undefined && raw.output_tokens !== output) ||
      (embedding && (output > 0 || (total !== undefined && prompt !== undefined && total !== prompt))) ||
      (output !== undefined && prompt !== undefined && (!Number.isSafeInteger(prompt + output) || (total !== undefined && total !== prompt + output)))) {
    return amount;
  }
  const tokens = { ...raw };
  if (prompt !== undefined) tokens.prompt_tokens = prompt;
  if (output !== undefined) tokens.completion_tokens = output;
  else if (embedding && prompt !== undefined && total === prompt) tokens.completion_tokens = 0;
  if (prompt === undefined || tokens.completion_tokens === undefined) tokens.token_counts_partial = true;
  return tokens;
}

// Accounting and credential policy are independent: a metered failure can
// still restrict the grant. Neither a late abort nor a local outbox failure
// permits another paid submission.
export async function acceptMeasurements(result, { provider, model, connectionId, apiKey, endpoint, eventId, timestamp, signal, embedding }) {
  const tokens = measurements(result.usage, embedding);
  if (!tokens) return null;
  const aborted = signal?.aborted || result.status === 499;
  const status = aborted ? "aborted" : result.success && !result.jobFailed ? "success" : "error";
  if (status !== "success") result.response.headers.set("x-should-retry", "false");
  try {
    await enqueueRequestUsage({ eventId: eventId ?? randomUUID(), timestamp, provider, model, connectionId, apiKey, endpoint, tokens, status });
    return null;
  } catch {
    log.error(embedding ? "EMBEDDINGS" : "VIDEO", "Durable usage acceptance failed");
    discardAccountResponse(result.response);
    return terminalResponse(503, "Usage accounting could not be accepted", { code: "usage_acceptance_failed" });
  }
}

export async function quotaFallback(result, selected, provider, model) {
  if (result.allowAccountFallback !== true || retryVetoed(result.response)) return false;
  const { shouldFallback } = await markAccountUnavailable(selected.connectionId, result.status, result.error, provider, model,
    ...(selected._healthWriteFence ? [result.resetsAtMs ?? null, null, selected._healthWriteFence]
      : result.resetsAtMs == null ? [] : [result.resetsAtMs]));
  return shouldFallback;
}
