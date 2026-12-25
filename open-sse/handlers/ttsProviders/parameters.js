import { OPENAI_SPEECH_MIME_TYPES } from "../../config/mediaConfig.js";
import { createErrorResult } from "../../utils/error.js";

const OPENAI_FORMATS = Object.keys(OPENAI_SPEECH_MIME_TYPES);
const STANDARD_FORMATS = ["mp3", "opus", "pcm", "wav"];
const WAV = ["wav"];
const MP3 = ["mp3"];
const FORMATS = {
  openai: OPENAI_FORMATS, "selfhosted-tts": OPENAI_FORMATS, deepgram: OPENAI_FORMATS,
  elevenlabs: STANDARD_FORMATS, "fish-audio": STANDARD_FORMATS,
  gemini: ["wav", "pcm"], "xiaomi-mimo": WAV, coqui: WAV, tortoise: WAV, huggingface: WAV,
  nvidia: ["wav", "mp3"],
};

export function invalidSpeech(message, param) {
  return { ...createErrorResult(400, message, null, { param, code: "invalid_request_error" }), localFailure: true };
}

export function speechParameters(provider, model, responseFormat, body) {
  // Ollama and OpenRouter have independent per-model defaults and validators.
  if (provider === "ollama-local") return { responseFormat: responseFormat ?? "wav" };
  const formats = Object.hasOwn(FORMATS, provider) ? FORMATS[provider] : MP3;
  if (provider !== "openrouter" && responseFormat != null && responseFormat !== "json" && !formats.includes(responseFormat)) {
    return invalidSpeech(`Supported speech formats: ${formats.join(", ")}, json`, "response_format");
  }
  if (body.output_format != null) return invalidSpeech("Use response_format to select an audio encoding", "output_format");
  if (provider === "openai" && /(?:^|-)realtime(?:-|$)/i.test(model.split("/", 1)[0])) {
    return invalidSpeech("Realtime speech requires a Realtime session, not the file speech endpoint", "model");
  }
  const customVoice = provider === "openai" && typeof body.voice?.id === "string" && body.voice.id.trim();
  if (!customVoice && body.voice !== undefined && (typeof body.voice !== "string" || !body.voice.trim())) {
    return invalidSpeech("voice must be a nonempty string", "voice");
  }
  if (body.stream_format != null && body.stream_format !== "audio") return invalidSpeech("Only binary audio streaming is supported", "stream_format");
  const options = {};
  if (provider === "openai" || provider === "selfhosted-tts") {
    if (body.speed != null) {
      if (!Number.isFinite(body.speed) || body.speed < 0.25 || body.speed > 4) return invalidSpeech("speed must be between 0.25 and 4", "speed");
      options.speed = body.speed;
    }
    if (body.instructions != null) {
      if (typeof body.instructions !== "string" || (provider === "openai" && /^tts-1(?:-hd)?(?:\/|$)/.test(model))) {
        return invalidSpeech("instructions require a compatible speech model", "instructions");
      }
      options.instructions = body.instructions;
    }
  }
  if (provider === "elevenlabs") {
    const eleven = elevenLabsOptions(model, body);
    if (eleven.success === false) return eleven;
    options.elevenLabs = eleven;
  }
  return { responseFormat: responseFormat ?? (provider === "openrouter" ? null : formats[0]), options };
}

// https://elevenlabs.io/docs/api-reference/text-to-speech/convert
// Copy only supported voice controls, never caller-supplied auth, URLs, body
// overrides, effects, request IDs or arbitrary nested provider data.
function elevenLabsOptions(model, body) {
  const options = {};
  const [name, pathVoice, extra] = model.split("/", 3);
  if (!name || extra !== undefined || name.startsWith("scribe_")) return invalidSpeech("Expected an ElevenLabs speech model/voice pair", "model");
  const voice = pathVoice ?? (name.startsWith("eleven_") ? body.voice?.trim() : name);
  if (!voice || !/^[A-Za-z0-9_-]+$/.test(voice)) return invalidSpeech("Select an ElevenLabs voice ID", "voice");
  if (body.language) {
    if (typeof body.language !== "string" || !/^[a-z]{2}$/i.test(body.language) || name === "eleven_multilingual_v2") {
      return invalidSpeech("language requires a two-letter code and a compatible ElevenLabs model", "language");
    }
    options.language_code = body.language;
  }
  if (body.seed != null) {
    if (!Number.isInteger(body.seed) || body.seed < 0 || body.seed > 4294967295) return invalidSpeech("Invalid ElevenLabs seed", "seed");
    options.seed = body.seed;
  }
  for (const key of ["previous_text", "next_text", "apply_text_normalization"]) {
    if (body[key] == null) continue;
    if (typeof body[key] !== "string" || (key === "apply_text_normalization" && !["auto", "on", "off"].includes(body[key]))) {
      return invalidSpeech(`Invalid ElevenLabs ${key}`, key);
    }
    options[key] = body[key];
  }
  if (body.voice_settings != null || body.speed != null) {
    const input = body.voice_settings ?? {};
    if (!input || typeof input !== "object" || Array.isArray(input)) return invalidSpeech("Expected a voice settings object", "voice_settings");
    const settings = {};
    for (const key of ["stability", "similarity_boost", "style", "speed", "use_speaker_boost", "clone_strength"]) {
      const value = key === "speed" ? input.speed ?? body.speed : input[key];
      if (value == null) continue;
      const valid = key === "use_speaker_boost" ? typeof value === "boolean"
        : Number.isFinite(value) && (key === "speed" ? value > 0 : value >= 0 && value <= 1);
      if (!valid) return invalidSpeech(`Invalid voice setting: ${key}`, `voice_settings.${key}`);
      settings[key] = value;
    }
    if (Object.keys(settings).length) options.voice_settings = settings;
  }
  const locators = body.pronunciation_dictionary_locators;
  if (locators != null) {
    if (!Array.isArray(locators) || locators.length > 3 || locators.some(item => typeof item?.pronunciation_dictionary_id !== "string"
      || !item.pronunciation_dictionary_id.trim() || (item.version_id != null && typeof item.version_id !== "string"))) {
      return invalidSpeech("Expected up to three pronunciation dictionary locators", "pronunciation_dictionary_locators");
    }
    options.pronunciation_dictionary_locators = locators.map(({ pronunciation_dictionary_id, version_id }) => ({ pronunciation_dictionary_id, version_id }));
  }
  return options;
}
