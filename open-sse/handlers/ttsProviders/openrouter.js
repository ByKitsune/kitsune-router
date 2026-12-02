// OpenRouter TTS — via chat completions + audio modality (SSE stream)
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { getTtsTransport, readTtsJson, ttsBodyChunks } from "./_base.js";
import { createSSEParser, parseSSEEvent } from "../../utils/sse.js";
import { MediaBodyError } from "../../utils/mediaBody.js";

const TTS_CFG = PROVIDER_MEDIA["openrouter"]?.ttsConfig || {};

export default {
  async synthesize(text, model, credentials, _responseFormat, options = {}) {
    const { fetch, signal } = getTtsTransport(credentials, options);
    if (!credentials?.apiKey) throw new Error("No OpenRouter API key configured");

    // model format: "tts-model/voice" e.g. "openai/gpt-4o-mini-tts/alloy"
    let ttsModel = TTS_CFG.defaultModel;
    let voice = "alloy";
    if (model && model.includes("/")) {
      const lastSlash = model.lastIndexOf("/");
      const maybVoice = model.slice(lastSlash + 1);
      const maybeModel = model.slice(0, lastSlash);
      if (maybeModel.includes("/")) {
        ttsModel = maybeModel;
        voice = maybVoice;
      } else {
        voice = model;
      }
    } else if (model) {
      voice = model;
    }

    const res = await fetch(TTS_CFG.baseUrl, {
      signal,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${credentials.apiKey}`,
        ...(TTS_CFG.headers || {}),
      },
      body: JSON.stringify({
        model: ttsModel,
        modalities: ["text", "audio"],
        audio: { voice, format: "wav" },
        stream: true,
        messages: [{ role: "user", content: text }],
      }),
    });

    if (!res.ok) {
      const err = await readTtsJson(res, signal).catch(() => { signal?.throwIfAborted(); return {}; });
      throw new Error(err?.error?.message || `OpenRouter TTS failed: ${res.status}`);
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
