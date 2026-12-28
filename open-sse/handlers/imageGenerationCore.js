import { createErrorResult, formatProviderError, modelRetiredResponse } from "../utils/error.js";
import { isModelRetired } from "../providers/modelLifecycle.js";
import { HTTP_STATUS } from "../config/runtimeConfig.js";
import { refreshWithRetry } from "../services/tokenRefresh.js";
import { isRequestValidationError } from "../services/accountFallback.js";
import { ACCESS_DECISION, providerAccessDetails, refreshAccessDecision } from "../services/providerAccess.js";
import { getExecutor } from "../executors/index.js";
import { getImageAdapter } from "./imageProviders/index.js";
import { imageProviderDenial, parseMediaError, reportedImageUsage, readImageUrl, fetchImageProvider, readImageProviderJson } from "./imageProviders/_base.js";
import { failedImageState, missingImage, validateImageResult } from "./imageProviders/results.js";
import { createAccountTransport, discardAccountResponse, isAccountRoutingFailure } from "../utils/accountTransport.js";
import { createImageDeadline, imageFailureStatus, imageInterruption, waitForImage } from "./imageProviders/lifecycle.js";
import { prepareImageRequest } from "./imageProviders/references.js";
import { IMAGE_MODEL_REJECTION_CODES } from "../config/codexImage.js";
import { IMAGE_OUTPUT_MIME_TYPES } from "../config/mediaConfig.js";
import { detectImageMime } from "../translator/concerns/image.js";

function invalidRequest(message, code) {
  return { ...createErrorResult(HTTP_STATUS.BAD_REQUEST, message, null, { code, noReplay: true }), requestRejected: true, allowAccountFallback: false };
}

