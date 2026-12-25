// Gemini TTS — generateContent with AUDIO modality returns PCM L16, wrap as WAV
import { Buffer } from "node:buffer";
import { PROVIDER_MEDIA, PROVIDER_MODELS } from "../../providers/index.js";
import { KITSUNE_API_USER_AGENT } from "../../config/clientVersions.js";
import { getTtsTransport, readTtsJson } from "./_base.js";
import { audioRejection } from "../audioTransport.js";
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

// Build TTS prompt: add "Say [in {language}]:" prefix to force TTS mode
function buildPrompt(text, language) {
  if (/:\s/.test(text)) return text; // user already provided style instruction
  return language ? `Say in ${language}: ${text}` : `Say: ${text}`;
}

export default {
  async synthesize(text, model, credentials, responseFormat, opts = {}) {
    const { fetch, signal } = getTtsTransport(credentials, opts);
    if (!credentials?.apiKey) throw new Error("No Gemini API key configured");
    const { modelId, voiceId } = parseGeminiModelVoice(model, opts.voice?.trim());
    if (!voiceId || !/^[a-z0-9][a-z0-9._-]*$/i.test(modelId) || model?.split("/").length > 2) {
      return invalidSpeech("Select a Gemini speech model and voice", "model");
    }
    if (opts.audio) opts.audio.model = modelId;
    const url = `${TTS_BASE}/${modelId}:generateContent`;
    const res = await fetch(url, {
      signal,
      method: "POST",
      headers: { "Content-Type": "application/json", "User-Agent": KITSUNE_API_USER_AGENT, "x-goog-api-key": credentials.apiKey },
      body: JSON.stringify({
        contents: [{ parts: [{ text: buildPrompt(text, opts.language) }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voiceId } } },
        },
      }),
    });
    if (!res.ok) return audioRejection(res, "Gemini Speech", opts);
    const data = await readTtsJson(res, signal, opts.audio);
    const candidate = data?.candidates?.[0];
    const part = candidate?.content?.parts?.find(p => !p?.thought && p?.inlineData?.data)?.inlineData;
    const b64 = part?.data;
    const type = part?.mimeType?.toLowerCase();
    if ((candidate?.finishReason && candidate.finishReason !== "STOP") || typeof b64 !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)
      || (type && (!/^audio\/(?:l16|pcm)(?:;|$)/.test(type) || (/rate=/.test(type) && !/rate=24000(?:;|$)/.test(type))))) {
      throw new MediaBodyError("invalid_media_body", "Gemini returned missing or unsupported speech audio");
    }
    const pcm = Buffer.from(b64, "base64");
    if (!pcm.length || pcm.length % 2) throw new MediaBodyError("invalid_media_body", "Gemini returned incomplete PCM audio");
    if (responseFormat === "pcm") return { base64: b64, format: "pcm" };
    const wav = pcmToWav(pcm);
    return { base64: wav.toString("base64"), format: "wav" };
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
