// OpenAI TTS — model format: "tts-model/voice"
import { openAIKeyMediaHeaders, PUBLIC_API_ORIGINS } from "../../config/clientVersions.js";
import { Buffer } from "node:buffer";
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { getProviderModels } from "../../config/providerModels.js";
import { OPENAI_SPEECH_MIME_TYPES } from "../../config/mediaConfig.js";
import { createErrorResult } from "../../utils/error.js";
import { HTTP_STATUS } from "../../config/runtimeConfig.js";
import { MediaBodyError } from "../../utils/mediaBody.js";
import { discardTtsBody, getTtsTransport, readTtsBuffer, readTtsJson, streamingTtsAudio } from "./_base.js";

const DEFAULT_TTS_MODEL = PROVIDER_MEDIA["openai"]?.ttsConfig?.defaultModel;
const SPEECH_MODELS = new Set(getProviderModels("openai").filter(entry => (entry.kind || entry.type) === "tts").map(entry => entry.id));

const invalidSpeech = (message, param) => ({
  ...createErrorResult(HTTP_STATUS.BAD_REQUEST, message, null, { param }), localFailure: true,
});

export default {
  async synthesize(text, model, credentials, responseFormat, options = {}) {
    const { fetch, signal } = getTtsTransport(credentials, options);
    if (!credentials?.apiKey) throw new Error("No OpenAI API key configured");

    let ttsModel = DEFAULT_TTS_MODEL;
    let voice = "alloy";
    if (model && model.includes("/")) {
      const parts = model.split("/");
      if (parts.length === 2) [ttsModel, voice] = parts;
    } else if (SPEECH_MODELS.has(model) || (typeof options.voice === "string" && options.voice.trim())) {
      // A separate voice option disambiguates an explicit (possibly
      // unregistered) model from the legacy bare-voice model string.
      ttsModel = model;
      voice = typeof options.voice === "string" ? options.voice.trim() : "";
    } else if (model) {
      voice = model;
    }
    if (!ttsModel) {
      return invalidSpeech("Select an explicit OpenAI TTS model and voice; this Speech endpoint has no active default model.", "model");
    }
    if (!voice) return invalidSpeech("voice must be a nonempty string", "voice");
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
      body: JSON.stringify({ model: ttsModel, voice, input: text, response_format: format }),
    });
    if (!res.ok) {
      const err = await readTtsJson(res, signal).catch(() => { signal?.throwIfAborted(); return {}; });
      throw new Error(err?.error?.message || `OpenAI TTS failed: ${res.status}`);
    }
    const contentType = res.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (contentType && !contentType.startsWith("audio/") && !["application/octet-stream", "binary/octet-stream"].includes(contentType)) {
      discardTtsBody(res);
      throw new MediaBodyError("invalid_media_body", "Upstream returned a non-audio Speech response");
    }
    if (responseFormat && responseFormat !== "json") {
      const streaming = await streamingTtsAudio(res, format, signal, 1, OPENAI_SPEECH_MIME_TYPES[format]);
      if (streaming) return streaming;
    }
    const buf = await readTtsBuffer(res, signal);
    if (!buf.length) throw new MediaBodyError("invalid_media_body", "Upstream returned empty audio");
    return { base64: Buffer.from(buf).toString("base64"), format };
  },
};
