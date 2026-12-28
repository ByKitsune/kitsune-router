import { Buffer } from "node:buffer";
import { FormData as MultipartFormData, Request as MultipartRequest } from "undici/index.js";
import { completeErrorFraming, createErrorResult } from "../utils/error.js";
import { HTTP_STATUS } from "../config/runtimeConfig.js";
import { getDeclaredUpstreamModelId } from "../providers/identity.js";
import REGISTRY from "../providers/registry/index.js";
import { KITSUNE_API_USER_AGENT, openAIKeyMediaHeaders } from "../config/clientVersions.js";
import { discardAccountResponse, isAccountRoutingFailure } from "../utils/accountTransport.js";
import { AUDIO_RESPONSE_BODY_TIMEOUT_MS, MAX_TRANSCRIPTION_RESPONSE_BYTES } from "../config/mediaConfig.js";
import { MediaBodyError, readMediaBody } from "../utils/mediaBody.js";
import { AudioProviderError, audioRejection, audioTerminal, createAudioTransport, observeAudioDocument } from "./audioTransport.js";
import { createAudioUsage } from "./audioUsage.js";
import { transcriptionParameters } from "./sttCore/parameters.js";
import {
  deepgramTranscript, geminiTranscript, huggingFaceTranscript, invalidTranscript, plainTranscript,
  scribeTranscript, transcriptResponse, validDiarizedSegment, validTimedText,
} from "./sttCore/transcripts.js";
import { streamTranscript } from "./sttCore/stream.js";

// Build auth headers from sttConfig + token
function buildAuthHeaders(cfg, token) {
  if (!token) return {};
  switch (cfg.authHeader) {
    case "authorization": return { Authorization: token };
    case "bearer":     return { "Authorization": `Bearer ${token}` };
    case "token":      return { "Authorization": `Token ${token}` };
    case "x-api-key":  return { "x-api-key": token };
    case "xi-api-key": return { "xi-api-key": token };
    case "key":        return { "Authorization": `Key ${token}` };
    default:           return { "Authorization": `Bearer ${token}` };
  }
}

function multipartOptions(url, form, headers) {
  // FormData brands differ between Node, Next and the package's Undici copy.
  // Encode with a matching pair, then send ordinary bytes through the existing
  // fetch/proxy transport. Each account attempt owns a fresh readable body.
  const request = new MultipartRequest(url, { method: "POST", headers, body: form });
  return { method: "POST", headers: request.headers, body: request.body, duplex: "half" };
}

// Map browser file MIME / ext → audio MIME for binary formats (deepgram/HF)
function resolveAudioContentType(file) {
  const t = (file.type || "").toLowerCase();
  if (t.startsWith("audio/")) return t;
  const name = typeof file.name === "string" ? file.name.toLowerCase() : "";
  const ext = name.includes(".") ? name.split(".").pop() : "";
  const map = { mp3: "audio/mpeg", mp4: "audio/mp4", m4a: "audio/mp4", wav: "audio/wav", ogg: "audio/ogg", flac: "audio/flac", webm: "audio/webm", aac: "audio/aac", opus: "audio/opus" };
  return map[ext] || "application/octet-stream";
}

async function readTranscriptText(response, signal) {
  const body = await readMediaBody(response, {
    signal, maxBytes: MAX_TRANSCRIPTION_RESPONSE_BYTES, timeoutMs: AUDIO_RESPONSE_BODY_TIMEOUT_MS,
  });
  if (!completeErrorFraming(response, body.length)) throw invalidTranscript();
  try { return new TextDecoder("utf-8", { fatal: true }).decode(body); }
  catch { throw invalidTranscript(); }
}

async function readTranscriptJson(response, transport, jobId) {
  const text = await readTranscriptText(response, transport.signal);
  let value;
  try { value = JSON.parse(text); } catch { throw invalidTranscript(); }
  if (!value || typeof value !== "object" || Array.isArray(value) || (jobId && value.id != null && value.id !== jobId)) {
    throw invalidTranscript();
  }
  return observeAudioDocument(value, transport.audio);
}

