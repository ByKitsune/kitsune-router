import { randomUUID } from "node:crypto";
import { enqueueRequestUsage } from "@/lib/usageDb.js";
import { retryVetoed } from "open-sse/config/accountTransport.js";
import { createAudioUsage } from "open-sse/handlers/audioUsage.js";
import { ACCESS_DECISION } from "open-sse/services/providerAccess.js";
import { discardAccountResponse } from "open-sse/utils/accountTransport.js";
import { createErrorResult } from "open-sse/utils/error.js";
import { revalidateAccountAdmission } from "../services/auth.js";
import { recordProviderAccessFailure } from "../services/providerAccessState.js";
import * as log from "../utils/logger.js";

// A file transcript owns its reader until the native terminal event. For a
// binary speech response any usage is already authoritative in the headers,
// even if playback is subsequently cancelled or the stream breaks.
export async function runAudioAttempt(kind, { provider, model, credentials, apiKey, signal }, dispatch) {
  const audio = createAudioUsage(provider, kind);
  const fence = credentials?._healthWriteFence ?? credentials?._writeFence;
  const eventId = randomUUID();
  const timestamp = new Date().toISOString();
  if (credentials?._healthWriteFence) {
    audio.revalidate = () => revalidateAccountAdmission(credentials, credentials, model);
  }
  let completion;
  async function complete(status, diagnostics) {
    const reason = diagnostics?.[ACCESS_DECISION];
    if (reason && fence && !signal?.aborted) {
      await recordProviderAccessFailure(credentials.connectionId, reason, fence);
    }
    const tokens = audio.snapshot();
    if (!tokens) return;
    try {
      await enqueueRequestUsage({
        eventId, timestamp, provider, model: audio.model ?? model, connectionId: credentials?.connectionId, apiKey,
        endpoint: kind === "STT" ? "/v1/audio/transcriptions" : "/v1/audio/speech",
        tokens, status: signal?.aborted ? "aborted" : status,
      });
    } catch {
      log.error(kind, "Durable usage acceptance failed");
      throw Object.assign(new Error("Usage accounting could not be accepted"), { code: "usage_acceptance_failed" });
    }
  }
  audio.complete = (status, diagnostics) => completion ??= complete(status, diagnostics);
  const result = await dispatch(audio);
  if (result.transcriptCompleted) return result;
  try {
    await audio.complete(result.success ? "success" : result.status === 499 ? "aborted" : "error", result.diagnostics);
  } catch (error) {
    if (error?.code !== "usage_acceptance_failed") throw error;
    discardAccountResponse(result.response);
    return { ...createErrorResult(503, error.message, null, { code: error.code, noReplay: true }), localFailure: true };
  }
  if (!result.success && (audio.incurred || result.diagnostics?.noReplay || retryVetoed(result.response))) {
    result.response.headers.set("x-should-retry", "false");
    result.localFailure = true;
  }
  return result;
}
