// Xiaomi MiMo TTS — via OpenAI-compatible chat completions (non-streaming).
// Docs: https://mimo.mi.com/docs/zh-CN/quick-start/usage-guide/audio/speech-synthesis-v2.5
// Message contract: target text in `role: assistant` content, style/voice
// instructions in `role: user` content. Voice is selected via the top-level
// `audio.voice` field (NOT embedded in the model name).
import { getTtsTransport, parseModelVoice, readTtsJson } from "./_base.js";
import { audioRejection } from "../audioTransport.js";

const DEFAULT_MODEL = "mimo-v2.5-tts";
const DEFAULT_VOICE = "mimo_default";

export default {
  synthesize(text, model, credentials, responseFormat, options = {}) {
    if (!credentials?.apiKey) throw new Error("xiaomi-mimo API key required");
    return synthesizeMiMo(text, model, credentials.apiKey, options.style, options.language, optionsWithVoice(credentials, options));
  },
};

function optionsWithVoice(credentials, options) {
  return { ...getTtsTransport(credentials, options), voice: options.voice };
}

export async function synthesizeMiMo(text, model, apiKey, style, language, options = {}) {
  const { fetch, signal } = getTtsTransport({ apiKey }, options);
  const { modelId, voiceId } = parseModelVoice(model, DEFAULT_MODEL, options.voice?.trim() || DEFAULT_VOICE, [DEFAULT_MODEL]);
  if (options.audio) options.audio.model = modelId;

  // Language and style are soft instructions → prepend as a role:user message.
  // MiMo auto-detects the spoken language of the text; the hint only nudges it
  // (e.g. "Speak in English.") and is independent of the chosen voice.
  const instructions = [];
  if (language) instructions.push(`Speak in ${language}.`);
  if (style) instructions.push(style);

  const messages = [{ role: "assistant", content: text }];
  if (instructions.length) messages.unshift({ role: "user", content: instructions.join(" ") });

  const res = await fetch("https://api.xiaomimimo.com/v1/chat/completions", {
    signal,
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: modelId,
      stream: false,
      messages,
      audio: {
        format: "wav",
        voice: voiceId || DEFAULT_VOICE,
      },
    }),
  });

  if (!res.ok) return audioRejection(res, "MiMo Speech", options);
  const data = await readTtsJson(res, signal, options.audio);
  const choice = data?.choices?.[0];
  const audio = choice?.message?.audio;
  if (!audio?.data || (choice.finish_reason != null && choice.finish_reason !== "stop") || (audio.format != null && audio.format !== "wav")) {
    throw new Error("MiMo TTS returned incomplete or unexpected speech audio");
  }
  return { base64: audio.data, format: "wav" };
}
