// TTS provider registry
import googleTts from "./googleTts.js";
import edgeTts, { fetchEdgeTtsVoices } from "./edgeTts.js";
import localDevice, { fetchLocalDeviceVoices } from "./localDevice.js";
import elevenlabs, { fetchElevenLabsVoices } from "./elevenlabs.js";
import openai from "./openai.js";
import openrouter from "./openrouter.js";
import gemini, { fetchGeminiVoices } from "./gemini.js";
import xiaomiMimo from "./xiaomi-mimo.js";
import selfhostedTts from "./selfhostedTts.js";
import ollamaLocal from "./ollamaLocal.js";
import { FORMAT_HANDLERS } from "./genericFormats.js";
import { getTtsTransport, parseModelVoice } from "./_base.js";
import { getProviderModels } from "../../config/providerModels.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";

// Special providers with custom synthesize() logic
const SPECIAL_ADAPTERS = {
  "google-tts": googleTts,
  "edge-tts": edgeTts,
  "local-device": localDevice,
  elevenlabs,
  openai,
  openrouter,
  gemini,
  "xiaomi-mimo": xiaomiMimo,
  "selfhosted-tts": selfhostedTts,
  "ollama-local": ollamaLocal,
};

export function getTtsAdapter(provider) {
  return SPECIAL_ADAPTERS[provider] || null;
}

// Generic config-driven dispatcher (uses ttsConfig.format)
export async function synthesizeViaConfig(provider, text, model, credentials, options = {}) {
  const cfg = PROVIDER_MEDIA[provider]?.ttsConfig;
  if (!cfg) return null;
  const handler = FORMAT_HANDLERS[cfg.format];
  if (!handler) return null;
  const apiKey = credentials?.apiKey;
  if (cfg.authType !== "none" && !apiKey) throw new Error(`${provider} API key required`);
  const registeredModels = (getProviderModels(provider) || []).filter(m => (m.kind || m.type) === "tts");
  const ttsModels = registeredModels.length > 0 ? registeredModels : cfg.models || [];
  const defaultModel = ttsModels[0]?.id || "";
  const defaultVoice = typeof options.voice === "string" ? options.voice.trim() : "";
  const { modelId, voiceId } = parseModelVoice(model, defaultModel, defaultVoice, ttsModels);
  return handler({ baseUrl: cfg.baseUrl, apiKey, text, modelId, voiceId, ...getTtsTransport(credentials, options) });
}

// Voice fetchers (used by /api/media-providers/tts/voices route)
export const VOICE_FETCHERS = {
  "edge-tts": fetchEdgeTtsVoices,
  "local-device": fetchLocalDeviceVoices,
  elevenlabs: fetchElevenLabsVoices,
  gemini: fetchGeminiVoices,
};

// Re-export for backward compat
export { fetchEdgeTtsVoices, fetchLocalDeviceVoices, fetchElevenLabsVoices, fetchGeminiVoices };
