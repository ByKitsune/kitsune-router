// Generic config-driven TTS handlers — dispatched by ttsConfig.format.
// Each handler accepts { baseUrl, apiKey, text, modelId, voiceId } and returns { base64, format }.
import { readTtsJson, responseToBase64, throwUpstreamError } from "./_base.js";
import minimaxTts from "./minimax.js";
import { audioRejection } from "../audioTransport.js";

// Hyperbolic: POST { text } → { audio: base64 }
async function hyperbolic({ baseUrl, apiKey, text, fetch = globalThis.fetch, signal, audio }) {
  const res = await fetch(baseUrl, {
    signal,
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${apiKey}` },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) await throwUpstreamError(res, signal, audio);
  const data = await readTtsJson(res, signal, audio);
  return { base64: data.audio, format: "mp3" };
}

// https://developers.deepgram.com/reference/text-to-speech/speak-request
const DEEPGRAM_ENCODINGS = {
  mp3: { encoding: "mp3" }, flac: { encoding: "flac" }, aac: { encoding: "aac" },
  opus: { encoding: "opus", container: "ogg" }, wav: { encoding: "linear16", container: "wav" },
  pcm: { encoding: "linear16", container: "none" },
};

async function deepgram({ baseUrl, apiKey, text, modelId, fetch = globalThis.fetch, signal, audio, responseFormat, deepgram: controls }) {
  const url = controls?.flux ? new URL("/v2/speak", baseUrl) : new URL(baseUrl);
  url.searchParams.set("model", modelId);
  for (const [name, value] of Object.entries(controls?.query ?? {})) url.searchParams.set(name, value);
  const format = responseFormat === "json" ? "mp3" : responseFormat ?? "mp3";
  for (const [field, value] of Object.entries(DEEPGRAM_ENCODINGS[format])) url.searchParams.set(field, value);
  const res = await fetch(url.toString(), {
    signal,
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": `Token ${apiKey}` },
    body: JSON.stringify({ text }),
  });
  if (!res.ok) await throwUpstreamError(res, signal, audio);
  return responseToBase64(res, format, signal, responseFormat, 1, audio);
}

// Nvidia NIM: POST { input: { text }, voice, model } → binary
async function nvidia({ baseUrl, apiKey, text, modelId, voiceId, fetch = globalThis.fetch, signal, audio, responseFormat }) {
  const res = await fetch(baseUrl, {
    signal,
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${apiKey}` },
    body: JSON.stringify({ input: { text }, voice: voiceId || "default", model: modelId }),
  });
  if (!res.ok) await throwUpstreamError(res, signal, audio);
  return responseToBase64(res, "wav", signal, responseFormat, 100, audio);
}

// HuggingFace: POST {baseUrl}/{modelId} { inputs: text } → binary
async function huggingface({ baseUrl, apiKey, text, modelId, fetch = globalThis.fetch, signal, audio, responseFormat }) {
  if (!modelId || modelId.includes("..")) throw new Error("Invalid HuggingFace model ID");
  const res = await fetch(`${baseUrl}/${modelId}`, {
    signal,
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": `Bearer ${apiKey}` },
    body: JSON.stringify({ inputs: text }),
  });
  if (!res.ok) await throwUpstreamError(res, signal, audio);
  return responseToBase64(res, "wav", signal, responseFormat, 100, audio);
}

