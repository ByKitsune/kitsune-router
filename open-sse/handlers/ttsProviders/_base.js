// Shared TTS helpers
import { AudioProviderError, audioRejection, createAudioTransport, observeAudioDocument } from "../audioTransport.js";
import { FETCH_CONNECT_TIMEOUT_MS } from "../../config/runtimeConfig.js";
import { AUDIO_RESPONSE_BODY_TIMEOUT_MS, MAX_BUFFERED_TTS_BYTES, MEDIA_ERROR_BODY_TIMEOUT_MS, OPENAI_SPEECH_MIME_TYPES } from "../../config/mediaConfig.js";
import { completeErrorFraming, MAX_UPSTREAM_ERROR_BYTES } from "../../utils/error.js";
import { MediaBodyError, mediaBodyChunks, readMediaBody } from "../../utils/mediaBody.js";

export function discardTtsBody(response, reason) {
  try { void response?.body?.cancel(reason).catch(() => {}); } catch {}
}

export function getTtsTransport(credentials, options = {}) {
  return typeof options.fetch === "function" ? options : createAudioTransport(credentials, options, "TTS");
}

function ttsBodyLimits(response, signal) {
  return response.ok === false
    ? { signal, maxBytes: MAX_UPSTREAM_ERROR_BYTES, timeoutMs: MEDIA_ERROR_BODY_TIMEOUT_MS }
    : { signal, maxBytes: MAX_BUFFERED_TTS_BYTES, timeoutMs: AUDIO_RESPONSE_BODY_TIMEOUT_MS };
}

export function ttsBodyChunks(response, signal) {
  return mediaBodyChunks(response, ttsBodyLimits(response, signal));
}

export async function readTtsBuffer(response, signal) {
  return readMediaBody(response, ttsBodyLimits(response, signal));
}

export async function readTtsText(response, signal) {
  if (!response.body?.getReader && typeof response.text === "function") {
    const text = await response.text(); signal?.throwIfAborted(); return text;
  }
  return (await readTtsBuffer(response, signal)).toString("utf8");
}

export async function readTtsJson(response, signal, audio) {
  if (!response.body?.getReader && typeof response.json === "function") {
    const json = await response.json(); signal?.throwIfAborted(); return json;
  }
  const bytes = await readTtsBuffer(response, signal);
  if (!completeErrorFraming(response, bytes.length)) throw new MediaBodyError("invalid_media_body", "Incomplete speech provider response");
  const data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  return audio ? observeAudioDocument(data, audio) : data;
}

export async function streamingTtsAudio(response, format, signal, minBytes = 0, contentType = `audio/${format}`) {
  if (!response.body?.getReader) return null;
  const reader = response.body.getReader();
  let finished = false, output;
  let completeAudio;
  const audioCompleted = new Promise(resolve => { completeAudio = resolve; });
  const prefix = [];
  const length = response.headers.get("content-encoding") ? null : response.headers.get("content-length");
  let received = 0;
  let consumerDeadline;
  const finish = (cancel = false, reason) => {
    if (finished) return;
    finished = true;
    clearTimeout(consumerDeadline);
    completeAudio(!cancel);
    signal?.removeEventListener("abort", onAbort);
    if (cancel) { try { void reader.cancel(reason).catch(() => {}); } catch {} }
    reader.releaseLock();
  };
  const onAbort = () => {
    finish(true, signal.reason);
    output?.error(signal.reason);
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  const read = async () => {
    let timer;
    try {
      const stalled = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new MediaBodyError("media_body_timeout", "TTS audio stream stalled")), FETCH_CONNECT_TIMEOUT_MS);
        timer.unref?.();
      });
      const chunk = await Promise.race([reader.read(), stalled]);
      if (length !== null) {
        received += chunk.value?.byteLength || 0;
        if (received > Number(length) || (chunk.done && received !== Number(length))) {
          throw new MediaBodyError("invalid_media_body", "Incomplete TTS audio stream");
        }
      }
      return chunk;
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    signal?.throwIfAborted();
    let bytes = 0;
    while (bytes < minBytes) {
      const { done, value } = await read();
      signal?.throwIfAborted();
      if (done) throw new MediaBodyError("invalid_media_body", "Upstream returned empty or incomplete audio");
      if (!value.byteLength) continue;
      prefix.push(value);
      bytes += value.byteLength;
    }
  } catch (error) {
    finish(true, error);
    if (error instanceof MediaBodyError) throw error;
    signal?.throwIfAborted();
    throw new MediaBodyError("invalid_media_body", "Incomplete TTS audio stream");
  }
  const waitForConsumer = () => {
    consumerDeadline = setTimeout(() => {
      if (finished) return;
      const error = new MediaBodyError("media_body_timeout", "TTS consumer stopped reading");
      finish(true, error);
      output.error(error);
    }, AUDIO_RESPONSE_BODY_TIMEOUT_MS);
    consumerDeadline.unref?.();
  };
  const body = new ReadableStream({
    start(controller) {
      output = controller;
      if (signal?.aborted) onAbort();
      else waitForConsumer();
    },
    async pull(controller) {
      clearTimeout(consumerDeadline);
      try {
        if (prefix.length) { controller.enqueue(prefix.shift()); waitForConsumer(); return; }
        const { done, value } = await read();
        if (finished) return;
        signal?.throwIfAborted();
        if (done) { finish(); controller.close(); }
        else { controller.enqueue(value); waitForConsumer(); }
      } catch (error) {
        if (finished) return;
        finish(true, error);
        controller.error(error instanceof MediaBodyError ? error :
          new MediaBodyError("invalid_media_body", "Incomplete TTS audio stream"));
      }
    },
    cancel(reason) { finish(true, reason); },
  }, { highWaterMark: 0 });
  const headers = { "Content-Type": contentType, "Access-Control-Allow-Origin": "*", "x-should-retry": "false" };
  if (length) headers["Content-Length"] = length;
  return { success: true, response: new Response(body, { headers }), audioCompleted };
}

