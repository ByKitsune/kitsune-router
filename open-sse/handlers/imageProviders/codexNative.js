import { decodeImageBase64, imageProviderDenial, readImageProviderJson, reportedImageUsage } from "./_base.js";
import { imageReferences, nativeEditBody } from "./references.js";
import { imageFailureStatus } from "./lifecycle.js";
import { CODEX_IMAGES_BASE_URL, CODEX_IMAGE_DEFAULT_MODEL, CODEX_IMAGE_NATIVE_MODEL, CODEX_IMAGE_LEGACY_MODEL,
  CODEX_IMAGE_MAX_COUNT, CODEX_IMAGE_MAX_REFERENCES, CODEX_IMAGE_FORMATS, CODEX_IMAGE_QUALITIES, CODEX_IMAGE_BACKGROUNDS } from "../../config/codexImage.js";
import { parseUpstreamErrorBody } from "../../utils/error.js";
import { sanitizeClientError } from "../../utils/clientErrors.js";
import { ACCESS_DECISION } from "../../services/providerAccess.js";

export function codexImagesUrl(body = {}) {
  return `${CODEX_IMAGES_BASE_URL}/${imageReferences(body, CODEX_IMAGE_MAX_REFERENCES).length ? "edits" : "generations"}`;
}

export function buildCodexImageBody(model, body, { clientSignal, transport } = {}) {
  const nativeModel = CODEX_IMAGE_NATIVE_MODEL.test(model) ? model
    : CODEX_IMAGE_LEGACY_MODEL.test(model) ? CODEX_IMAGE_DEFAULT_MODEL : null;
  if (!nativeModel) throw new Error("Use a native gpt-image model or an existing Codex image alias");
  if (typeof body.prompt !== "string" || !body.prompt.trim()) throw new Error("prompt must be a nonempty string");
  if (body.n != null && (!Number.isInteger(body.n) || body.n < 1 || body.n > CODEX_IMAGE_MAX_COUNT)) throw new Error("n must be an integer between 1 and 10");
  for (const control of ["frame_count", "frame_duration_ms"]) {
    if (body[control] != null) throw new Error(`Unsupported Codex image control: ${control}`);
  }
  const request = { model: nativeModel, prompt: body.prompt, n: body.n ?? 1 };
  for (const [key, values] of [["quality", CODEX_IMAGE_QUALITIES], ["background", CODEX_IMAGE_BACKGROUNDS], ["output_format", CODEX_IMAGE_FORMATS]]) {
    if (body[key] == null || body[key] === "") continue;
    if (!values.has(body[key])) throw new Error(`Unsupported image ${key}`);
    request[key] = body[key];
  }
  if (body.size != null && body.size !== "") {
    if (typeof body.size !== "string" || !/^(?:auto|[1-9]\d{1,4}x[1-9]\d{1,4})$/.test(body.size)) throw new Error("Invalid image size");
    request.size = body.size;
  }
  return nativeEditBody(request, body, { clientSignal, transport }, CODEX_IMAGE_MAX_REFERENCES);
}

async function readNative(response, options) {
  const value = await readImageProviderJson(response, options.clientSignal);
  options.observeUsage?.(value);
  const usage = options.deferUsage ? null : reportedImageUsage(value);
  try {
    const denied = imageProviderDenial("codex", value);
    if (denied) {
      if (options.streamToClient && denied[ACCESS_DECISION] && !options.clientSignal?.aborted) await options.onAccessDenied?.(denied[ACCESS_DECISION]);
      throw Object.assign(new Error(denied.message), denied);
    }
    const upstreamError = value.error ?? value.response?.error;
    if (upstreamError) {
      const diagnostic = parseUpstreamErrorBody(response, JSON.stringify({ error: upstreamError }));
      throw Object.assign(new Error(diagnostic.message || "Codex image generation failed"), { ...diagnostic, upstreamStatus: 502 });
    }
    if (value.success === false || !Number.isSafeInteger(value.created) || value.created < 0 || !Array.isArray(value.data) || !value.data.length ||
      value.data.some(image => !image || !decodeImageBase64(image.b64_json))) {
      throw Object.assign(new Error("Codex Images API did not return a completed image"), { code: "image_not_returned" });
    }
  } catch (error) {
    if (usage) await options.onUsage?.(usage, { status: imageFailureStatus(options.clientSignal) });
    throw error;
  }
  if (usage) await options.onUsage?.(usage);
  options.clientSignal?.throwIfAborted();
  return value;
}

export function codexImageErrorFrame(error) {
  const source = error?.name === "TimeoutError"
    ? { message: "Image provider response timed out", code: "upstream_timeout" } : error;
  const { message, code, type } = sanitizeClientError(source, { status: error?.status || 502, providerIds: ["codex"] });
  return `event: error\ndata: ${JSON.stringify({ message, code, type })}\n\n`;
}

export async function parseNativeCodexImage(response, options) {
  if (!options.streamToClient) return readNative(response, options);
  const controller = new AbortController();
  const signal = options.clientSignal ? AbortSignal.any([options.clientSignal, controller.signal]) : controller.signal;
  let cancelled = false;
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async pull(destination) {
      try {
        const value = await readNative(response, { ...options, clientSignal: signal });
        if (cancelled) return;
        await options.onRequestSuccess?.();
        signal.throwIfAborted();
        destination.enqueue(encoder.encode(`event: done\ndata: ${JSON.stringify(value)}\n\n`));
        destination.close();
      } catch (error) {
        if (cancelled) return;
        if (signal.aborted) destination.error(signal.reason);
        else {
          destination.enqueue(encoder.encode(codexImageErrorFrame(error)));
          destination.close();
        }
      }
    },
    cancel(reason) {
      cancelled = true;
      controller.abort(reason);
      if (!response.body?.locked) { try { void response.body?.cancel(reason).catch(() => {}); } catch {} }
    },
  }, { highWaterMark: 0 });
  return { sseResponse: new Response(stream, { headers: {
    "Content-Type": "text/event-stream", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no", "Access-Control-Allow-Origin": "*",
  } }) };
}
