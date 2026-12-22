// OpenRouter Speech (#6049). Retain the old event-stream reader for relays.
import { Buffer } from "node:buffer";
import { openRouterSpeech } from "../../providers/metadata/openrouterSpeech.js";
import { OPENAI_SPEECH_MIME_TYPES } from "../../config/mediaConfig.js";
import { createErrorResult } from "../../utils/error.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { discardTtsBody, getTtsTransport, parseModelVoice, readTtsBuffer, readTtsJson, streamingTtsAudio, ttsBodyChunks } from "./_base.js";
import { createSSEParser, parseSSEEvent } from "../../utils/sse.js";
import { MediaBodyError } from "../../utils/mediaBody.js";

const TTS_CFG = PROVIDER_MEDIA["openrouter"]?.ttsConfig || {};

const models = new Map(openRouterSpeech.map(model => [model.id, model]));

export default {
  async synthesize(text, model, credentials, responseFormat, options = {}) {
    const { fetch, signal } = getTtsTransport(credentials, options);
    if (!credentials?.apiKey) throw new Error("No OpenRouter API key configured");

    // vendor/model and vendor/model/voice must not be mistaken for a bare voice.
    const [vendor, slug] = model?.split("/", 2) || [];
    const explicit = vendor && slug ? [vendor + "/" + slug] : [];
    const { modelId, voiceId } = parseModelVoice(model, TTS_CFG.defaultModel, "", explicit);
    const entry = models.get(modelId);
    const voice = voiceId || options.voice?.trim() || entry?.voices[0] || (modelId.startsWith("openai/") ? "alloy" : undefined);
    const formats = entry?.formats || ["mp3", "pcm", "wav"];
    const format = responseFormat == null || responseFormat === "json" ? formats[0] : responseFormat;
    if (!formats.includes(format)) {
      return { ...createErrorResult(400, "Unsupported OpenRouter Speech response_format", null, { param: "response_format" }), localFailure: true };
    }

    const res = await fetch(TTS_CFG.baseUrl, {
      signal,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${credentials.apiKey}`,
        ...(TTS_CFG.headers || {}),
      },
      body: JSON.stringify({ model: modelId, input: text, voice, response_format: format }),
    });

    if (!res.ok) {
      const err = await readTtsJson(res, signal).catch(() => { signal?.throwIfAborted(); return {}; });
      throw new Error(err?.error?.message || `OpenRouter TTS failed: ${res.status}`);
    }

    const type = res.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
    if (type?.startsWith("audio/") || type === "application/octet-stream" || type === "binary/octet-stream") {
      if (responseFormat !== "json") {
        const mime = type.startsWith("audio/") ? res.headers.get("content-type") : OPENAI_SPEECH_MIME_TYPES[format];
        const stream = await streamingTtsAudio(res, format, signal, 1, mime);
        if (stream) return stream;
      }
      const audio = await readTtsBuffer(res, signal);
      if (!audio.length) throw new MediaBodyError("invalid_media_body", "OpenRouter returned empty audio");
      return { base64: audio.toString("base64"), format };
    }
    if (type && type !== "text/event-stream" && type !== "text/plain") {
      discardTtsBody(res);
      throw new MediaBodyError("invalid_media_body", "OpenRouter returned a non-audio response");
    }

    const parser = createSSEParser();
    const chunks = [];
    let complete = false;
    const invalid = () => new MediaBodyError("invalid_media_body", "Invalid OpenRouter audio stream");
    const consume = events => {
      for (const event of events) {
        let value;
        try { value = parseSSEEvent(event); } catch { throw invalid(); }
        if (value.done) { complete = true; return true; }
        if (value.error) throw invalid();
        const choice = value.choices?.[0];
        const encoded = choice?.delta?.audio?.data;
        if (encoded) {
          if (typeof encoded !== "string") throw invalid();
          const bytes = Buffer.from(encoded, "base64");
          const canonical = bytes.toString("base64");
          if (encoded !== canonical && encoded !== canonical.replace(/=+$/, "")) throw invalid();
          chunks.push(bytes);
        }
        if (choice?.finish_reason === "stop") complete = true;
      }
      return false;
    };
    for await (const value of ttsBodyChunks(res, signal)) if (consume(parser.feed(value))) break;
    consume(parser.end());

    if (!complete || !chunks.length) throw invalid();
    return { base64: Buffer.concat(chunks).toString("base64"), format: "wav" };
  },
};
