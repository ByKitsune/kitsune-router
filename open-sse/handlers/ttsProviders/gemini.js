// https://aistudio.google.com/docs/speech-generation.md?generate-content=true
// Unary Gemini 3.8 returns a WAV; earlier previews return raw linear PCM.
import { Buffer } from "node:buffer";
import { PROVIDER_MEDIA, PROVIDER_MODELS } from "../../providers/index.js";
import { KITSUNE_API_USER_AGENT } from "../../config/clientVersions.js";
import { getTtsTransport, readTtsJson } from "./_base.js";
import { audioRejection, isAudioBase64 } from "../audioTransport.js";
import { invalidSpeech } from "./parameters.js";
import { MediaBodyError } from "../../utils/mediaBody.js";

const TTS_CFG = PROVIDER_MEDIA["gemini"]?.ttsConfig || {};
const TTS_BASE = TTS_CFG.baseUrl;
const FALLBACK_MODEL = "gemini-3.1-flash-tts-preview";
const KNOWN_MODELS = [
  ...(TTS_CFG.models || []),
  ...(PROVIDER_MODELS["gemini-tts-models"] || []),
  ...(PROVIDER_MODELS.gemini || []).filter((m) => (m.kind || m.type) === "tts"),
]
  .map((m) => m?.id)
  .filter(Boolean)
  .filter((id, index, list) => list.indexOf(id) === index);
const DEFAULT_MODEL = KNOWN_MODELS[0] || FALLBACK_MODEL;
const DEFAULT_VOICE = "Kore";

// Parse "model/voice" — if input doesn't match a known TTS model, treat it as voice with default model
function parseGeminiModelVoice(input, voice) {
  if (!input) return { modelId: DEFAULT_MODEL, voiceId: voice || DEFAULT_VOICE };
  const [name, pathVoice] = input.split("/");
  if (KNOWN_MODELS.includes(name) || /^gemini-.+-tts(?:-|$)/.test(name) || pathVoice !== undefined || voice) {
    return { modelId: name, voiceId: pathVoice ?? (voice || DEFAULT_VOICE) };
  }
  return { modelId: DEFAULT_MODEL, voiceId: input };
}
// Gemini returns PCM 16-bit signed mono @ 24kHz
const SAMPLE_RATE = 24000;
const CHANNELS = 1;
const BITS_PER_SAMPLE = 16;

// Build WAV header for raw PCM payload
function pcmToWav(pcmBuffer) {
  const dataSize = pcmBuffer.length;
  const byteRate = SAMPLE_RATE * CHANNELS * BITS_PER_SAMPLE / 8;
  const blockAlign = CHANNELS * BITS_PER_SAMPLE / 8;
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(CHANNELS, 22);
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(BITS_PER_SAMPLE, 34);
  header.write("data", 36);
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, pcmBuffer]);
}

function speechRequest(modelId, voice, text, { language, style }, responseFormat) {
  const modern = /^gemini-3\.8-flash(?:-lite)?-tts$/.test(modelId);
  const generationConfig = {
    responseModalities: ["AUDIO"],
    speechConfig: { voiceConfig: modern ? { voice } : { prebuiltVoiceConfig: { voiceName: voice } } },
  };
  const part = { text };
  if (modern) {
    // The transcript is literal. Putting "Say:" here makes it audible.
    const direction = [language && `Speak in ${language}.`, style].filter(Boolean).join(" ");
    if (direction) part.speech_metadata = { style: direction };
    if (responseFormat === "pcm") {
      generationConfig.responseFormat = { audio: { mimeType: "AUDIO_L16", sampleRate: SAMPLE_RATE } };
    }
  } else if (language || style || !/:\s/.test(text)) {
    part.text = `Say${language ? ` in ${language}` : ""}${style ? ` (${style})` : ""}: ${text}`;
  }
  return { contents: [{ parts: [part] }], generationConfig };
}

const invalidAudio = () => new MediaBodyError("invalid_media_body", "Gemini returned incomplete or unsupported speech audio");

// Validate the actual RIFF chunks, including alignment padding and metadata
// before data. Never wrap a WAV in a second header or call a short file PCM.
function validateWav(bytes) {
  if (bytes.length < 44 || bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.readUInt32LE(4) !== bytes.length - 8
    || bytes.toString("latin1", 8, 12) !== "WAVE") throw invalidAudio();
  let format = false;
  let audio = false;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const name = bytes.toString("latin1", offset, offset + 4);
    const length = bytes.readUInt32LE(offset + 4);
    offset += 8;
    if (offset + length > bytes.length) throw invalidAudio();
    if (name === "fmt ") {
      if (format || length < 16 || bytes.readUInt16LE(offset) !== 1 || bytes.readUInt16LE(offset + 2) !== CHANNELS
        || bytes.readUInt32LE(offset + 4) !== SAMPLE_RATE || bytes.readUInt32LE(offset + 8) !== SAMPLE_RATE * 2
        || bytes.readUInt16LE(offset + 12) !== 2 || bytes.readUInt16LE(offset + 14) !== BITS_PER_SAMPLE) throw invalidAudio();
      format = true;
    } else if (name === "data") {
      if (!format || audio || !length || length % 2) throw invalidAudio();
      audio = true;
    }
    offset += length + (length % 2);
  }
  if (!audio || offset !== bytes.length) throw invalidAudio();
}