// Fish Audio: model travels in an HTTP header, the voice is a reference_id, returns binary
async function fishAudio({ baseUrl, apiKey, text, modelId, voiceId, fetch = globalThis.fetch, signal, audio, responseFormat, fish }) {
  const format = responseFormat === "json" ? "mp3" : responseFormat ?? "mp3";
  const res = await fetch(baseUrl, {
    signal,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`,
      "model": modelId || "s2.1-pro-free",
    },
    body: JSON.stringify({
      text,
      format,
      ...(voiceId ? { reference_id: voiceId } : {}),
      ...fish,
    }),
  });
  if ([400, 404, 422].includes(res.status)) return audioRejection(res, "Fish Audio", { signal, audio });
  if (!res.ok) await throwUpstreamError(res, signal, audio);
  return responseToBase64(res, format, signal, responseFormat, format === "mp3" ? 100 : 1, audio);
}

// Inworld: Basic auth, JSON { audioContent }
async function inworld({ baseUrl, apiKey, text, modelId, voiceId, fetch = globalThis.fetch, signal, audio }) {
  const res = await fetch(baseUrl, {
    signal,
    method: "POST",
    headers: { "Content-Type": "application/json", "Authorization": `Basic ${apiKey}` },
    body: JSON.stringify({
      text,
      voiceId: voiceId || "Alex",
      modelId: modelId || "inworld-tts-1.5-mini",
      audioConfig: { audioEncoding: "MP3" },
    }),
  });
  if (!res.ok) await throwUpstreamError(res, signal, audio);
  const data = await readTtsJson(res, signal, audio);
  if (!data.audioContent) throw new Error("Inworld TTS returned no audio");
  return { base64: data.audioContent, format: "mp3" };
}

// Cartesia: X-API-Key header
async function cartesia({ baseUrl, apiKey, text, modelId, voiceId, fetch = globalThis.fetch, signal, audio, responseFormat }) {
  const res = await fetch(baseUrl, {
    signal,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-API-Key": apiKey,
      "Cartesia-Version": "2024-06-10",
    },
    body: JSON.stringify({
      model_id: modelId || "sonic-2",
      transcript: text,
      ...(voiceId ? { voice: { mode: "id", id: voiceId } } : {}),
      output_format: { container: "mp3", bit_rate: 128000, sample_rate: 44100 },
    }),
  });
  if (!res.ok) await throwUpstreamError(res, signal, audio);
  return responseToBase64(res, "mp3", signal, responseFormat, 100, audio);
}

// PlayHT: token format "userId:apiKey", voice = s3 URL
async function playht({ baseUrl, apiKey, text, modelId, voiceId, fetch = globalThis.fetch, signal, audio, responseFormat }) {
  const [userId, key] = (apiKey || ":").split(":");
  const res = await fetch(baseUrl, {
    signal,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Accept": "audio/mpeg",
      "X-USER-ID": userId || "",
      "Authorization": `Bearer ${key || apiKey}`,
    },
    body: JSON.stringify({
      text,
      voice: voiceId || "s3://voice-cloning-zero-shot/d9ff78ba-d016-47f6-b0ef-dd630f59414e/female-cs/manifest.json",
      voice_engine: modelId || "PlayDialog",
      output_format: "mp3",
      speed: 1,
    }),
  });
  if (!res.ok) await throwUpstreamError(res, signal, audio);
  return responseToBase64(res, "mp3", signal, responseFormat, 100, audio);
}

// Coqui (local, noAuth): POST { text, speaker_id } → WAV
async function coqui({ baseUrl, text, voiceId, fetch = globalThis.fetch, signal, audio, responseFormat }) {
  const res = await fetch(baseUrl, {
    signal,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, ...(voiceId ? { speaker_id: voiceId } : {}) }),
  });
  if (!res.ok) await throwUpstreamError(res, signal, audio);
  return responseToBase64(res, "wav", signal, responseFormat, 100, audio);
}

// Tortoise (local, noAuth)
async function tortoise({ baseUrl, text, voiceId, fetch = globalThis.fetch, signal, audio, responseFormat }) {
  const res = await fetch(baseUrl, {
    signal,
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text, voice: voiceId || "random" }),
  });
  if (!res.ok) await throwUpstreamError(res, signal, audio);
  return responseToBase64(res, "wav", signal, responseFormat, 100, audio);
}

// OpenAI-compatible upstream (qwen3-tts, etc.)
async function openaiCompat({ baseUrl, apiKey, text, modelId, voiceId, fetch = globalThis.fetch, signal, audio, responseFormat }) {
  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers["Authorization"] = `Bearer ${apiKey}`;
  const res = await fetch(baseUrl, {
    signal,
    method: "POST",
    headers,
    body: JSON.stringify({
      model: modelId,
      input: text,
      voice: voiceId || "alloy",
      response_format: "mp3",
      speed: 1.0,
    }),
  });
  if (!res.ok) await throwUpstreamError(res, signal, audio);
  return responseToBase64(res, "mp3", signal, responseFormat, 100, audio);
}

// format → handler dispatcher
export const FORMAT_HANDLERS = {
  hyperbolic,
  deepgram,
  "nvidia-tts": nvidia,
  "huggingface-tts": huggingface,
  inworld,
  cartesia,
  playht,
  coqui,
  tortoise,
  openai: openaiCompat,
  "minimax-tts": minimaxTts,
  "fish-audio": fishAudio,
};