// Deepgram: raw binary POST + model query param
async function transcribeDeepgram(cfg, model, token, params, transport) {
  const { fields, file, format } = params;
  const url = new URL(cfg.baseUrl);
  url.searchParams.set("model", model);
  url.searchParams.set("smart_format", fields.smart_format ?? "true");
  url.searchParams.set("punctuate", fields.punctuate ?? "true");
  if (fields.language && fields.language !== "auto") url.searchParams.set("language", fields.language);
  else if (!fields.detect_language) url.searchParams.set("detect_language", "true");
  for (const name of ["detect_language", "language_hint"]) {
    for (const value of fields[name] ?? []) url.searchParams.append(name, value);
  }
  // A version selector enables diarization by itself. Deepgram rejects both
  // parameters together and the legacy boolean selects v1, not latest.
  for (const name of ["diarize", "diarize_model", "multichannel"]) {
    if (fields[name] !== undefined) url.searchParams.set(name, fields[name]);
  }
  const needsSegments = fields.diarize_model || fields.diarize === "true" || format === "verbose_json" || fields.timestamp_granularities?.includes("segment");
  if (fields.utterances || needsSegments) url.searchParams.set("utterances", fields.utterances ?? "true");
  const res = await transport.fetch(url, {
    method: "POST",
    headers: { ...buildAuthHeaders(cfg, token), "Content-Type": resolveAudioContentType(file) },
    body: file,
  });
  if (!res.ok) return audioRejection(res, "Deepgram", transport);
  return deepgramTranscript(await readTranscriptJson(res, transport), params);
}

async function transcribeScribe(cfg, model, token, params, transport) {
  const { file, fields } = params;
  const fd = new MultipartFormData();
  fd.append("file", file, file.name || "audio.wav");
  fd.append("model_id", model);
  if (fields.language && fields.language !== "auto") fd.append("language_code", fields.language);
  for (const code of fields.secondary_language_codes ?? []) fd.append("secondary_language_codes", code);
  for (const name of ["timestamps_granularity", "diarize", "num_speakers", "diarization_threshold", "tag_audio_events",
    "temperature", "seed", "numbers_format", "no_verbatim", "file_format"]) {
    if (fields[name]) fd.append(name, fields[name]);
  }
  const res = await transport.fetch(cfg.baseUrl, multipartOptions(cfg.baseUrl, fd, buildAuthHeaders(cfg, token)));
  if (!res.ok) return audioRejection(res, "ElevenLabs", transport);
  return scribeTranscript(await readTranscriptJson(res, transport), params);
}

async function transcribeAssemblyAI(cfg, model, token, { file, fields, format }, transport) {
  const auth = buildAuthHeaders(cfg, token);
  const up = await transport.fetch(cfg.uploadUrl, {
    method: "POST", headers: { ...auth, "Content-Type": "application/octet-stream" }, body: file,
  });
  if (!up.ok) return audioRejection(up, "AssemblyAI", transport);
  const { upload_url } = await readTranscriptJson(up, transport);
  if (typeof upload_url !== "string" || !upload_url) {
    throw new MediaBodyError("invalid_media_body", "Transcription provider returned no audio upload URL");
  }

  const code = fields.language;
  transport.audio.model = getDeclaredUpstreamModelId("assemblyai", model);
  const sub = await transport.fetch(cfg.baseUrl, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({
      audio_url: upload_url, speech_models: [transport.audio.model],
      ...(code && code !== "auto" ? { language_code: code } : { language_detection: true }),
    }),
  });
  const { signal, audio } = transport;
  if (!sub.ok) return audioRejection(sub, "AssemblyAI", { signal, audio, submission: true });
  const job = await readTranscriptJson(sub, transport);
  const { id } = job;
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,256}$/.test(id)) {
    return audioTerminal(502, "Transcription provider returned an invalid job ID");
  }
  if (job.status === "completed") return plainTranscript(job.text, format);
  // A transient poll rejection may retry the GET for this exact job. It
  // cannot reopen the submission or account loop, even with a fresh 401.
  let wait = 2000;
  for (;;) {
    await transport.sleep(wait);
    const poll = await transport.fetch(`${cfg.baseUrl}/${id}`, { headers: auth });
    if (!poll.ok) {
      const failure = await audioRejection(poll, "AssemblyAI", { signal, audio, poll: true });
      if (!failure.retryPoll) return failure;
      wait = Math.min(AUDIO_RESPONSE_BODY_TIMEOUT_MS, Math.max(2000, (failure.resetsAtMs ?? 0) - Date.now()));
      continue;
    }
    const result = await readTranscriptJson(poll, transport, id);
    if (result.status === "completed") return plainTranscript(result.text, format);
    if (result.status !== "queued" && result.status !== "processing") {
      return audioTerminal(502, "Transcription did not complete successfully");
    }
    wait = 2000;
  }
}

async function base64Audio(file, signal) {
  const bytes = await file.arrayBuffer();
  signal?.throwIfAborted();
  return Buffer.from(bytes).toString("base64");
}

