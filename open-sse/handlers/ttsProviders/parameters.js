import { OPENAI_SPEECH_MIME_TYPES } from "../../config/mediaConfig.js";
import { createErrorResult } from "../../utils/error.js";

const OPENAI_FORMATS = Object.keys(OPENAI_SPEECH_MIME_TYPES);
const STANDARD_FORMATS = ["mp3", "opus", "pcm", "wav"];
const WAV = ["wav"];
const MP3 = ["mp3"];
const MINIMAX_FORMATS = [...STANDARD_FORMATS, "flac"];
const ELEVEN_ENCODING = /^(?:mp3_(?:22050_32|24000_48|44100_(?:32|64|96|128|192))|opus_48000_(?:32|64|96|128|192)|(?:pcm|wav)_(?:8000|16000|22050|24000|32000|44100|48000))$/;
const FORMATS = {
  openai: OPENAI_FORMATS, "selfhosted-tts": OPENAI_FORMATS, deepgram: OPENAI_FORMATS,
  elevenlabs: STANDARD_FORMATS, "fish-audio": STANDARD_FORMATS,
  minimax: MINIMAX_FORMATS, "minimax-cn": MINIMAX_FORMATS,
  gemini: ["wav", "pcm"], "xiaomi-mimo": WAV, coqui: WAV, tortoise: WAV, huggingface: WAV,
  nvidia: ["wav", "mp3"],
};

export function invalidSpeech(message, param) {
  return { ...createErrorResult(400, message, null, { param, code: "invalid_request_error" }), localFailure: true };
}