function speechAudio(data, responseFormat) {
  const candidate = (data?.response ?? data)?.candidates?.[0];
  const parts = candidate?.content?.parts;
  const finish = candidate?.finishReason ?? candidate?.finish_reason;
  if (!Array.isArray(parts) || (finish != null && finish !== "STOP")) throw invalidAudio();
  const samples = [];
  let wav;
  for (const part of parts) {
    if (part?.thought) continue;
    const blob = part?.inlineData ?? part?.inline_data;
    if (!blob) continue;
    if (wav || !isAudioBase64(blob.data)) throw invalidAudio();
    const mime = blob.mimeType ?? blob.mime_type;
    if (mime != null && typeof mime !== "string") throw invalidAudio();
    const [type, ...parameters] = (mime ?? "").toLowerCase().split(";").map(value => value.trim());
    for (const parameter of parameters) {
      const [name, value] = parameter.split("=").map(field => field.trim());
      if ((name === "rate" && value !== String(SAMPLE_RATE)) || (name === "channels" && value !== "1")) throw invalidAudio();
    }
    const bytes = Buffer.from(blob.data, "base64");
    if (type === "audio/wav" || type === "audio/x-wav" || (!type && bytes.toString("latin1", 0, 4) === "RIFF")) {
      if (samples.length || responseFormat === "pcm") throw invalidAudio();
      validateWav(bytes);
      wav = blob.data;
    } else {
      if ((type && type !== "audio/l16" && type !== "audio/pcm") || !bytes.length || bytes.length % 2) throw invalidAudio();
      samples.push(bytes);
    }
  }
  if (wav) return { base64: wav, format: "wav" };
  if (!samples.length) throw invalidAudio();
  const pcm = samples.length === 1 ? samples[0] : Buffer.concat(samples);
  if (responseFormat === "pcm") return { base64: pcm.toString("base64"), format: "pcm" };
  return { base64: pcmToWav(pcm).toString("base64"), format: "wav" };
}

export default {
  async synthesize(text, model, credentials, responseFormat, opts = {}) {
    const { fetch, signal } = getTtsTransport(credentials, opts);
    if (!credentials?.apiKey) throw new Error("No Gemini API key configured");
    const { modelId, voiceId } = parseGeminiModelVoice(model, opts.voice?.trim());
    if (!voiceId || /^voicekey_/i.test(voiceId) || !/^[a-z0-9][a-z0-9._-]*$/i.test(modelId) || model?.split("/").length > 2) {
      return invalidSpeech("Select a Gemini speech model and voice", "model");
    }
    if (opts.audio) opts.audio.model = modelId;
    const url = `${TTS_BASE}/${modelId}:generateContent`;
    const res = await fetch(url, {
      signal,
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": KITSUNE_API_USER_AGENT, "x-goog-api-key": credentials.apiKey },
      body: JSON.stringify(speechRequest(modelId, voiceId, text, opts, responseFormat)),
    });
    if (!res.ok) return audioRejection(res, "Gemini Speech", opts);
    return speechAudio(await readTtsJson(res, signal, opts.audio), responseFormat);
  },
};

// Voice fetcher — return prebuilt voices (Gemini has no list API)
const PREBUILT_VOICES = [
  { id: "Zephyr", lang: "en", gender: "Female" },
  { id: "Puck", lang: "en", gender: "Male" },
  { id: "Charon", lang: "en", gender: "Male" },
  { id: "Kore", lang: "en", gender: "Female" },
  { id: "Fenrir", lang: "en", gender: "Male" },
  { id: "Leda", lang: "en", gender: "Female" },
  { id: "Orus", lang: "en", gender: "Male" },
  { id: "Aoede", lang: "en", gender: "Female" },
  { id: "Callirrhoe", lang: "en", gender: "Female" },
  { id: "Autonoe", lang: "en", gender: "Female" },
  { id: "Enceladus", lang: "en", gender: "Male" },
  { id: "Iapetus", lang: "en", gender: "Male" },
  { id: "Umbriel", lang: "en", gender: "Male" },
  { id: "Algieba", lang: "en", gender: "Male" },
  { id: "Despina", lang: "en", gender: "Female" },
  { id: "Erinome", lang: "en", gender: "Female" },
  { id: "Algenib", lang: "en", gender: "Male" },
  { id: "Rasalgethi", lang: "en", gender: "Male" },
  { id: "Laomedeia", lang: "en", gender: "Female" },
  { id: "Achernar", lang: "en", gender: "Female" },
  { id: "Alnilam", lang: "en", gender: "Male" },
  { id: "Schedar", lang: "en", gender: "Male" },
  { id: "Gacrux", lang: "en", gender: "Female" },
  { id: "Pulcherrima", lang: "en", gender: "Female" },
  { id: "Achird", lang: "en", gender: "Male" },
  { id: "Zubenelgenubi", lang: "en", gender: "Male" },
  { id: "Vindemiatrix", lang: "en", gender: "Female" },
  { id: "Sadachbia", lang: "en", gender: "Male" },
  { id: "Sadaltager", lang: "en", gender: "Male" },
  { id: "Sulafat", lang: "en", gender: "Female" },
];

export async function fetchGeminiVoices() {
  return PREBUILT_VOICES.map((v) => ({ voice_id: v.id, name: v.id, labels: { language: v.lang, gender: v.gender } }));
}
