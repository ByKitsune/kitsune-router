import { Buffer } from "node:buffer";
import { FormData as MultipartFormData, Request as MultipartRequest } from "undici/index.js";
import { createErrorResult, MAX_UPSTREAM_ERROR_BYTES } from "../utils/error.js";
import { HTTP_STATUS } from "../config/runtimeConfig.js";
import { getDeclaredUpstreamModelId } from "../providers/identity.js";
import REGISTRY from "../providers/registry/index.js";
import { KITSUNE_API_USER_AGENT, openAIKeyMediaHeaders } from "../config/clientVersions.js";
import { createAccountTransport, discardAccountResponse, isAccountRoutingFailure } from "../utils/accountTransport.js";
import { AUDIO_RESPONSE_BODY_TIMEOUT_MS, MAX_TRANSCRIPTION_RESPONSE_BYTES, MEDIA_ERROR_BODY_TIMEOUT_MS } from "../config/mediaConfig.js";
import { MediaBodyError, readMediaBody } from "../utils/mediaBody.js";

// Build auth headers from sttConfig + token
function buildAuthHeaders(cfg, token) {
  if (!token) return {};
  switch (cfg.authHeader) {
    case "authorization": return { Authorization: token };
    case "bearer":     return { "Authorization": `Bearer ${token}` };
    case "token":      return { "Authorization": `Token ${token}` };
    case "x-api-key":  return { "x-api-key": token };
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

async function upstreamError(res, signal) {
  let txt = "";
  try {
    txt = (await readMediaBody(res, { signal, maxBytes: MAX_UPSTREAM_ERROR_BYTES, timeoutMs: MEDIA_ERROR_BODY_TIMEOUT_MS })).toString("utf8");
  } catch { signal?.throwIfAborted(); }
  let msg = txt || `Upstream error (${res.status})`;
  try { const j = JSON.parse(txt); msg = j?.error?.message || j?.error || j?.message || msg; } catch {}
  return createErrorResult(res.status, typeof msg === "string" ? msg : JSON.stringify(msg));
}

async function readTranscriptText(response, signal) {
  const body = await readMediaBody(response, {
    signal, maxBytes: MAX_TRANSCRIPTION_RESPONSE_BYTES, timeoutMs: AUDIO_RESPONSE_BODY_TIMEOUT_MS,
  });
  return body.toString("utf8");
}

async function readTranscriptJson(response, signal) {
  const text = await readTranscriptText(response, signal);
  try {
    const value = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch { /* Invalid provider data. */ }
  throw new MediaBodyError("invalid_media_body", "Invalid transcription provider response");
}

// Deepgram: raw binary POST + model query param
async function transcribeDeepgram(cfg, file, model, token, formData, transport) {
  const url = new URL(cfg.baseUrl);
  url.searchParams.set("model", model);
  url.searchParams.set("smart_format", "true");
  url.searchParams.set("punctuate", "true");
  const lang = formData.get("language");
  if (typeof lang === "string" && lang.trim()) url.searchParams.set("language", lang.trim());
  else url.searchParams.set("detect_language", "true");

  const buf = await file.arrayBuffer();
  const res = await transport.fetch(url, {
    method: "POST",
    headers: { ...buildAuthHeaders(cfg, token), "Content-Type": resolveAudioContentType(file) },
    body: buf,
  });
  if (!res.ok) return upstreamError(res, transport.signal);
  const data = await readTranscriptJson(res, transport.signal);
  const text = data.results?.channels?.[0]?.alternatives?.[0]?.transcript ?? "";
  return jsonResponse({ text });
}

// Once submitted, a lost response or poll failure is not permission to start
// a second paid transcription with another account.
function uncertainTranscript(status, message) {
  const failure = createErrorResult(status, message);
  failure.localFailure = true;
  failure.response.headers.set("x-should-retry", "false");
  return failure;
}

async function transcribeAssemblyAI(cfg, file, model, token, formData, transport) {
  const auth = buildAuthHeaders(cfg, token);
  const buf = await file.arrayBuffer();
  const up = await transport.fetch(cfg.uploadUrl, {
    method: "POST", headers: { ...auth, "Content-Type": "application/octet-stream" }, body: buf,
  });
  if (!up.ok) return upstreamError(up, transport.signal);
  const { upload_url } = await readTranscriptJson(up, transport.signal);
  if (typeof upload_url !== "string" || !upload_url) {
    throw new MediaBodyError("invalid_media_body", "Transcription provider returned no audio upload URL");
  }

  const language = formData.get("language");
  const code = typeof language === "string" ? language.trim() : "";
  const { signal } = transport;
  try {
    const sub = await transport.fetch(cfg.baseUrl, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({
        audio_url: upload_url, speech_models: [getDeclaredUpstreamModelId("assemblyai", model)],
        ...(code && code !== "auto" ? { language_code: code } : { language_detection: true }),
      }),
    });
    if (!sub.ok) {
      if ([400, 401, 403, 422, 429].includes(sub.status)) return upstreamError(sub, signal);
      discardAccountResponse(sub);
      return uncertainTranscript(502, "Could not confirm transcription submission");
    }
    const { id } = await readTranscriptJson(sub, signal);
    if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,256}$/.test(id)) {
      return uncertainTranscript(502, "Transcription provider returned an invalid job ID");
    }
    for (;;) {
      await transport.sleep(2000);
      const poll = await transport.fetch(`${cfg.baseUrl}/${id}`, { headers: auth });
      if (!poll.ok) {
        discardAccountResponse(poll);
        if (poll.status >= 500 || poll.status === 429) continue;
        return uncertainTranscript(502, "Unable to read submitted transcription");
      }
      const result = await readTranscriptJson(poll, signal);
      if (result.status === "completed" && typeof result.text === "string") return jsonResponse({ text: result.text });
      if (result.status !== "queued" && result.status !== "processing") {
        return uncertainTranscript(502, "Transcription did not complete successfully");
      }
    }
  } catch (error) {
    if (signal.reason?.name === "TimeoutError" || error?.code === "media_body_timeout" || error?.name === "TimeoutError") {
      return uncertainTranscript(504, "Transcription provider response timed out");
    }
    signal.throwIfAborted();
    return uncertainTranscript(502, "Could not confirm transcription outcome");
  }
}