export const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36";

const AUDIO_FORMATS = new Map([
  ...Object.entries(OPENAI_SPEECH_MIME_TYPES).map(([format, type]) => [type, format]),
  ["audio/mp3", "mp3"], ["audio/x-mpeg", "mp3"], ["audio/x-wav", "wav"], ["audio/wave", "wav"],
  ["audio/vnd.wave", "wav"], ["audio/l16", "pcm"], ["audio/x-flac", "flac"], ["audio/x-aac", "aac"],
  ["audio/ogg", "opus"], ["application/ogg", "opus"],
]);

// JSON is a gateway envelope, not a native audio encoding. A declared
// incompatible type is a failed provider response, never relabeled bytes.
export async function responseToBase64(res, defaultFormat = "mp3", signal, responseFormat, minimum = 100, audio) {
  const type = res.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (type === "application/json" || type?.endsWith("+json")) return audioRejection(res, "Speech", { signal, audio });
  const binary = !type || type === "application/octet-stream" || type === "binary/octet-stream";
  const format = binary ? defaultFormat : AUDIO_FORMATS.get(type);
  if (!format || (responseFormat && responseFormat !== "json" && format !== responseFormat)) {
    discardTtsBody(res);
    throw new MediaBodyError("invalid_media_body", "Unexpected audio response format");
  }
  if (responseFormat && responseFormat !== "json") {
    const contentType = binary ? OPENAI_SPEECH_MIME_TYPES[format] : res.headers.get("content-type");
    const streaming = await streamingTtsAudio(res, format, signal, minimum, contentType);
    if (streaming) return streaming;
  }
  const buf = await readTtsBuffer(res, signal);
  const length = res.headers.get("content-length");
  if (buf.byteLength < minimum || (length && !res.headers.has("content-encoding") && buf.length !== Number(length))) {
    throw new MediaBodyError("invalid_media_body", "Upstream returned empty or incomplete audio");
  }
  return { base64: buf.toString("base64"), format };
}

export async function throwUpstreamError(res, signal, audio) {
  throw new AudioProviderError(await audioRejection(res, "Speech", { signal, audio }));
}

// Parse `model` string as "modelId/voiceId" — match against known model list (longest prefix wins)
export function parseModelVoice(model, defaultModel = "", defaultVoice = "", knownModels = []) {
  if (!model) return { modelId: defaultModel, voiceId: defaultVoice };
  const known = knownModels.map((m) => m.id || m).filter(Boolean).sort((a, b) => b.length - a.length);
  for (const id of known) {
    if (model === id) return { modelId: id, voiceId: defaultVoice };
    if (model.startsWith(`${id}/`)) return { modelId: id, voiceId: model.slice(id.length + 1) };
  }
  const idx = model.lastIndexOf("/");
  if (idx > 0) return { modelId: model.slice(0, idx), voiceId: model.slice(idx + 1) };
  return { modelId: defaultModel || model, voiceId: defaultVoice || model };
}
