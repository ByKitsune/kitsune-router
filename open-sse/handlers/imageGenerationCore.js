import { createErrorResult, formatProviderError } from "../utils/error.js";
import { HTTP_STATUS } from "../config/runtimeConfig.js";
import { refreshWithRetry } from "../services/tokenRefresh.js";
import { isRequestValidationError } from "../services/accountFallback.js";
import { ACCESS_DECISION, providerAccessDetails, refreshAccessDecision } from "../services/providerAccess.js";
import { getExecutor } from "../executors/index.js";
import { getImageAdapter } from "./imageProviders/index.js";
import { decodeImageBase64, imageProviderDenial, parseMediaError, reportedImageUsage, readImageUrl, fetchImageProvider, readImageProviderJson } from "./imageProviders/_base.js";
import { createAccountTransport, discardAccountResponse, isAccountRoutingFailure } from "../utils/accountTransport.js";
import { createImageDeadline, imageFailureStatus, imageInterruption, waitForImage } from "./imageProviders/lifecycle.js";
import { prepareImageRequest } from "./imageProviders/references.js";
import { IMAGE_MODEL_REJECTION_CODES } from "../config/codexImage.js";
import { IMAGE_OUTPUT_MIME_TYPES } from "../config/mediaConfig.js";

function invalidRequest(message) {
  return { ...createErrorResult(HTTP_STATUS.BAD_REQUEST, message), requestRejected: true, allowAccountFallback: false };
}

function acceptedImageWork(value) {
  if (!value || typeof value !== "object") return false;
  // Even malformed or incomplete counters mean the request cannot be safely
  // resubmitted. They are not necessarily valid counters to enter into usage.
  if (value.usage != null || value.usageMetadata != null || value.usage_metadata != null ||
      value.success === true || value.accepted === true || value.created != null ||
      (typeof value.status === "string" && /^(?:pending|processing|in_progress|queued|running|completed|succeeded)$/i.test(value.status))) return true;
  if ([value.id, value.taskId, value.task_id, value.job_id, value.generation_id, value.polling_url,
    value.status_url, value.response_url, value.image, value.b64_json, value.url].some(field =>
    (typeof field === "string" && field.length > 0) || Number.isSafeInteger(field))) return true;
  return [value.data, value.output, value.images, value.candidates].some(items => Array.isArray(items) && items.length > 0);
}

/**
 * Core image generation orchestrator. Adapters own provider wire formats.
 * @returns {Promise<{success: boolean, response: Response, status?: number, error?: string}>}
 */
export async function handleImageGenerationCore(options) {
  // The gateway owns a deadline across account/model attempts. Standalone
  // engine callers also get a bounded request, including any returned stream.
  if (options.imageDeadline) return runImageAttempt(options);
  const deadline = createImageDeadline(options.clientSignal);
  try {
    const result = await runImageAttempt({ ...options, clientSignal: deadline.signal, executorSignal: options.clientSignal,
      imageDeadline: deadline, standalone: true });
    if (deadline.signal.aborted) {
      discardAccountResponse(result.response);
      deadline.dispose();
      return imageInterruption(deadline.signal);
    }
    result.response = deadline.finish(result.response);
    return result;
  } catch (error) {
    deadline.dispose();
    if (deadline.signal.aborted) return imageInterruption(deadline.signal);
    throw error;
  }
}