// Nvidia NIM: multipart, normalize response
async function transcribeNvidia(cfg, file, model, token, transport) {
  const fd = new MultipartFormData();
  fd.append("file", file, file.name || "audio.wav");
  fd.append("model", model);
  const res = await transport.fetch(cfg.baseUrl, multipartOptions(cfg.baseUrl, fd, buildAuthHeaders(cfg, token)));
  if (!res.ok) return upstreamError(res, transport.signal);
  const data = await readTranscriptJson(res, transport.signal);
  return jsonResponse({ text: data.text || data.transcript || "" });
}

// Gemini: generateContent with inline_data audio + transcription prompt
async function transcribeGemini(cfg, file, model, token, formData, transport) {
  const buf = await file.arrayBuffer();
  const b64 = Buffer.from(buf).toString("base64");
  const mime = resolveAudioContentType(file);
  const lang = formData.get("language");
  const userPrompt = formData.get("prompt");
  let promptText = userPrompt && typeof userPrompt === "string" && userPrompt.trim()
    ? userPrompt.trim()
    : "Generate a transcript of the speech. Return only the transcribed text, no commentary.";
  if (typeof lang === "string" && lang.trim()) promptText += ` Language: ${lang.trim()}.`;

  const url = `${cfg.baseUrl}/${model}:generateContent`;
  const res = await transport.fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "User-Agent": KITSUNE_API_USER_AGENT, "x-goog-api-key": token },
    body: JSON.stringify({
      contents: [{ parts: [{ text: promptText }, { inline_data: { mime_type: mime, data: b64 } }] }],
    }),
  });
  if (!res.ok) return upstreamError(res, transport.signal);
  const data = await readTranscriptJson(res, transport.signal);
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text).filter(Boolean).join("") || "";
  return jsonResponse({ text });
}

// HuggingFace: POST raw binary to {baseUrl}/{model_id}
async function transcribeHuggingFace(cfg, file, model, token, transport) {
  if (model.includes("..") || model.includes("//")) return createErrorResult(400, "Invalid model ID");
  const url = `${cfg.baseUrl.replace(/\/+$/, "")}/${model}`;
  const buf = await file.arrayBuffer();
  const res = await transport.fetch(url, {
    method: "POST",
    headers: { ...buildAuthHeaders(cfg, token), "Content-Type": resolveAudioContentType(file) },
    body: buf,
  });
  if (!res.ok) return upstreamError(res, transport.signal);
  const data = await readTranscriptJson(res, transport.signal);
  return jsonResponse({ text: data.text || "" });
}

