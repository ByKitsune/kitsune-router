// ElevenLabs TTS — voice id with optional model_id prefix
import { createHash } from "node:crypto";
import { discardTtsBody, getTtsTransport, readTtsJson, responseToBase64 } from "./_base.js";
import { audioRejection, audioTerminal } from "../audioTransport.js";
import { invalidSpeech } from "./parameters.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";

// Use the provider's ordinary MP3 default and avoid gated 44.1 kHz WAV/PCM.
const OUTPUT_FORMATS = { mp3: "mp3_44100_128", pcm: "pcm_24000", wav: "wav_24000", opus: "opus_48000_128" };

const VOICES_TTL = 24 * 60 * 60 * 1000;
const _voicesCache = new Map(); // by API key

export async function fetchElevenLabsVoices(apiKey, options = {}) {
  if (!apiKey) throw new Error("ElevenLabs API key required");
  const { fetch, signal, proxyOptions } = getTtsTransport(options.credentials || { apiKey }, options);
  signal?.throwIfAborted();
  const cacheKey = createHash("sha256").update(JSON.stringify([apiKey, proxyOptions || null])).digest("hex");
  const now = Date.now();
  const cached = _voicesCache.get(cacheKey);
  if (cached && now - cached.time < VOICES_TTL) return cached.voices;

  const res = await fetch("https://api.elevenlabs.io/v1/voices", {
    signal,
    headers: { "xi-api-key": apiKey, "Content-Type": "application/json" },
  });
  if (!res.ok) { discardTtsBody(res); throw new Error(`ElevenLabs voices fetch failed: ${res.status}`); }
  const data = await readTtsJson(res, signal);
  // Normalize: derive lang from labels for grouping
  const voices = (data.voices || []).map((v) => ({ ...v, lang: v.labels?.language || "en" }));
  for (const [key, entry] of _voicesCache) if (now - entry.time >= VOICES_TTL) _voicesCache.delete(key);
  if (_voicesCache.size >= 256) _voicesCache.delete(_voicesCache.keys().next().value);
  _voicesCache.set(cacheKey, { voices, time: now });
  return voices;
}

export default {
  async synthesize(text, model, credentials, responseFormat, options = {}) {
    const { fetch, signal } = getTtsTransport(credentials, options);
    if (!credentials?.apiKey) throw new Error("ElevenLabs API key required");
    const [name, pathVoice] = model.split("/");
    const explicit = pathVoice !== undefined || name.startsWith("eleven_");
    const modelId = explicit ? name : "eleven_flash_v2_5";
    if (options.audio) options.audio.model = modelId;
    const voiceId = pathVoice ?? (explicit ? options.voice?.trim() : name);
    if (!voiceId || !/^[A-Za-z0-9_-]+$/.test(voiceId)) return invalidSpeech("Select an ElevenLabs voice ID", "voice");
    const outputFormat = options.elevenOutputFormat;
    const format = outputFormat?.split("_", 1)[0] ?? (responseFormat === "json" ? "mp3" : responseFormat ?? "mp3");
    if (!Object.hasOwn(OUTPUT_FORMATS, format)) return invalidSpeech("Unsupported ElevenLabs audio format", "response_format");
    const url = new URL(`${PROVIDER_MEDIA.elevenlabs.ttsConfig.baseUrl}/${encodeURIComponent(voiceId)}`);
    if (outputFormat || format !== "mp3") url.searchParams.set("output_format", outputFormat ?? OUTPUT_FORMATS[format]);
    const res = await fetch(url.toString(), {
      signal,
      method: "POST",
      headers: { "xi-api-key": credentials.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        text,
        model_id: modelId,
        ...options.elevenLabs,
      }),
    });
    if (!res.ok) return audioRejection(res, "ElevenLabs", options);
    const result = await responseToBase64(res, format, signal, responseFormat, format === "mp3" ? 1024 : 1, options.audio);
    if (outputFormat && result.format && result.format !== format) return audioTerminal(502, "Unexpected ElevenLabs audio encoding");
    return result;
  },
};