// https://aistudio.google.com/docs/transcribe.md?generate-content=true
async function transcribeGemini(cfg, model, token, params, transport) {
  const { file, fields, audioTranscriptionConfig } = params;
  const parts = [];
  let generationConfig;
  if (audioTranscriptionConfig) {
    if (Object.keys(audioTranscriptionConfig).length) generationConfig = { audioTranscriptionConfig };
  } else {
    let text = fields.prompt?.trim() || "Generate a transcript of the speech. Return only the transcribed text, no commentary.";
    if (fields.language && fields.language !== "auto") text += ` Language: ${fields.language}.`;
    parts.push({ text });
    if (fields.temperature !== undefined) generationConfig = { temperature: Number(fields.temperature) };
  }
  parts.push({ inline_data: { mime_type: resolveAudioContentType(file), data: await base64Audio(file, transport.signal) } });
  const url = `${cfg.baseUrl}/${model}:generateContent`;
  const res = await transport.fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": KITSUNE_API_USER_AGENT, "x-goog-api-key": token },
    body: JSON.stringify({ contents: [{ parts }], generationConfig }),
  });
  if (!res.ok) return audioRejection(res, "Gemini", transport);
  return geminiTranscript(await readTranscriptJson(res, transport), params);
}

// https://huggingface.co/docs/inference-providers/tasks/automatic-speech-recognition
// Keep the raw upload unless HF needs a parameters object. A multipart model
// field is a Hub repository ID, never an endpoint URL or provider selector.
async function transcribeHuggingFace(cfg, model, token, { file, fields, format }, transport) {
  const { temperature, return_timestamps } = fields;
  const timed = return_timestamps === "true";
  let body = file;
  let contentType = resolveAudioContentType(file);
  if (timed || temperature !== undefined) {
    const parameters = {};
    if (timed) parameters.return_timestamps = true;
    if (temperature !== undefined) parameters.generation_parameters = { temperature: Number(temperature) };
    body = JSON.stringify({ inputs: await base64Audio(file, transport.signal), parameters });
    contentType = "application/json";
  }
  const url = `${cfg.baseUrl.replace(/\/+$/, "")}/${model}`;
  const res = await transport.fetch(url, {
    method: "POST", headers: { ...buildAuthHeaders(cfg, token), "Content-Type": contentType }, body,
  });
  if (!res.ok) return audioRejection(res, "Hugging Face", transport);
  return huggingFaceTranscript(await readTranscriptJson(res, transport), format, timed);
}

// https://developers.openai.com/api/docs/guides/speech-to-text
// Rebuild the allowlisted multipart for every attempt. Repeated fields retain
// their original order, including mixed bracketed and unbracketed spellings.
async function transcribeOpenAICompatible(cfg, model, headers, { file, fields, format }, transport) {
  const fd = new MultipartFormData();
  fd.append("file", file, file.name || "audio.wav");
  fd.append("model", model);
  for (const name of ["language", "prompt", "response_format", "temperature", "chunking_strategy"]) {
    if (fields[name]) fd.append(name, fields[name]);
  }
  for (const name of ["timestamp_granularities", "keywords", "languages", "include", "known_speaker_names", "known_speaker_references"]) {
    for (const value of fields[name] || []) fd.append(`${name}[]`, value);
  }
  if (fields.vad) for (const [name, value] of Object.entries(fields.vad)) fd.append(`chunking_strategy[${name}]`, value);
  const streaming = fields.stream === "true";
  if (streaming) fd.append("stream", "true");
  const res = await transport.fetch(cfg.baseUrl, multipartOptions(cfg.baseUrl, fd, headers));
  if (!res.ok) return audioRejection(res, "Transcription", transport);
  const type = res.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (streaming || ["text", "srt", "vtt"].includes(format)) {
    if (type === "application/json" || type?.endsWith("+json")) return audioRejection(res, "Transcription", transport);
  }
  if (streaming) {
    if (type !== "text/event-stream") {
      discardAccountResponse(res);
      throw invalidTranscript("Expected a transcription event stream");
    }
    return streamTranscript(res, transport.signal, transport.audio, format);
  }
  if (["text", "srt", "vtt"].includes(format)) {
    if (type === "text/event-stream" || type === "text/html") {
      discardAccountResponse(res);
      throw invalidTranscript("Unexpected transcription response format");
    }
    const text = await readTranscriptText(res, transport.signal);
    if (format === "srt" && text && !text.includes("-->")) throw invalidTranscript();
    if (format === "vtt" && !text.startsWith("WEBVTT")) throw invalidTranscript();
    return transcriptResponse(text, format);
  }
  const data = await readTranscriptJson(res, transport);
  if (cfg.format === "nvidia-asr") return plainTranscript(data.text ?? data.transcript, format);
  if (typeof data.text !== "string") throw invalidTranscript();
  if (format === "diarized_json" && (!Array.isArray(data.segments)
    || (data.text && !data.segments.length) || !data.segments.every(validDiarizedSegment))) {
    throw invalidTranscript("Missing transcription speaker segments");
  }
  for (const field of ["word", "segment"]) {
    if (!fields.timestamp_granularities?.includes(field)) continue;
    const entries = data[`${field}s`];
    if (!Array.isArray(entries) || (data.text && !entries.length)
      || entries.some(entry => !validTimedText(entry, field === "word" ? "word" : "text"))) {
      throw invalidTranscript(`Provider omitted requested ${field} timings`);
    }
  }
  return transcriptResponse(data);
}

