import { createErrorResult } from "../../utils/error.js";
import { getProviderModels } from "../../config/providerModels.js";
import { isAudioBase64 } from "../audioTransport.js";

const JSON_TEXT = ["json", "text"];
const TIMED = [...JSON_TEXT, "verbose_json"];
const SUBTITLES = [...TIMED, "srt", "vtt"];
const DIARIZED = [...JSON_TEXT, "diarized_json"];
const ARRAYS = new Set([
  "timestamp_granularities", "keywords", "languages", "include", "known_speaker_names", "known_speaker_references",
  "detect_language", "language_hint", "secondary_language_codes",
]);
const DEEPGRAM_FLAGS = ["smart_format", "punctuate", "utterances"];
const SCRIBE_FLAGS = ["with_timestamps", "tag_audio_events", "no_verbatim"];
const BOOLS = new Set(["stream", "diarize", "multichannel", "return_timestamps", ...DEEPGRAM_FLAGS, ...SCRIBE_FLAGS]);
const SCALARS = new Set([
  "model", "language", "response_format", "temperature", "prompt", "chunking_strategy", ...BOOLS,
  "diarize_model", "timestamps_granularity", "num_speakers", "diarization_threshold", "seed",
  "language_code", "numbers_format", "file_format", "use_multi_channel", "multichannel_output_style",
]);
const LANGUAGE_TAG = /^[a-z]{2,3}(?:-[a-z0-9]{2,8}){0,3}$/i;
const GPT_LANGUAGE = /^(?:[a-z]{2,3}|zh-(?:cn|tw|hk))$/i;
const VAD_FIELD = /^chunking_strategy\[(type|prefix_padding_ms|silence_duration_ms|threshold)\]$/;
const GPT_FILE = "gpt-transcribe";
const GPT_DIARIZE = "gpt-4o-transcribe-diarize";
const OPENAI_FILE_MODELS = new Set([GPT_FILE, GPT_DIARIZE, "gpt-4o-transcribe", "gpt-4o-mini-transcribe", "gpt-4o-mini-transcribe-2025-12-15"]);
const SCRIBE_MODELS = new Set(getProviderModels("elevenlabs").filter(m => m.kind === "stt").map(m => m.id));

function invalid(param, message = `Invalid transcription parameter: ${param}`) {
  return { ...createErrorResult(400, message, null, { param, code: "invalid_request_error" }), localFailure: true };
}

function inRange(value, min, max, integer = false) {
  return (integer ? /^\d+$/ : /^(?:\d+(?:\.\d*)?|\.\d+)$/).test(value) && Number(value) >= min && Number(value) <= max;
}

// HF's task endpoint is not its OpenAI proxy. There is no language override
// or word-alignment option in the native ASR schema.
function checkHuggingFace(model, fields, format) {
  if (!/^(?:\w[\w.-]{0,95}\/)?\w[\w.-]{0,95}$/.test(model) || /--|\.\.|[.-](?:\/|$)|\.git$/.test(model)) {
    return invalid("model", "Expected a Hugging Face model or namespace/model");
  }
  if (getProviderModels("huggingface").some(entry => entry.id === model && entry.kind !== "stt")) {
    return invalid("model", "Select a speech recognition model");
  }
  if (fields.language && fields.language !== "auto") return invalid("language", "Hugging Face ASR selects the language automatically");
  if (fields.timestamp_granularities?.includes("word")) return invalid("timestamp_granularities", "Hugging Face ASR supports segment timestamps only");
  if (format === "verbose_json" || fields.timestamp_granularities) {
    if (fields.return_timestamps === "false") return invalid("return_timestamps", "Conflicting transcription timestamp options");
    fields.return_timestamps = "true";
  }
  if (format === "text" && fields.return_timestamps === "true") return invalid("response_format", "Use JSON for transcription timings");
}

// The dedicated file models consume only audio; general-purpose Gemini uses
// the existing text prompt. Never send an audio file to a Live-only model.
function geminiFileOptions(model, fields, format) {
  const { language, languages, keywords, timestamp_granularities: timestamps } = fields;
  const options = {};
  if (language && languages) return invalid("languages", "Specify language or languages[], not both");
  if (language && language !== "auto") options.languageCodes = [language];
  if (languages) options.languageCodes = languages;
  if (options.languageCodes?.some(code => !LANGUAGE_TAG.test(code))) return invalid(languages ? "languages" : "language");
  if (keywords) {
    if (keywords.length > 1000) return invalid("keywords", "Gemini accepts at most 1000 vocabulary terms");
    options.customVocabulary = keywords;
  }
  if (format === "diarized_json" && fields.diarize === "false") return invalid("diarize");
  if (format === "diarized_json" || fields.diarize === "true") options.diarization = true;
  if (timestamps || options.diarization || format === "verbose_json") options.wordTimestamp = true;
  if (options.wordTimestamp && format === "text") return invalid("response_format", "Use JSON for speaker labels and timing data");
  if (options.wordTimestamp && keywords && model === "gemini-3.5-transcribe") {
    return invalid("keywords", "This model cannot combine vocabulary with timestamps or diarization");
  }
  return options;
}

