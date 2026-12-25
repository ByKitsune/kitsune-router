import { createErrorResult } from "../../utils/error.js";
import { getProviderModels } from "../../config/providerModels.js";

const JSON_TEXT = ["json", "text"];
const TIMED = [...JSON_TEXT, "verbose_json"];
const SUBTITLES = [...TIMED, "srt", "vtt"];
const DIARIZED = [...JSON_TEXT, "diarized_json"];
const ARRAYS = new Set(["timestamp_granularities", "keywords", "languages", "include", "known_speaker_names", "known_speaker_references"]);
const SCALARS = new Set([
  "model", "language", "response_format", "temperature", "prompt", "stream", "chunking_strategy",
  "diarize", "diarize_model", "multichannel", "timestamps_granularity", "with_timestamps",
  "num_speakers", "diarization_threshold", "tag_audio_events", "seed",
]);
const BOOLS = new Set(["stream", "diarize", "multichannel", "with_timestamps", "tag_audio_events"]);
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
    const key = name.endsWith("[]") ? name.slice(0, -2) : name;
    if (ARRAYS.has(key)) {
      if (typeof value !== "string" || !value.trim()) return invalid(key);
      (fields[key] ??= []).push(value);
    } else if (SCALARS.has(name)) {
      if (typeof value !== "string" || fields[name] !== undefined) return invalid(name);
      fields[name] = name === "prompt" ? value : value.trim();
      if (BOOLS.has(name) && !["true", "false"].includes(fields[name])) return invalid(name, `${name} must be true or false`);
    }
  }
  if (!file) return invalid("file", "Missing required field: file");
  if (!model || typeof model !== "string" || !model.trim()) return invalid("model", "Missing model");
  if (!cfg) return invalid("model", "This provider does not support file transcription");
  const format = fields.response_format ?? "json";
  const deepgram = cfg.format === "deepgram";
  const scribe = cfg.format === "elevenlabs-stt";
  const openai = provider === "openai" && cfg.format === "openai";
  const gpt = openai && OPENAI_FILE_MODELS.has(model);
  const diarized = openai && model === GPT_DIARIZE;
  const hints = openai && model === GPT_FILE;
  const timestamps = fields.timestamp_granularities;
  if (openai && /(?:^|-)realtime(?:-|$)|(?:^|-)live(?:-|$)/i.test(model)) {
    return invalid("model", "Realtime transcription requires a live session. Select a file transcription model.");
  }
  if (cfg.format === "gemini-stt") {
    if (/(?:^|-)live(?:-|$)/i.test(model)) return invalid("model", "Gemini Live requires a bidirectional WebSocket. Select a recorded-audio model for file transcription.");
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(model)) return invalid("model");
  }
  if (scribe && !SCRIBE_MODELS.has(model)) return invalid("model", "Select a recorded Scribe model for file transcription");
  const supported = deepgram || provider === "groq" ? TIMED
    : diarized ? DIARIZED : gpt ? ["json"]
      : cfg.format === "openai" || scribe ? SUBTITLES
        : cfg.format === "nvidia-asr" ? TIMED : JSON_TEXT;
  if (!supported.includes(format)) return invalid("response_format", `Supported transcription formats: ${supported.join(", ")}`);
  if (fields.stream === "true" && !gpt) return invalid("stream", "Streaming file transcription requires an OpenAI GPT transcription model");
  if (timestamps) {
    if (!timestamps.every(value => value === "word" || value === "segment")) return invalid("timestamp_granularities");
    if (!scribe && !deepgram && (cfg.format !== "openai" || format !== "verbose_json")) {
      return invalid("timestamp_granularities", "Timestamp granularities require a compatible model and response_format=verbose_json");
    }
  }
  if (fields.temperature && !inRange(fields.temperature, 0, scribe ? 2 : 1)) return invalid("temperature");
  if (fields.diarize !== undefined && !deepgram && !scribe) return invalid("diarize", "This provider does not support diarize");
  if (fields.diarize_model !== undefined && !deepgram) return invalid("diarize_model");
  if (fields.multichannel !== undefined && !deepgram) return invalid("multichannel");
  for (const field of ["timestamps_granularity", "with_timestamps", "num_speakers", "diarization_threshold", "tag_audio_events"]) {
    if (fields[field] !== undefined && !scribe) return invalid(field, `${field} requires a Scribe transcription model`);
  }
  if (deepgram) {
    if (/^aura-/i.test(model)) return invalid("model", "Aura is a speech synthesis model, not a file transcriber");
    if (fields.diarize_model !== undefined) {
      if (!["latest", "v1", "v2"].includes(fields.diarize_model)) return invalid("diarize_model", "diarize_model must be latest, v1 or v2");
      if (fields.diarize !== undefined) return invalid("diarize", "Specify either diarize or diarize_model, not both");
    }
    if ((fields.diarize === "true" || fields.diarize_model) && /^whisper(?:-|$)/i.test(model)) {
      return invalid("model", "Deepgram Whisper does not support diarization. Select a Nova model.");
    }
    if (format === "text" && (fields.multichannel === "true" || fields.diarize === "true" || fields.diarize_model || timestamps)) {
      return invalid("response_format", "Use json or verbose_json for channel, speaker or timestamp data");
    }
  }
  if (scribe) {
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
  if (fields.languages && (!hints || fields.language || !fields.languages.every(code => /^[a-z]{2}$/i.test(code)))) {
    return invalid("languages", "Use languages[] with two-letter codes for GPT Transcribe, without language");
  }
  if (fields.keywords && (!hints || fields.keywords.some(term => /[<>\r\n]/.test(term)))) return invalid("keywords");
  if (hints && fields.language) {
    if (!/^[a-z]{2}$/i.test(fields.language)) return invalid("language");
    fields.languages = [fields.language];
    delete fields.language;
  }
  if (fields.include && (!gpt || diarized || fields.include.some(item => item !== "logprobs"))) return invalid("include");
  if (fields.chunking_strategy !== undefined && (!gpt || fields.chunking_strategy !== "auto")) return invalid("chunking_strategy", "Only automatic GPT transcription chunking is supported");
  const names = fields.known_speaker_names;
  const references = fields.known_speaker_references;
  if (names || references) {
    if (!diarized || format !== "diarized_json" || names?.length !== references?.length || names.length > 4) return invalid("known_speaker_names", "Supply up to four matching speaker names and audio references for diarized_json");
    if (references.some(audio => !/^data:audio\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/]+={0,2}$/i.test(audio))) return invalid("known_speaker_references");
  }
  if (fields.prompt && (diarized || scribe)) return invalid("prompt", "This transcription model does not accept prompt");
  return { file, format, fields };
}