/**
 * STT core handler — dispatch by sttConfig.format.
 * @returns {Promise<{success, response, status?, error?}>}
 */
export async function handleSttCore({ provider, model, formData, credentials, sttConfig, parameters, signal = null, proxyOptions = null, audio = createAudioUsage(provider, "STT") }) {
  const cancelled = () => audioTerminal(499, "Client closed request");
  if (signal?.aborted) return cancelled();
  const params = parameters ?? transcriptionParameters(provider, model, formData, sttConfig);
  if (params.success === false) return params;
  let cfg = sttConfig;

  // Only self-hosted adapters expose a configurable endpoint. A stale or
  // imported baseUrl must never divert a cloud key to another host.
  const overrideUrl = credentials?.providerSpecificData?.baseUrl;
  if (overrideUrl && REGISTRY.some(entry => entry.id === provider && entry.connectionBaseUrl && entry.sttConfig)) {
    cfg = { ...cfg, baseUrl: String(overrideUrl).replace(/\/+$/, "") };
  }

  const token = cfg.authType === "none" ? null : credentials?.apiKey;
  if (cfg.authType !== "none" && (typeof token !== "string" || !token.trim() || /[\r\n]/.test(token))) {
    return createErrorResult(HTTP_STATUS.UNAUTHORIZED, `No credentials for STT provider: ${provider}`);
  }

  try {
    let operation = signal;
    if (cfg.format === "assemblyai") {
      // One budget covers upload, submission and all subsequent poll waits.
      const deadline = AbortSignal.timeout(AUDIO_RESPONSE_BODY_TIMEOUT_MS);
      operation = signal ? AbortSignal.any([signal, deadline]) : deadline;
    }
    const transport = createAudioTransport(credentials, { signal: operation, proxyOptions, audio }, "STT");
    let result;
    switch (cfg.format) {
      case "deepgram":        result = await transcribeDeepgram(cfg, model, token, params, transport); break;
      case "elevenlabs-stt":  result = await transcribeScribe(cfg, model, token, params, transport); break;
      case "assemblyai":      result = await transcribeAssemblyAI(cfg, model, token, params, transport); break;
      case "huggingface-asr": result = await transcribeHuggingFace(cfg, model, token, params, transport); break;
      case "gemini-stt":      result = await transcribeGemini(cfg, model, token, params, transport); break;
      case "nvidia-asr":
      case "openai": {
        const headers = { ...buildAuthHeaders(cfg, token), ...openAIKeyMediaHeaders(provider, credentials, cfg.baseUrl) };
        result = await transcribeOpenAICompatible(cfg, model, headers, params, transport);
        break;
      }
      default: return { ...createErrorResult(400, "Unsupported transcription transport"), localFailure: true };
    }
    if (signal?.aborted) { discardAccountResponse(result.response); return cancelled(); }
    return result;
  } catch (err) {
    if (signal?.aborted) return cancelled();
    if (err instanceof AudioProviderError) return err.result;
    if (err?.name === "TimeoutError" || err?.code === "media_body_timeout" || err?.code === "STT_HEADER_TIMEOUT") {
      return audioTerminal(504, "Transcription provider response timed out");
    }
    if (err instanceof MediaBodyError) return audioTerminal(HTTP_STATUS.BAD_GATEWAY, err.message);
    if (isAccountRoutingFailure(err)) return audioTerminal(HTTP_STATUS.BAD_GATEWAY, "STT upstream routing unavailable");
    return audioTerminal(HTTP_STATUS.BAD_GATEWAY, "Could not confirm transcription outcome");
  }
}