async function runImageAttempt({
  body, modelInfo, credentials, log, streamToClient = false, binaryOutput = false,
  onCredentialsRefreshed, onRequestSuccess, onUsage, onImageStream, clientSignal, executorSignal, imageDeadline, standalone,
  proxyOptions = null, googleAccess, checkAdmission, onAccessDenied,
}) {
  const { provider, model } = modelInfo;
  const cancelled = () => imageInterruption(clientSignal);
  if (clientSignal?.aborted) return cancelled();
  if (body && typeof body === "object" && !Array.isArray(body) && body.prompt == null) return invalidRequest("Missing required field: prompt");
  if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.prompt !== "string" || !body.prompt.trim()) {
    return invalidRequest("prompt must be a nonempty string");
  }
  if (body.n != null && (!Number.isSafeInteger(body.n) || body.n < 1)) return invalidRequest("n must be a positive integer");
  if (body.output_format != null && typeof body.output_format !== "string") return invalidRequest("output_format must be a string");
  if (binaryOutput && body.n != null && body.n !== 1) return invalidRequest("Binary image output requires n=1");
  if (binaryOutput && body.output_format && !Object.hasOwn(IMAGE_OUTPUT_MIME_TYPES, body.output_format.toLowerCase())) return invalidRequest("Unsupported binary image format; request JSON output");
  const adapter = getImageAdapter(provider);
  if (!adapter) return invalidRequest(`Provider '${provider}' does not support image generation`);
  try { body = prepareImageRequest(body, provider, model); }
  catch (error) { return invalidRequest(error.message); }
  const transport = createAccountTransport(credentials, { signal: clientSignal, proxyOptions });
  // Reference fetches or encoding a multipart edit can outlive the selection.
  // A stop applies to new submissions, not to reads of an already accepted job.
  const recheck = checkAdmission && (async () => {
    if (!await waitForImage(checkAdmission(), clientSignal)) {
      throw Object.assign(new Error("The selected connection changed before dispatch"), { code: "STALE_CONNECTION_WRITE" });
    }
    clientSignal?.throwIfAborted();
  });

  let measured = null;
  let submissionAccepted = false;
  let accepted;
  const observeUsage = value => {
    // Some asynchronous APIs can return a job alongside an error. Once an
    // identifier or polling route exists, submitting on another account may
    // create a second billable job even if token usage is not reported.
    if (!submissionAccepted && [value, value?.data, value?.result, value?.response, value?.error, value?.response?.error].some(acceptedImageWork)) {
      submissionAccepted = true;
    }
    const usage = reportedImageUsage(value) || reportedImageUsage(value?.result) || reportedImageUsage(value?.error);
    if (usage && (!measured || usage.total_tokens >= measured.total_tokens)) measured = usage;
  };
  const acceptUsage = (usage = measured, terminal = {}) => {
    if (!usage || !onUsage) return Promise.resolve();
    if (!accepted) {
      accepted = Promise.resolve().then(() => onUsage(structuredClone(usage), {
        status: clientSignal.aborted ? imageFailureStatus(clientSignal) : terminal.status || "success",
      })).catch(() => {
        throw Object.assign(new Error("Usage accounting could not be accepted"), { code: "usage_acceptance_failed" });
      });
      accepted.catch(() => {});
    }
    // The app observes acceptance even after cancellation. A standalone caller
    // must not be held by a callback that never completes.
    return standalone ? waitForImage(accepted, clientSignal) : accepted;
  };
  const isModelRejection = (status, diagnostics = {}) => provider === "codex" &&
    ([400, 403, 404, 422].includes(status) && (status === 403 || IMAGE_MODEL_REJECTION_CODES.has(diagnostics.code)));
  const rejection = (status, message, explicitlyRejected = true, diagnostics = {}) => {
    const requestRejected = isModelRejection(status, diagnostics) || isRequestValidationError(status, message, diagnostics);
    const result = createErrorResult(status, message, diagnostics.resetsAtMs, diagnostics);
    if (diagnostics.quotaResetAtMs) {
      result.response.headers.set("X-Quota-Reset-At", String(Math.ceil(diagnostics.quotaResetAtMs / 1000)));
      result.response.headers.append("Access-Control-Expose-Headers", "X-Quota-Reset-At");
    }
    return {
      ...result,
      allowAccountFallback: !requestRejected && !diagnostics.noReplay && explicitlyRejected && !measured && !submissionAccepted
        && [HTTP_STATUS.UNAUTHORIZED, HTTP_STATUS.FORBIDDEN, HTTP_STATUS.RATE_LIMITED].includes(status),
      ...(requestRejected ? { requestRejected: true } : {}),
    };
  };
  const fail = error => {
    if (error?.code === "usage_acceptance_failed" || error?.code === "STALE_CONNECTION_WRITE") {
      return { ...createErrorResult(503, error.message, null, { code: error.code }), localFailure: true };
    }
    if (clientSignal?.aborted) return cancelled();
    if (provider === "antigravity" && error?.code === "google_image_access_failed") {
      const denied = providerAccessDetails(error[ACCESS_DECISION], provider);
      const result = createErrorResult(error.status, denied?.message || error.message, error.resetsAtMs, denied || { code: error.code });
      result.response.headers.set("x-should-retry", "false");
      return { ...result, localFailure: true, allowAccountFallback: false };
    }
    if (error?.name === "TimeoutError") {
      const status = standalone ? HTTP_STATUS.REQUEST_TIMEOUT : HTTP_STATUS.GATEWAY_TIMEOUT;
      return { ...createErrorResult(status, "Image provider response timed out", null, { code: "upstream_timeout" }), localFailure: true };
    }
    if (error?.status === 400 && error.retryable === false) return invalidRequest(error.message);
    if (isAccountRoutingFailure(error) || error?.code === "unsafe_image_provider_route") {
      return { ...createErrorResult(HTTP_STATUS.BAD_GATEWAY, "Configured account proxy unavailable"), localFailure: true };
    }
    if (error?.code === "unsafe_image_asset") {
      return { ...createErrorResult(HTTP_STATUS.BAD_GATEWAY, "Remote image download rejected or unavailable"), localFailure: true };
    }
    const upstreamStatus = Number(error?.upstreamStatus ?? error?.status);
    const status = Number.isInteger(upstreamStatus) && upstreamStatus >= 400 && upstreamStatus < 600
      ? upstreamStatus : HTTP_STATUS.BAD_GATEWAY;
    return rejection(status, formatProviderError(error, provider, model, status), error?.allowAccountFallback === true, error);
  };
  const finishBody = async responseBody => {
    observeUsage(responseBody);
    const denied = imageProviderDenial(provider, responseBody);
    if (denied) {
      await acceptUsage(measured, { status: "error" });
      return rejection(denied.status, denied.message, false, denied);
    }
    let finalBody;
    let binary;
    try {
      clientSignal?.throwIfAborted();
      const normalized = adapter.normalize(responseBody, body.prompt);
      finalBody = Array.isArray(normalized?.data) ? normalized : responseBody;
      if (responseBody?.error || responseBody?.success === false || !Array.isArray(finalBody?.data) ||
          !finalBody.data.length || finalBody.data.some(image =>
            !image || !(typeof image.b64_json === "string" && image.b64_json.trim() || typeof image.url === "string" && image.url.trim()))) {
        throw Object.assign(new Error("Image provider did not return a completed image"), { code: "image_not_returned" });
      }
      if (binaryOutput && finalBody.data.length !== 1) throw new Error("Image provider returned multiple images for a binary response");
      if (binaryOutput) {
        const image = finalBody.data[0];
        if (image.b64_json) binary = decodeImageBase64(image.b64_json);
        else if (image.url) {
          const downloaded = await readImageUrl(image.url, clientSignal, transport);
          binary = {
            bytes: Buffer.from(downloaded.base64, "base64"),
            mimeType: downloaded.mimeType,
            extension: downloaded.mimeType.split("/")[1],
          };
        }
        if (!binary) throw new Error("Image provider did not return a supported binary image");
      }
      clientSignal?.throwIfAborted();
    } catch (error) {
      await acceptUsage(measured, { status: imageFailureStatus(clientSignal) });
      throw error;
    }
    imageDeadline.check();
    await acceptUsage();
    imageDeadline.check();
    const markSuccess = async () => {
      if (onRequestSuccess) await waitForImage(onRequestSuccess(), clientSignal);
      clientSignal?.throwIfAborted();
    };
    if (binary) {
      await markSuccess();
      const extension = binary.extension || (binary.mimeType === "image/jpeg" ? "jpg" : binary.mimeType.split("/")[1]);
      const headers = {
        "Content-Type": binary.mimeType,
        "Content-Disposition": `inline; filename="image.${extension}"`,
        "Access-Control-Allow-Origin": "*",
      };
      if (provider === "codex" && measured) {
        const usageHeaders = {
          ...(measured.prompt_tokens !== undefined && { "X-Usage-Prompt-Tokens": String(measured.prompt_tokens) }),
          ...(measured.completion_tokens !== undefined && { "X-Usage-Completion-Tokens": String(measured.completion_tokens) }),
          "X-Usage-Total-Tokens": String(measured.total_tokens),
        };
        Object.assign(headers, usageHeaders, { "Access-Control-Expose-Headers": Object.keys(usageHeaders).join(", ") });
      }
      return { success: true, response: new Response(binary.bytes, { headers }) };
    }
    await markSuccess();
    return { success: true, response: new Response(JSON.stringify(finalBody), {
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
    }) };
  };

  if (adapter.useExecutor && adapter.executeViaExecutor) {
    try {
      const responseBody = await adapter.executeViaExecutor(model, body, credentials, log, {
        clientSignal, executorSignal, observeUsage, transport, googleAccess, imageDeadline, recheck,
      });
      return await finishBody(responseBody);
    } catch (error) {
      try { await acceptUsage(measured, { status: imageFailureStatus(clientSignal) }); }
      catch (acceptanceError) { return fail(acceptanceError); }
      return fail(error);
    }
  }

  let url, headers, requestBody;
  try {
    url = adapter.buildUrl(model, credentials, body);
    requestBody = await waitForImage(adapter.buildBody(model, body, { clientSignal, transport }), clientSignal);
    headers = adapter.buildHeaders(credentials, requestBody, model, body);
    clientSignal?.throwIfAborted();
  } catch (error) {
    if (clientSignal?.aborted) return cancelled();
    if (isAccountRoutingFailure(error)) return fail(error);
    return invalidRequest(error.message || "Invalid image request");
  }

  const fetchAttempt = async () => {
    clientSignal.throwIfAborted();
    let payload;
    if (requestBody instanceof FormData) {
      // Encode with the same runtime that created the form. Dispatcher-backed
      // fetch and relays may use a different FormData implementation.
      const encoded = new Response(requestBody);
      headers["Content-Type"] = encoded.headers.get("content-type");
      payload = Buffer.from(await encoded.arrayBuffer());
    } else payload = typeof requestBody === "string" ? requestBody : JSON.stringify(requestBody);
    if (recheck) await recheck();
    imageDeadline.check();
    return fetchImageProvider(transport, url, { method: "POST", headers, body: payload, signal: clientSignal });
  };
  const parseError = response => parseMediaError(response, observeUsage, clientSignal, provider);
  let providerResponse;
  try {
    providerResponse = await fetchAttempt();
    if (clientSignal?.aborted) {
      void providerResponse.body?.cancel().catch(() => {});
      return cancelled();
    }
    const executor = getExecutor(provider);
    if (!executor?.noAuth && !adapter.noAuth && [HTTP_STATUS.UNAUTHORIZED, HTTP_STATUS.FORBIDDEN].includes(providerResponse.status)) {
      const diagnostics = await parseError(providerResponse);
      if (isModelRejection(diagnostics.statusCode, diagnostics) ||
          isRequestValidationError(diagnostics.statusCode, diagnostics.message, diagnostics)) {
        await acceptUsage(measured, { status: "error" });
        return rejection(diagnostics.statusCode, diagnostics.message, diagnostics.rejected, diagnostics);
      }
      if (measured || submissionAccepted || !diagnostics.rejected || diagnostics.noReplay) {
        await acceptUsage(measured, { status: "error" });
        return rejection(diagnostics.statusCode, formatProviderError(new Error(diagnostics.message), provider, model, diagnostics.statusCode), diagnostics.rejected, diagnostics);
      }
      clientSignal?.throwIfAborted();
      const refreshable = typeof executor.canRefreshCredentials === "function"
        ? executor.canRefreshCredentials(credentials)
        : true;
      if (!refreshable) return rejection(diagnostics.statusCode, formatProviderError(new Error(diagnostics.message), provider, model, diagnostics.statusCode), diagnostics.rejected, diagnostics);
      const newCredentials = await waitForImage(refreshWithRetry(
        async () => {
          if (recheck) await recheck();
          return executor.refreshCredentials(credentials, log, transport.proxyOptions, clientSignal);
        }, 3, log, clientSignal,
      ), clientSignal);
      const denied = refreshAccessDecision(provider, newCredentials);
      if (denied) return rejection(denied.status, denied.message, false, denied);
      if (newCredentials?.accessToken || newCredentials?.apiKey) {
        if (onCredentialsRefreshed) await waitForImage(onCredentialsRefreshed(newCredentials), clientSignal);
        clientSignal.throwIfAborted();
        // Reuse the validated references. Only credentials, headers and the
        // account-specific URL can change during the authorized resend.
        credentials = { ...credentials, ...newCredentials,
          providerSpecificData: { ...credentials.providerSpecificData, ...newCredentials.providerSpecificData } };
        headers = adapter.buildHeaders(credentials, requestBody, model, body);
        url = adapter.buildUrl(model, credentials, body);
        providerResponse = await fetchAttempt();
      } else return rejection(diagnostics.statusCode, formatProviderError(new Error(diagnostics.message), provider, model, diagnostics.statusCode), diagnostics.rejected, diagnostics);
    }
    if (!providerResponse.ok) {
      const diagnostics = await parseError(providerResponse);
      const { statusCode, message, rejected } = diagnostics;
      await acceptUsage(measured, { status: imageFailureStatus(clientSignal) });
      if (clientSignal?.aborted) return cancelled();
      return rejection(statusCode, formatProviderError(new Error(message), provider, model, statusCode), rejected, diagnostics);
    }
    // A successful submit is accepted before body parsing/polling starts.
    // A later error cannot authorize another image-generation POST.
    submissionAccepted = true;
    let parsed;
    if (adapter.parseResponse) {
      parsed = await adapter.parseResponse(providerResponse, {
        headers, log, streamToClient: streamToClient && !binaryOutput, deferUsage: !streamToClient || binaryOutput, onRequestSuccess,
        onUsage: acceptUsage, onAccessDenied, observeUsage, clientSignal, url, requestBody, model, body, transport,
      });
      if (parsed?.sseResponse) {
        // The image submission is already accepted, even if its first frame fails.
        parsed.sseResponse.headers.set("x-should-retry", "false");
        imageDeadline.ownStream(onImageStream);
        return { success: true, response: parsed.sseResponse };
      }
    } else parsed = await readImageProviderJson(providerResponse, clientSignal);
    return await finishBody(parsed);
  } catch (error) {
    if (!providerResponse?.body?.locked) void providerResponse?.body?.cancel().catch(() => {});
    try { await acceptUsage(measured, { status: imageFailureStatus(clientSignal) }); }
    catch (acceptanceError) { return fail(acceptanceError); }
    return fail(error);
  }
}