function checkDeepgram(model, fields, format) {
  if (/^(?:aura|flux)-/i.test(model)) return invalid("model", "Select a Deepgram recorded-audio model");
  if (fields.diarize_model !== undefined) {
    if (!["latest", "v1", "v2"].includes(fields.diarize_model)) return invalid("diarize_model", "diarize_model must be latest, v1 or v2");
    if (fields.diarize !== undefined) return invalid("diarize", "Specify either diarize or diarize_model, not both");
  }
  const speakers = fields.diarize === "true" || fields.diarize_model;
  if (speakers && /^whisper(?:-|$)/i.test(model)) return invalid("model", "Deepgram Whisper does not support diarization. Select a Nova model.");
  if (format === "text" && (fields.multichannel === "true" || speakers || fields.timestamp_granularities || fields.utterances === "true")) {
    return invalid("response_format", "Use json or verbose_json for channel, speaker or timestamp data");
  }
  const detection = fields.detect_language;
  const fixed = fields.language && fields.language !== "auto";
  if (detection) {
    const boolean = detection.length === 1 && ["true", "false"].includes(detection[0]);
    if ((!boolean && detection.some(value => !LANGUAGE_TAG.test(value))) || (fixed && detection[0] !== "false")
      || (fields.language === "auto" && detection[0] === "false")) return invalid("detect_language");
  }
  if (fields.language === "multi") {
    if (!/^nova-[23](?:-|$)/.test(model)) return invalid("language", "Multilingual file transcription requires Nova-2 or Nova-3");
  } else if (fixed && !LANGUAGE_TAG.test(fields.language)) return invalid("language");
  if (fields.language_hint && (fields.language !== "multi" || model !== "nova-3" || fields.language_hint.some(code => !LANGUAGE_TAG.test(code)))) {
    return invalid("language_hint", "Language hints require Nova-3 with language=multi and language tags");
  }
  if (fields.punctuate === "false") {
    if (fields.smart_format === "true") return invalid("punctuate", "Smart formatting requires punctuation");
    fields.smart_format = "false";
  }
}