export function speechParameters(provider, model, responseFormat, body) {
  if (body.stream_format != null && (body.stream_format !== "audio" || responseFormat === "json")) {
    return invalidSpeech("Only binary audio streaming is supported", "stream_format");
  }
  if (body.output_format != null && provider !== "elevenlabs") return invalidSpeech("Use response_format to select an audio encoding", "output_format");
  const directed = provider === "gemini" || provider === "xiaomi-mimo";
  const openai = provider === "openai" || provider === "selfhosted-tts";
  const minimax = provider === "minimax" || provider === "minimax-cn";
  const fish = provider === "fish-audio";
  if (body.style && !directed) return invalidSpeech("This speech provider does not support style instructions", "style");
  if (body.language && !directed && !fish && provider !== "elevenlabs" && provider !== "deepgram") {
    return invalidSpeech("This speech provider does not support a language override", "language");
  }
  if (body.instructions != null && !(directed || openai || provider === "ollama-local")) {
    return invalidSpeech("This speech provider does not support instructions", "instructions");
  }
  if (provider !== "elevenlabs") {
    for (const key of ["language_code", "voice_settings", "apply_text_normalization", "previous_text", "next_text", "pronunciation_dictionary_locators"]) {
      if (body[key] != null) return invalidSpeech(`${key} requires ElevenLabs speech`, key);
    }
  }
  if (provider !== "deepgram" && (body.expressivity != null || body.normalize_volume != null)) {
    return invalidSpeech("This control requires Deepgram Flux speech", body.expressivity != null ? "expressivity" : "normalize_volume");
  }
  if (body.seed != null && provider !== "elevenlabs") return invalidSpeech("This speech provider does not support seed", "seed");
  if (!fish) {
    for (const key of ["temperature", "top_p", "latency", "normalize", "prosody", "volume"]) {
      if (body[key] != null) return invalidSpeech(`Unsupported speech option: ${key}`, key);
    }
  }
  if (!fish && provider !== "deepgram" && body.sample_rate != null) return invalidSpeech("Unsupported speech sample rate", "sample_rate");
  if (provider !== "deepgram" && body.bit_rate != null) return invalidSpeech("Unsupported speech bit rate", "bit_rate");
  // Ollama and OpenRouter have independent per-model defaults and validators.
  if (provider === "ollama-local") return { responseFormat: responseFormat ?? "wav" };
  const formats = Object.hasOwn(FORMATS, provider) ? FORMATS[provider] : MP3;
  if (provider !== "openrouter" && responseFormat != null && responseFormat !== "json" && !formats.includes(responseFormat)) {
    return invalidSpeech(`Supported speech formats: ${formats.join(", ")}, json`, "response_format");
  }
  if (provider === "google-tts" && body.input?.trim().length > 200) {
    return invalidSpeech("Google Translate speech accepts at most 200 characters per request", "input");
  }
  if (provider === "edge-tts" && (!/^[a-z]{2,3}-[a-z0-9]+(?:-[a-z0-9]+)+$/i.test(model) || (body.voice != null && body.voice !== model))) {
    return invalidSpeech("Select the Edge voice ID as the speech model", "voice");
  }
  if (provider === "google-tts" && body.voice != null && body.voice !== model) {
    return invalidSpeech("Google Translate speech uses its language selector, not a Cloud TTS voice", "voice");
  }
  if (provider === "selfhosted-tts" && (model.startsWith("/") || model.endsWith("/") || model.includes("//"))) {
    return invalidSpeech("Select a speech model and a nonempty optional voice", "model");
  }
  if (provider === "openai" && /(?:^|-)realtime(?:-|$)/i.test(model.split("/", 1)[0])) {
    return invalidSpeech("Realtime speech requires a Realtime session, not the file speech endpoint", "model");
  }
  const customVoice = provider === "openai" && typeof body.voice?.id === "string" && body.voice.id.trim();
  if (!customVoice && body.voice !== undefined && (typeof body.voice !== "string" || !body.voice.trim())) {
    return invalidSpeech("voice must be a nonempty string", "voice");
  }
  const options = {};
  if (body.instructions != null) {
    if (typeof body.instructions !== "string" || (provider === "openai" && /^tts-1(?:-hd)?(?:\/|$)/.test(model))) {
      return invalidSpeech("instructions require a compatible speech model", "instructions");
    }
    if (directed) options.style = [body.style, body.instructions].filter(Boolean).join(" ");
    else options.instructions = body.instructions;
  }
  if (provider === "deepgram") {
    const deepgram = deepgramSpeechOptions(model, body, responseFormat);
    if (deepgram.success === false) return deepgram;
    options.deepgram = deepgram;
  } else if (fish) {
    const controls = fishOptions(model, body);
    if (controls.success === false) return controls;
    options.fish = controls;
  } else if (body.speed != null && provider !== "elevenlabs") {
    if (!(openai || minimax)) return invalidSpeech("This speech model does not support numeric speed", "speed");
    const [min, max] = openai ? [0.25, 4] : [0.5, 2];
    if (!Number.isFinite(body.speed) || body.speed < min || body.speed > max) return invalidSpeech(`speed must be between ${min} and ${max}`, "speed");
    options.speed = body.speed;
  }
  if (provider === "elevenlabs") {
    const eleven = elevenLabsOptions(model, body);
    if (eleven.success === false) return eleven;
    options.elevenLabs = eleven;
    if (body.output_format != null) {
      if (typeof body.output_format !== "string" || !ELEVEN_ENCODING.test(body.output_format)) {
        return invalidSpeech("Select a supported ElevenLabs MP3, Opus, PCM or WAV encoding", "output_format");
      }
      const encoding = body.output_format.split("_", 1)[0];
      if (responseFormat != null && responseFormat !== "json" && responseFormat !== encoding) {
        return invalidSpeech("Conflicting speech response and output formats", "output_format");
      }
      responseFormat ??= encoding;
      options.elevenOutputFormat = body.output_format;
    }
  }
  return { responseFormat: responseFormat ?? (provider === "openrouter" ? null : formats[0]), options };
}

// https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech
function fishOptions(model, body) {
  const options = {};
  if (body.language) {
    if (!/^[a-z0-9_-]{1,35}$/i.test(body.language)) return invalidSpeech("Expected a Fish language tag", "language");
    options.language = body.language;
  }
  for (const key of ["temperature", "top_p", "sample_rate", "latency", "normalize"]) {
    const value = body[key];
    if (value == null) continue;
    const valid = key === "normalize" ? typeof value === "boolean"
      : key === "latency" ? ["low", "balanced", "normal"].includes(value)
        : key === "sample_rate" ? Number.isSafeInteger(value) && value > 0
          : Number.isFinite(value) && value >= 0 && value <= 1;
    if (!valid) return invalidSpeech(`Invalid Fish Audio ${key}`, key);
    options[key] = value;
  }
  const input = body.prosody ?? {};
  if (typeof input !== "object" || Array.isArray(input)) return invalidSpeech("Expected a Fish Audio prosody object", "prosody");
  const id = model.split("/", 1)[0];
  const free = id.endsWith("-free");
  if (input.normalize_loudness != null) {
    if (typeof input.normalize_loudness !== "boolean" || id === "s1") return invalidSpeech("Loudness normalization requires an S2 voice model", "prosody.normalize_loudness");
    options.prosody = { normalize_loudness: input.normalize_loudness };
  }
  for (const key of ["speed", "volume"]) {
    const value = input[key] ?? body[key];
    if (value == null) continue;
    if ((body[key] != null && body[key] !== value) || !Number.isFinite(value)
      || (key === "speed" && (value < 0.5 || value > 2)) || (free && value !== (key === "speed" ? 1 : 0))) {
      return invalidSpeech(`Invalid or unsupported Fish Audio ${key}`, key);
    }
    (options.prosody ??= {})[key] = value;
  }
  return options;
}

