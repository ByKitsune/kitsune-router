// OpenAI TTS — model format: "tts-model/voice"
import { openAIKeyMediaHeaders, PUBLIC_API_ORIGINS } from "../../config/clientVersions.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { getProviderModels } from "../../config/providerModels.js";
import { OPENAI_SPEECH_MIME_TYPES } from "../../config/mediaConfig.js";
import { audioRejection } from "../audioTransport.js";
import { invalidSpeech } from "./parameters.js";
import { getTtsTransport, responseToBase64 } from "./_base.js";

const DEFAULT_TTS_MODEL = PROVIDER_MEDIA["openai"]?.ttsConfig?.defaultModel;
const SPEECH_MODELS = new Set(getProviderModels("openai").filter(entry => (entry.kind || entry.type) === "tts").map(entry => entry.id));

export default {
  async synthesize(text, model, credentials, responseFormat, options = {}) {
    const { fetch, signal } = getTtsTransport(credentials, options);
    if (!credentials?.apiKey) throw new Error("No OpenAI API key configured");

    let ttsModel = DEFAULT_TTS_MODEL;
    let voice = "alloy";
    if (model && model.includes("/")) {
      const parts = model.split("/");
      if (parts.length === 2) [ttsModel, voice] = parts;
    } else if (SPEECH_MODELS.has(model) || options.voice) {
      // A separate voice option disambiguates an explicit (possibly
      // unregistered) model from the legacy bare-voice model string.
      ttsModel = model;
      voice = typeof options.voice === "string" ? options.voice.trim()
        : typeof options.voice?.id === "string" && options.voice.id.trim() ? { id: options.voice.id.trim() } : "";
    } else if (model) {
      voice = model;
    }
    if (!ttsModel) {
      return invalidSpeech("Select an explicit OpenAI TTS model and voice; this Speech endpoint has no active default model.", "model");
    }
    if (!voice) return invalidSpeech("voice must be a nonempty string", "voice");
    if (options.audio) options.audio.model = ttsModel;
    const format = responseFormat === undefined || responseFormat === "json" ? "mp3" : responseFormat;
    if (typeof format !== "string" || !Object.hasOwn(OPENAI_SPEECH_MIME_TYPES, format)) {
      return invalidSpeech("Unsupported OpenAI Speech response_format", "response_format");
    }

    const baseUrl = (credentials.baseUrl || PUBLIC_API_ORIGINS.openai).replace(/\/+$/, "");
    const url = `${baseUrl}/v1/audio/speech`;
    const res = await fetch(url, {
      signal,
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${credentials.apiKey}`, ...openAIKeyMediaHeaders("openai", credentials, url) },
      body: JSON.stringify({ model: ttsModel, voice, input: text, response_format: format, speed: options.speed, instructions: options.instructions }),
    });
    if (!res.ok) return audioRejection(res, "OpenAI Speech", options);
    return responseToBase64(res, format, signal, responseFormat, 1, options.audio);
  },
};