// Normalize only known fields, once per incoming form. Never copy an unrelated
// upload or a client-supplied storage URL, callback or credential to an upstream.
export function transcriptionParameters(provider, model, formData, cfg) {
  const fields = Object.create(null);
  let file;
  for (const [name, value] of formData) {
    if (name === "file") {
      if (file || typeof value?.arrayBuffer !== "function" || !value.size) return invalid(name, "Expected a single nonempty audio file");
      file = value;
      continue;
    }
    // OpenAI SDKs encode multipart objects as name[field], not JSON.
    const vad = VAD_FIELD.exec(name);
    if (vad) {
      const field = vad[1];
      const options = fields.vad ??= Object.create(null);
      if (typeof value !== "string" || options[field] !== undefined) return invalid("chunking_strategy");
      options[field] = value;
      continue;
    }
    const key = name.endsWith("[]") ? name.slice(0, -2) : name;
    if (ARRAYS.has(key)) {
      if (typeof value !== "string" || !value.trim()) return invalid(key);
      (fields[key] ??= []).push(value);
    } else if (SCALARS.has(name)) {
      if (typeof value !== "string" || fields[name] !== undefined) return invalid(name);
      fields[name] = name === "prompt" ? value : value.trim();
      if (BOOLS.has(name) && !["true", "false"].includes(fields[name])) return invalid(name, `${name} must be true or false`);
    } else if (name.includes("[")) {
      const field = name.slice(0, name.indexOf("["));
      if (ARRAYS.has(field) || SCALARS.has(field) || field === "file") return invalid(field);
    }
  }
  if (!file) return invalid("file", "Missing required field: file");
  if (!model || typeof model !== "string" || !model.trim()) return invalid("model", "Missing model");
  if (!cfg) return invalid("model", "This provider does not support file transcription");
  const format = fields.response_format ?? "json";
  const deepgram = cfg.format === "deepgram";
  const hf = cfg.format === "huggingface-asr";
  const scribe = cfg.format === "elevenlabs-stt";
  const gemini = cfg.format === "gemini-stt";
  const geminiFile = gemini && ["gemini-3.5-transcribe", "gemini-transcribe-1"].includes(model);
  const openai = provider === "openai" && cfg.format === "openai";
  const gpt = openai && OPENAI_FILE_MODELS.has(model);
  const diarized = openai && model === GPT_DIARIZE;
  const hints = openai && model === GPT_FILE;
  const timestamps = fields.timestamp_granularities;
  if (openai && /(?:^|-)realtime(?:-|$)|(?:^|-)live(?:-|$)/i.test(model)) {
    return invalid("model", "Realtime transcription requires a live session. Select a file transcription model.");
  }
  if (gemini) {
    if (/(?:^|-)live(?:-|$)/i.test(model)) return invalid("model", "Gemini Live requires a bidirectional WebSocket. Select a recorded-audio model for file transcription.");
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(model)) return invalid("model");
  }
  if (scribe && !SCRIBE_MODELS.has(model)) return invalid("model", "Select a recorded Scribe model for file transcription");
  const supported = geminiFile ? [...TIMED, "diarized_json"] : deepgram || hf || provider === "groq" ? TIMED
    : diarized ? DIARIZED : gpt ? ["json"]
      : cfg.format === "openai" || scribe ? SUBTITLES
        : cfg.format === "nvidia-asr" ? TIMED : JSON_TEXT;
  if (!supported.includes(format)) return invalid("response_format", `Supported transcription formats: ${supported.join(", ")}`);
  if (fields.stream === "true" && !gpt) return invalid("stream", "Streaming file transcription requires an OpenAI GPT transcription model");
  if (timestamps) {
    if (!timestamps.every(value => value === "word" || value === "segment")) return invalid("timestamp_granularities");
    if (!scribe && !deepgram && !hf && !geminiFile && (cfg.format !== "openai" || format !== "verbose_json")) {
      return invalid("timestamp_granularities", "Timestamp granularities require a compatible model and response_format=verbose_json");
    }
  }
  if (fields.temperature !== undefined && (deepgram || cfg.format === "assemblyai" || geminiFile || !inRange(fields.temperature, 0, scribe || gemini ? 2 : 1))) {
    return invalid("temperature");
  }
  if (fields.prompt && (diarized || scribe || deepgram || hf || geminiFile || cfg.format === "assemblyai")) return invalid("prompt", "This transcription model does not accept prompt");
  if (fields.diarize !== undefined && !deepgram && !scribe && !geminiFile) return invalid("diarize", "This provider does not support diarize");
  if (fields.return_timestamps !== undefined && !hf) return invalid("return_timestamps");
  if (hf) {
    const failure = checkHuggingFace(model, fields, format);
    if (failure) return failure;
  }
  if (deepgram) {
    const failure = checkDeepgram(model, fields, format);
    if (failure) return failure;
  } else {
    for (const field of ["diarize_model", "multichannel", "language_hint", "detect_language", ...DEEPGRAM_FLAGS]) {
      if (fields[field] !== undefined) return invalid(field, `${field} requires Deepgram file transcription`);
    }
  }
  if (fields.use_multi_channel !== undefined || fields.multichannel_output_style !== undefined) {
    return invalid("use_multi_channel", "This route does not support Scribe per-channel billing or output");
  }
  for (const field of ["timestamps_granularity", "num_speakers", "diarization_threshold", "seed", "language_code", "secondary_language_codes", "numbers_format", "file_format", ...SCRIBE_FLAGS]) {
    if (fields[field] !== undefined && !scribe) return invalid(field, `${field} requires a Scribe transcription model`);
  }
  if (scribe) {
    if (fields.language_code !== undefined) {
      if (!fields.language_code || (fields.language && fields.language !== fields.language_code)) return invalid("language_code");
      fields.language = fields.language_code;
    }
    if (fields.secondary_language_codes && (model !== "scribe_v3" || fields.secondary_language_codes.some(code => !/^[a-z]{2,3}$/i.test(code)))) {
      return invalid("secondary_language_codes", "Secondary language codes require Scribe v3 and two- or three-letter language codes");
    }
    if (fields.numbers_format !== undefined && (model !== "scribe_v3" || !["digits", "words"].includes(fields.numbers_format))) return invalid("numbers_format");
    if (fields.no_verbatim !== undefined && model === "scribe_v1") return invalid("no_verbatim");
    if (fields.file_format !== undefined && !["other", "pcm_s16le_16"].includes(fields.file_format)) return invalid("file_format");
    if (fields.file_format === "pcm_s16le_16" && file.size % 2) return invalid("file", "Raw 16-bit audio requires complete samples");
    if (fields.language && fields.language !== "auto" && !/^[a-z]{2,3}$/i.test(fields.language)) return invalid("language");
    if (fields.seed !== undefined && !inRange(fields.seed, 0, 2147483647, true)) return invalid("seed");
    if (fields.num_speakers !== undefined && !inRange(fields.num_speakers, 1, 32, true)) return invalid("num_speakers");
    if (fields.diarization_threshold !== undefined && (!inRange(fields.diarization_threshold, 0, 1) || fields.num_speakers)) {
      return invalid("diarization_threshold", "Choose a diarization threshold between 0 and 1 or num_speakers, not both");
    }
    if (fields.num_speakers || fields.diarization_threshold) {
      if (fields.diarize === "false") return invalid("diarize", "Speaker controls require diarization");
      fields.diarize = "true";
    }
    // Scribe documents timestamps_granularity, not with_timestamps or seg_json.
    const granularity = fields.timestamps_granularity;
    if (granularity !== undefined && !["word", "character", "none"].includes(granularity)) return invalid("timestamps_granularity");
    const timed = timestamps || !JSON_TEXT.includes(format) || fields.diarize === "true" || fields.with_timestamps === "true";
    if ((granularity === "none" && timed) || (fields.with_timestamps === "false" && (timed || (granularity && granularity !== "none")))) {
      return invalid("timestamps_granularity", "Conflicting transcription timestamp options");
    }
    if (format === "text" && (timed || (granularity && granularity !== "none"))) return invalid("response_format", "Plain text cannot carry requested timestamps or speakers");
    if (fields.with_timestamps === "false") fields.timestamps_granularity = "none";
    else if (timed) fields.timestamps_granularity ??= "word";
  }
  const audioTranscriptionConfig = geminiFile ? geminiFileOptions(model, fields, format) : null;
  if (audioTranscriptionConfig?.success === false) return audioTranscriptionConfig;
  if (!geminiFile && fields.languages && (!hints || fields.language || fields.languages.some(code => !GPT_LANGUAGE.test(code)))) {
    return invalid("languages", "Use supported GPT Transcribe language codes in languages[], without language");
  }
  if (!geminiFile && fields.keywords && (!hints || fields.keywords.some(term => /[<>\r\n]/.test(term)))) return invalid("keywords");
  if (hints && fields.language) {
    if (!GPT_LANGUAGE.test(fields.language)) return invalid("language");
    fields.languages = [fields.language];
    delete fields.language;
  }
  if (fields.include && (!gpt || diarized || fields.include.some(item => item !== "logprobs"))) return invalid("include");
  if (fields.chunking_strategy !== undefined && (!gpt || fields.chunking_strategy !== "auto" || fields.vad)) return invalid("chunking_strategy");
  if (fields.vad) {
    if (!gpt || fields.vad.type !== "server_vad") return invalid("chunking_strategy", "Expected a GPT server_vad chunking strategy");
    const { threshold, prefix_padding_ms, silence_duration_ms } = fields.vad;
    if ((threshold !== undefined && !inRange(threshold, 0, 1))
      || (prefix_padding_ms !== undefined && !inRange(prefix_padding_ms, 0, Number.MAX_SAFE_INTEGER, true))
      || (silence_duration_ms !== undefined && !inRange(silence_duration_ms, 0, Number.MAX_SAFE_INTEGER, true))) {
      return invalid("chunking_strategy", "Expected nonnegative integer milliseconds and a threshold between 0 and 1");
    }
  }
  const names = fields.known_speaker_names;
  const references = fields.known_speaker_references;
  if (names || references) {
    if (!diarized || format !== "diarized_json" || names?.length !== references?.length || names.length > 4) return invalid("known_speaker_names", "Supply up to four matching speaker names and audio references for diarized_json");
    if (references.some(audio => !/^data:audio\/[a-z0-9.+-]+;base64,/i.test(audio) || !isAudioBase64(audio.slice(audio.indexOf(",") + 1)))) {
      return invalid("known_speaker_references");
    }
  }
  return { file, format, fields, audioTranscriptionConfig };
}