// https://developers.deepgram.com/docs/flux-tts/batch
// https://developers.deepgram.com/docs/tts-voice-controls
export function deepgramSpeechOptions(model, body, responseFormat = body.responseFormat) {
  const match = /^(flux|aura-2|aura)-([a-z0-9]+)-([a-z]{2})$/.exec(model);
  if (!match || match[2] === "general" || (body.voice != null && body.voice.trim() !== model)) {
    return invalidSpeech("Select an Aura or Flux voice as the Deepgram model", "model");
  }
  const [, family, , language] = match;
  if (body.language && body.language.toLowerCase() !== language) return invalidSpeech("The voice ID selects the spoken language", "language");
  const flux = family === "flux";
  const query = {};
  const format = responseFormat && responseFormat !== "json" ? responseFormat : "mp3";
  if (body.sample_rate != null) {
    const rates = format === "pcm" || format === "wav"
      ? (flux ? [8000, 16000, 24000, 32000, 44100, 48000] : [8000, 16000, 24000, 32000, 48000])
      : flux && format === "flac" ? [8000, 16000, 22050, 32000, 48000]
        : !flux && format === "mp3" ? [22050] : !flux && format === "opus" ? [48000] : [];
    if (!rates.includes(body.sample_rate)) return invalidSpeech("Unsupported sample rate for this Deepgram encoding", "sample_rate");
    query.sample_rate = body.sample_rate;
  }
  if (body.bit_rate != null) {
    const rates = flux ? [8000, 16000, 24000, 32000, 40000, 48000] : [32000, 48000];
    if (format !== "mp3" || !rates.includes(body.bit_rate)) return invalidSpeech("Expected an applicable Deepgram MP3 bit rate", "bit_rate");
    query.bit_rate = body.bit_rate;
  }
  if (body.speed != null) {
    if (!flux && (family !== "aura-2" || !["en", "es"].includes(language))) {
      return invalidSpeech("Speed requires a Flux voice or English/Spanish Aura-2", "speed");
    }
    const [min, max] = !flux ? [0.7, 1.5] : language === "en" ? [0.5, 1.5] : [0.85, 1.15];
    if (!Number.isFinite(body.speed) || body.speed < min || body.speed > max || (flux && !Number.isInteger(body.speed * 20))) {
      return invalidSpeech(`Expected speed between ${min} and ${max}${flux ? " in 0.05 increments" : ""}`, "speed");
    }
    query.speed = body.speed;
  }
  if (body.expressivity != null) {
    if (!flux || !Number.isInteger(body.expressivity) || Math.abs(body.expressivity) > 2) {
      return invalidSpeech("Flux expressivity must be an integer from -2 to 2", "expressivity");
    }
    query.expressivity = body.expressivity;
  }
  if (body.normalize_volume != null) {
    if (!flux || typeof body.normalize_volume !== "boolean") return invalidSpeech("Flux normalize_volume must be a boolean", "normalize_volume");
    query.normalize_volume = body.normalize_volume;
  }
  return { flux, query };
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
  const language = body.language_code ?? body.language;
  if (body.language && body.language_code != null && body.language !== body.language_code) {
    return invalidSpeech("Conflicting language and language_code", "language_code");
  }
  if (language || body.language_code != null) {
    if (typeof language !== "string" || !/^[a-z]{2}$/i.test(language) || name === "eleven_multilingual_v2") {
      return invalidSpeech("language requires a two-letter code and a compatible ElevenLabs model", "language");
    }
    options.language_code = language;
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
    if (input.speed != null && body.speed != null && input.speed !== body.speed) {
      return invalidSpeech("Conflicting speed and voice_settings.speed", "voice_settings.speed");
    }
    const settings = {};
    for (const key of ["stability", "similarity_boost", "style", "speed", "use_speaker_boost", "clone_strength"]) {
      const value = key === "speed" ? input.speed ?? body.speed : input[key];
      if (value == null) continue;
      const valid = key === "use_speaker_boost" ? typeof value === "boolean"
        : Number.isFinite(value) && (key === "speed" ? value >= 0.7 && value <= 1.2 : value >= 0 && value <= 1);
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