// Default: OpenAI/Groq/Whisper-compatible multipart
async function transcribeOpenAICompatible(cfg, file, model, headers, formData, transport) {
  const fd = new MultipartFormData();
  fd.append("file", file, file.name || "audio.wav");
  fd.append("model", model);
  for (const k of ["language", "prompt", "response_format", "temperature"]) {
    const v = formData.get(k);
    if (v !== null && v !== undefined && v !== "") fd.append(k, v);
  }
  // Preserve repeated array values; get() would silently retain only the first.
  // Accept the common unbracketed spelling but use the provider's native name.
  for (const [field, value] of formData.entries()) {
    if (field === "timestamp_granularities[]" || field === "timestamp_granularities") {
      fd.append("timestamp_granularities[]", value);
    }
  }
  const res = await transport.fetch(cfg.baseUrl, multipartOptions(cfg.baseUrl, fd, headers));
  if (!res.ok) return upstreamError(res, transport.signal);
  const ct = res.headers.get("content-type") || "application/json";
  const txt = await readTranscriptText(res, transport.signal);
  return { success: true, response: new Response(txt, { status: 200, headers: { "Content-Type": ct, "Access-Control-Allow-Origin": "*" } }) };
}

function jsonResponse(obj) {
  return {
    success: true,
    response: new Response(JSON.stringify(obj), {
      status: 200,
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" },
    }),
  };
}

/**
 * STT core handler — dispatch by sttConfig.format.
 * @returns {Promise<{success, response, status?, error?}>}
 */
export async function handleSttCore({ provider, model, formData, credentials, sttConfig, signal = null, proxyOptions = null }) {
  const cancelled = () => createErrorResult(499, "Client closed request");
  if (signal?.aborted) return cancelled();
  const file = formData.get("file");
  if (!file || typeof file.arrayBuffer !== "function") return createErrorResult(HTTP_STATUS.BAD_REQUEST, "Missing required field: file");

  let cfg = sttConfig;
  if (!cfg) return createErrorResult(HTTP_STATUS.BAD_REQUEST, `Provider '${provider}' does not support STT`);

  // Only self-hosted adapters expose a configurable endpoint. A stale or
  // imported baseUrl must never divert a cloud key to another host.
  const overrideUrl = credentials?.providerSpecificData?.baseUrl;
  if (overrideUrl && REGISTRY.some(entry => entry.id === provider && entry.connectionBaseUrl && entry.sttConfig)) {
    cfg = { ...cfg, baseUrl: String(overrideUrl).replace(/\/+$/, "") };
  }

  const token = cfg.authType === "none" ? null : (credentials?.apiKey || credentials?.accessToken);
  if (cfg.authType !== "none" && !token) {
    return createErrorResult(HTTP_STATUS.UNAUTHORIZED, `No credentials for STT provider: ${provider}`);
  }

  try {
    let operation = signal;
    if (cfg.format === "assemblyai") {
      // One budget covers upload, submission and all subsequent poll waits.
      const deadline = AbortSignal.timeout(AUDIO_RESPONSE_BODY_TIMEOUT_MS);
      operation = signal ? AbortSignal.any([signal, deadline]) : deadline;
    }
    const transport = createAccountTransport(credentials, { signal: operation, proxyOptions });
    let result;
    switch (cfg.format) {
      case "deepgram":        result = await transcribeDeepgram(cfg, file, model, token, formData, transport); break;
      case "assemblyai":      result = await transcribeAssemblyAI(cfg, file, model, token, formData, transport); break;
      case "nvidia-asr":      result = await transcribeNvidia(cfg, file, model, token, transport); break;
      case "huggingface-asr": result = await transcribeHuggingFace(cfg, file, model, token, transport); break;
      case "gemini-stt":      result = await transcribeGemini(cfg, file, model, token, formData, transport); break;
      default: {
        const headers = { ...buildAuthHeaders(cfg, token), ...openAIKeyMediaHeaders(provider, credentials, cfg.baseUrl) };
        result = await transcribeOpenAICompatible(cfg, file, model, headers, formData, transport);
      }
    }
    return signal?.aborted ? cancelled() : result;
  } catch (err) {
    if (signal?.aborted) return cancelled();
    if (err.name === "TimeoutError" || err.code === "media_body_timeout") {
      return { ...createErrorResult(504, "Transcription provider response timed out"), localFailure: true };
    }
    if (err instanceof MediaBodyError) {
      return { ...createErrorResult(HTTP_STATUS.BAD_GATEWAY, err.message), localFailure: true };
    }
    if (isAccountRoutingFailure(err)) return {
      ...createErrorResult(HTTP_STATUS.BAD_GATEWAY, "STT upstream routing unavailable"), localFailure: true,
    };
    return createErrorResult(HTTP_STATUS.BAD_GATEWAY, err.message || "STT request failed");
  }
}