function acceptedImageWork(value) {
  if (!value || typeof value !== "object") return false;
  // Even malformed or incomplete counters mean the request cannot be safely
  // resubmitted. They are not necessarily valid counters to enter into usage.
  if (value.usage != null || value.usageMetadata != null || value.usage_metadata != null ||
      value.success === true || value.accepted === true || value.created != null ||
      (typeof value.status === "string" && /^(?:pending|processing|in_progress|in_queue|queued|running|submitted|completed|succeeded|failed|cancelled|canceled)$/i.test(value.status))) return true;
  if ([value.id, value.taskId, value.task_id, value.job_id, value.generation_id, value.polling_url,
    value.status_url, value.response_url, value.image, value.b64_json, value.url].some(field =>
    (typeof field === "string" && field.length > 0) || Number.isSafeInteger(field))) return true;
  return [value.data, value.output, value.images, value.candidates, value.responses].some(items => Array.isArray(items) && items.length > 0);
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
  if (isModelRetired(provider, model, undefined, "image")) {
    const response = modelRetiredResponse();
    response.headers.set("x-should-retry", "false");
    return { success: false, status: response.status, response, error: "The requested model is retired", requestRejected: true, allowAccountFallback: false };
  }
  if (typeof model !== "string" || !model.trim() || model !== model.trim()) return invalidRequest("Missing or invalid model");
  if (["fal-ai", "black-forest-labs", "cloudflare-ai", "huggingface"].includes(provider) &&
      !model.split("/").every(segment => /^[\w@.-]+$/.test(segment) && segment !== "." && segment !== "..")) {
    return invalidRequest("Invalid image model");
  }
  if (body && typeof body === "object" && !Array.isArray(body) && body.prompt == null) return invalidRequest("Missing required field: prompt");
  if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.prompt !== "string" || !body.prompt.trim()) {
    return invalidRequest("prompt must be a nonempty string");
  }
  if (body.n != null && (!Number.isSafeInteger(body.n) || body.n < 1)) return invalidRequest("n must be a positive integer");
  if (body.stream != null && typeof body.stream !== "boolean") return invalidRequest("stream must be a boolean");
  if (body.response_format != null && !["b64_json", "url"].includes(body.response_format)) return invalidRequest("Use b64_json or url for response_format");
  for (const key of ["size", "quality", "style", "output_format", "aspect_ratio", "resolution", "background", "moderation", "input_fidelity"]) {
    if (body[key] != null && typeof body[key] !== "string") return invalidRequest(`${key} must be a string`);
  }
  if (body.output_compression != null && (!Number.isSafeInteger(body.output_compression) || body.output_compression < 0 || body.output_compression > 100)) {
    return invalidRequest("output_compression must be an integer from 0 to 100");
  }
  if (binaryOutput && body.n != null && body.n !== 1) return invalidRequest("Binary image output requires n=1");
  if (binaryOutput && body.output_format && !Object.hasOwn(IMAGE_OUTPUT_MIME_TYPES, body.output_format.toLowerCase())) return invalidRequest("Unsupported binary image format; request JSON output");
  const adapter = getImageAdapter(provider);
  if (!adapter) return invalidRequest("This model does not support image generation", "model_not_supported");
  if (!adapter.stream && (body.stream === true || body.partial_images != null)) {
    return invalidRequest("Progressive image streaming is not supported on this route; request JSON output", "unsupported_parameter");
  }
  if (adapter.singleImage && body.n > 1) return invalidRequest("This image route supports only n=1", "unsupported_parameter");
  if (adapter.responseFormat && body.response_format != null && body.response_format !== adapter.responseFormat) {
    return invalidRequest(`This image route requires response_format=${adapter.responseFormat}`, "unsupported_parameter");
  }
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
    if (!submissionAccepted) {
      const envelopes = [value, value?.data, value?.result, value?.response, value?.error, value?.response?.error];
      // The Fal queue's request_id is a job handle, not just a trace ID.
      submissionAccepted = envelopes.some(acceptedImageWork) ||
        (provider === "fal-ai" && envelopes.some(entry => entry?.request_id != null));
    }
    const usage = reportedImageUsage(value, provider) || reportedImageUsage(value?.result, provider) ||
      reportedImageUsage(value?.data, provider) || reportedImageUsage(value?.error, provider);
    if (!usage) return;
    // Polling may report the charge separately from the token snapshot.
    if (!measured || (usage.total_tokens ?? -1) > (measured.total_tokens ?? -1) ||
        (usage.total_tokens === measured.total_tokens && measured.token_counts_partial && !usage.token_counts_partial)) {
      if (measured?.cost !== undefined && usage.cost === undefined) {
        usage.cost = measured.cost;
        if (measured.cost_in_usd_ticks !== undefined) usage.cost_in_usd_ticks = measured.cost_in_usd_ticks;
      }
      measured = usage;
    } else if (usage.cost !== undefined) {
      measured.cost = usage.cost;
      if (usage.cost_in_usd_ticks !== undefined) measured.cost_in_usd_ticks = usage.cost_in_usd_ticks;
    }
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
  const isModelRejection = (status, diagnostics = {}) => [400, 403, 404, 422].includes(status) &&
    ((provider === "codex" && status === 403) || IMAGE_MODEL_REJECTION_CODES.has(diagnostics.code));
  const rejection = (status, message, explicitlyRejected = true, diagnostics = {}) => {
    const requestRejected = isModelRejection(status, diagnostics) || isRequestValidationError(status, message, diagnostics);
    const allowAccountFallback = !requestRejected && !diagnostics.noReplay && explicitlyRejected && !measured && !submissionAccepted
      && [HTTP_STATUS.UNAUTHORIZED, HTTP_STATUS.FORBIDDEN, HTTP_STATUS.RATE_LIMITED].includes(status);
    const result = createErrorResult(status, message, diagnostics.resetsAtMs, diagnostics);
    if (!allowAccountFallback) result.response.headers.set("x-should-retry", "false");
    if (diagnostics.quotaResetAtMs) {
      result.response.headers.set("X-Quota-Reset-At", String(Math.ceil(diagnostics.quotaResetAtMs / 1000)));
      result.response.headers.append("Access-Control-Expose-Headers", "X-Quota-Reset-At");
    }
    return {
      ...result,
      allowAccountFallback,
      ...(requestRejected ? { requestRejected: true } : {}),
    };
  };
  const fail = error => {
    if (error?.code === "usage_acceptance_failed" || error?.code === "STALE_CONNECTION_WRITE" || error?.code === "image_account_state_failed") {
      return { ...createErrorResult(503, error.message, null, { code: error.code, noReplay: true }), localFailure: true, allowAccountFallback: false };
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
      return { ...createErrorResult(status, "Image provider response timed out", null, { code: "upstream_timeout", noReplay: true }), localFailure: true };
    }
    if (error?.status === 400 && error.retryable === false) return invalidRequest(error.message, error.code);
    if (isAccountRoutingFailure(error) || error?.code === "unsafe_image_provider_route") {
      return { ...createErrorResult(HTTP_STATUS.BAD_GATEWAY, "Configured account proxy unavailable"), localFailure: true };
    }
    if (error?.code === "image_not_returned") {
      return rejection(502, "Image provider did not return a completed image", false, { code: error.code, noReplay: true });
    }
    if (error?.code === "unsafe_image_asset") {
      return { ...createErrorResult(HTTP_STATUS.BAD_GATEWAY, "Remote image download rejected or unavailable"), localFailure: true };
    }
    const upstreamStatus = Number(error?.upstreamStatus ?? error?.status);
    const status = Number.isInteger(upstreamStatus) && upstreamStatus >= 400 && upstreamStatus < 600
      ? upstreamStatus : HTTP_STATUS.BAD_GATEWAY;
    return rejection(status, formatProviderError(error, provider, model, status), error?.allowAccountFallback === true, error);
  };
  const finishBody = async (responseBody, responseHeaders) => {
    observeUsage(responseBody);
    const denied = imageProviderDenial(provider, responseBody, responseHeaders);
    if (denied) {
      await acceptUsage(measured, { status: "error" });
      return rejection(denied.status, denied.message, false, denied);
    }
    let finalBody;
    let binary;
    try {
      clientSignal?.throwIfAborted();
      if (binaryOutput && Buffer.isBuffer(responseBody)) {
        // Raw raster adapters need no base64 round-trip for binary clients.
        const mimeType = responseBody.length >= 12 && detectImageMime(responseBody);
        if (!mimeType) throw missingImage();
        binary = { bytes: responseBody, mimeType };
      } else {
        if (failedImageState(responseBody) || failedImageState(responseBody?.response)) throw missingImage();
        finalBody = adapter.normalize(responseBody, body.prompt);
        const mimeType = validateImageResult(finalBody, {
          native: provider === "codex", responseFormat: body.response_format,
          allowSvg: !binaryOutput && (body.output_format === "svg" || (provider === "recraft" && model.endsWith("_vector"))),
        });
        if (binaryOutput) {
          if (finalBody.data.length !== 1) throw missingImage();
          const image = finalBody.data[0];
          if (image.b64_json) binary = { bytes: Buffer.from(image.b64_json, "base64"), mimeType };
          else {
            const downloaded = await readImageUrl(image.url, clientSignal, transport);
            binary = {
              bytes: Buffer.from(downloaded.base64, "base64"),
              mimeType: downloaded.mimeType,
              extension: downloaded.mimeType.split("/")[1],
            };
          }
        }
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
      if (measured?.total_tokens !== undefined) {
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
    return invalidRequest(error.message || "Invalid image request", error.code);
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
    if (providerResponse.status === 206 || providerResponse.headers.has("content-range")) throw missingImage();
    let parsed;
    if (adapter.parseResponse) {
      parsed = await adapter.parseResponse(providerResponse, {
        provider, headers, log, binaryOutput, streamToClient: streamToClient && !binaryOutput, deferUsage: !streamToClient || binaryOutput, onRequestSuccess,
        onUsage: acceptUsage, onAccessDenied, observeUsage, clientSignal, url, requestBody, model, body, transport,
      });
      if (parsed?.sseResponse) {
        // The image submission is already accepted, even if its first frame fails.
        parsed.sseResponse.headers.set("x-should-retry", "false");
        imageDeadline.ownStream(onImageStream);
        return { success: true, response: parsed.sseResponse };
      }
    } else parsed = await readImageProviderJson(providerResponse, clientSignal);
    return await finishBody(parsed, providerResponse.headers);
  } catch (error) {
    if (!providerResponse?.body?.locked) void providerResponse?.body?.cancel().catch(() => {});
    try { await acceptUsage(measured, { status: imageFailureStatus(clientSignal) }); }
    catch (acceptanceError) { return fail(acceptanceError); }
    return fail(error);
  }
}
