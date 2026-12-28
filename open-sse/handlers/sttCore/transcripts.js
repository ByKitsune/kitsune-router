import { MediaBodyError } from "../../utils/mediaBody.js";

const TRANSCRIPT_TYPES = {
  json: "application/json", text: "text/plain; charset=utf-8",
  srt: "application/x-subrip; charset=utf-8", vtt: "text/vtt; charset=utf-8",
};

export function invalidTranscript(message = "Invalid transcription provider response") {
  return new MediaBodyError("invalid_media_body", message);
}

export function transcriptResponse(value, format = "json") {
  const contentType = TRANSCRIPT_TYPES[format] || TRANSCRIPT_TYPES.json;
  return { success: true, response: new Response(typeof value === "string" ? value : JSON.stringify(value), {
    headers: { "Content-Type": contentType, "Access-Control-Allow-Origin": "*", "X-Content-Type-Options": "nosniff" },
  }) };
}

export function plainTranscript(text, format) {
  if (typeof text !== "string") throw invalidTranscript();
  return format === "text" ? transcriptResponse(text, format) : transcriptResponse({ text });
}

function timed(item) {
  return Number.isFinite(item?.start) && Number.isFinite(item?.end) && item.start >= 0 && item.end >= item.start;
}

const nonempty = text => typeof text === "string" && !!text.trim();
const probability = value => Number.isFinite(value) && value >= 0 && value <= 1;
const index = value => Number.isSafeInteger(value) && value >= 0;

export function validTimedText(entry, key) {
  return timed(entry) && nonempty(entry[key]);
}

export function validDiarizedSegment(segment) {
  return validTimedText(segment, "text") && nonempty(segment.speaker);
}

export function huggingFaceTranscript(data, format, requestedTiming) {
  if (!requestedTiming) return plainTranscript(data.text, format);
  if (typeof data.text !== "string" || !Array.isArray(data.chunks) || (data.text && !data.chunks.length)) {
    throw invalidTranscript("Hugging Face omitted requested chunk timings");
  }
  const segments = data.chunks.map((chunk, id) => {
    if (!Array.isArray(chunk?.timestamp) || chunk.timestamp.length !== 2) throw invalidTranscript();
    const segment = { id, text: chunk.text, start: chunk.timestamp[0], end: chunk.timestamp[1] };
    if (!validTimedText(segment, "text")) throw invalidTranscript("Invalid Hugging Face chunk timings");
    return segment;
  });
  return transcriptResponse({ text: data.text, segments });
}

// Protobuf Duration on the generateContent JSON wire, not milliseconds.
function offset(value) {
  if (typeof value !== "string" || !/^\d{1,12}(?:\.\d{1,9})?s$/.test(value)) throw invalidTranscript("Invalid Gemini word offset");
  return Number(value.slice(0, -1));
}

export function geminiTranscript(data, { format, fields, audioTranscriptionConfig: config }) {
  const candidate = (data.response ?? data).candidates?.[0];
  const parts = candidate?.content?.parts;
  const finish = candidate?.finishReason ?? candidate?.finish_reason;
  if (!Array.isArray(parts) || (finish != null && finish !== "STOP")) throw invalidTranscript();
  const turns = [];
  const textParts = [];
  for (const part of parts) {
    if (part?.thought) continue;
    // Dedicated models can return the same text twice, or an empty text
    // part next to the actual transcript. Prefer the structured turn once.
    const turn = part?.audioTranscription ?? part?.audio_transcription;
    if (turn !== undefined) {
      if (!nonempty(turn?.text)) throw invalidTranscript("Invalid Gemini transcription turn");
      turns.push(turn);
    } else if (typeof part?.text === "string") textParts.push(part.text);
  }
  if (!turns.length) {
    const text = textParts.join("");
    if (config?.wordTimestamp || !text.trim()) throw invalidTranscript();
    return plainTranscript(text, format);
  }
  const text = turns.map(turn => turn.text.trim()).join(" ");
  if (!config?.wordTimestamp) return plainTranscript(text, format);
  const result = { text };
  const segmentOutput = format !== "json" || config.diarization || fields.timestamp_granularities?.includes("segment");
  const wordOutput = format === "verbose_json" || fields.timestamp_granularities?.includes("word");
  if (segmentOutput) result.segments = [];
  if (wordOutput) result.words = [];
  for (const turn of turns) {
    if (!Array.isArray(turn.words) || !turn.words.length) throw invalidTranscript("Gemini omitted requested word timings");
    const speaker = turn.speakerLabel ?? turn.speaker_label;
    const language = turn.languageCode ?? turn.language_code;
    if ((config.diarization && !nonempty(speaker)) || (language != null && !nonempty(language))) throw invalidTranscript();
    const labels = {};
    if (config.diarization) labels.speaker = speaker;
    if (language) labels.language = language;
    let start;
    let end;
    for (const item of turn.words) {
      const word = { word: item?.word, start: offset(item?.startOffset ?? item?.start_offset), end: offset(item?.endOffset ?? item?.end_offset) };
      if (!validTimedText(word, "word") || (start !== undefined && word.start < start)) throw invalidTranscript();
      start ??= word.start;
      end = Math.max(end ?? 0, word.end);
      if (wordOutput) result.words.push(Object.assign(word, labels));
    }
    if (segmentOutput) result.segments.push({ id: result.segments.length, text: turn.text, start, end, ...labels });
  }
  return transcriptResponse(result);
}

// Group only adjoining native timed words. Never interpolate missing offsets,
// treat a channel index as a speaker, or extend a cue into the following turn.
function wordSegments(words, scribe) {
  const segments = [];
  let turn;
  let pieces = [];
  let spacing = "";
  for (const word of words) {
    if (scribe && word.type === "spacing") { spacing = word.text; continue; }
    if (!timed(word)) throw invalidTranscript("Provider returned incomplete word timestamps");
    const speaker = (scribe ? word.speaker_id : word.speaker) ?? undefined;
    const text = scribe ? word.text : word.punctuated_word || word.word;
    if (!turn || speaker !== turn.speaker || word.start - turn.start >= 6 || /[.!?。！？]$/u.test(pieces.at(-1))) {
      if (turn) turn.text = pieces.join("");
      turn = { id: segments.length, start: word.start, end: word.end };
      if (speaker !== undefined) turn.speaker = speaker;
      segments.push(turn);
      pieces = [text];
    } else {
      turn.end = Math.max(turn.end, word.end);
      pieces.push(spacing || " ", text);
    }
    spacing = "";
  }
  if (turn) turn.text = pieces.join("");
  return segments;
}

function deepgramWords(words) {
  if (!Array.isArray(words) || words.some(word => !validTimedText(word, "word")
    || (word.speaker != null && !index(word.speaker)) || (word.language != null && !nonempty(word.language))
    || (word.punctuated_word != null && typeof word.punctuated_word !== "string")
    || (word.confidence != null && !probability(word.confidence))
    || (word.speaker_confidence != null && !probability(word.speaker_confidence)))) throw invalidTranscript();
  return words;
}

function copyLanguages(target, source) {
  for (const key of ["languages", "languages_hinted"]) {
    if (source[key] == null) continue;
    if (!Array.isArray(source[key]) || !source[key].every(nonempty)) throw invalidTranscript();
    target[key] = source[key];
  }
}

// Native utterances can be interleaved. Associate each with its actual
// channel; derive a missing channel's cues only from its own timed words.
function deepgramSegments(utterances, channels, speakers, separate) {
  if (utterances != null && !Array.isArray(utterances)) throw invalidTranscript();
  const perChannel = channels.map(() => []);
  for (const entry of utterances ?? []) {
    const channel = entry?.channel ?? (channels.length === 1 ? 0 : undefined);
    if (!validTimedText(entry, "transcript") || !index(channel) || !channels[channel]?.text
      || (entry.speaker != null && !index(entry.speaker)) || (entry.confidence != null && !probability(entry.confidence))) {
      throw invalidTranscript("Invalid Deepgram utterance");
    }
    const segment = { start: entry.start, end: entry.end, text: entry.transcript };
    if (separate || entry.channel != null) segment.channel = channel;
    if (entry.speaker != null) segment.speaker = entry.speaker;
    if (entry.confidence != null) segment.confidence = entry.confidence;
    copyLanguages(segment, entry);
    perChannel[channel].push(segment);
  }
  const segments = [];
  for (const channel of channels) {
    if (!channel.text) continue;
    let turns = perChannel[channel.index];
    if (!turns.length || (speakers && turns.some(turn => turn.speaker == null))) {
      turns = wordSegments(channel.words ?? [], false);
      if (!turns.length) throw invalidTranscript("Provider omitted requested segment timings");
      if (separate) for (const turn of turns) turn.channel = channel.index;
    }
    if (speakers && turns.some(turn => turn.speaker == null)) throw invalidTranscript("Provider omitted requested speaker labels");
    for (const turn of turns) segments.push(turn);
  }
  segments.sort((a, b) => a.start - b.start);
  for (let id = 0; id < segments.length; id++) segments[id].id = id;
  return segments;
}

// https://developers.deepgram.com/docs/{multichannel,language-detection,multilingual-code-switching}
export function deepgramTranscript(data, { format, fields }) {
  const raw = data.results?.channels;
  if (!Array.isArray(raw) || !raw.length || raw.length > 20) throw invalidTranscript();
  const multi = fields.multichannel === "true";
  const { duration, channels: count } = data.metadata ?? {};
  if (multi && count != null && count !== raw.length) throw invalidTranscript("Provider omitted requested audio channels");
  if (duration != null && (!Number.isFinite(duration) || duration < 0)) throw invalidTranscript();
  const speakers = fields.diarize === "true" || !!fields.diarize_model;
  const segments = format === "verbose_json" || speakers || fields.utterances === "true" || fields.timestamp_granularities?.includes("segment");
  const wordTimes = fields.timestamp_granularities?.includes("word");
  const detailed = format !== "text" && (segments || wordTimes || multi || fields.language === "multi" || fields.detect_language);
  const channels = raw.map((channel, position) => {
    const primary = channel?.alternatives?.[0];
    if (typeof primary?.transcript !== "string") throw invalidTranscript();
    const result = { index: position, text: primary.transcript };
    if (!detailed) return result;
    if (primary.confidence != null) {
      if (!probability(primary.confidence)) throw invalidTranscript();
      result.confidence = primary.confidence;
    }
    if (channel.detected_language != null) {
      if (!nonempty(channel.detected_language)) throw invalidTranscript();
      result.language = channel.detected_language;
    }
    if (channel.language_confidence != null) {
      if (!probability(channel.language_confidence)) throw invalidTranscript();
      result.language_confidence = channel.language_confidence;
    }
    copyLanguages(result, primary);
    if (primary.words != null) result.words = deepgramWords(primary.words);
    if (result.text && !result.words?.length && (multi || wordTimes)) throw invalidTranscript("Provider omitted requested word timings");
    return result;
  });
  const text = channels.map(c => c.text).filter(Boolean).join("\n");
  if (!detailed) return plainTranscript(text, format);
  const result = { text };
  if (duration != null) result.duration = duration;
  if (multi || channels.length > 1) {
    result.channels = channels;
    if (wordTimes) {
      // Preserve channel-order text as well as a synchronized OpenAI timeline.
      result.words = [];
      for (const channel of channels) {
        for (const word of channel.words ?? []) result.words.push({ ...word, channel: channel.index });
      }
      result.words.sort((a, b) => a.start - b.start);
    }
  } else {
    const channel = channels[0];
    for (const key of ["words", "language", "language_confidence", "languages", "languages_hinted"]) {
      if (channel[key] !== undefined) result[key] = channel[key];
    }
  }
  if (segments || data.results.utterances?.length) {
    result.segments = deepgramSegments(data.results.utterances, channels, speakers, !!result.channels);
  }
  return transcriptResponse(result);
}

function subtitleTime(seconds, vtt) {
  const ms = Math.round(seconds * 1000);
  const pad = value => String(value).padStart(2, "0");
  return `${pad(Math.floor(ms / 3600000))}:${pad(Math.floor(ms / 60000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}${vtt ? "." : ","}${String(ms % 1000).padStart(3, "0")}`;
}

// Render the requested container from Scribe's documented word timings. No
// undocumented export tag, implicit paid add-on or plain-text fallback.
function subtitles(segments, format) {
  const vtt = format === "vtt";
  const cues = segments.map(({ id, start, end, text, speaker }) => {
    const label = speaker == null ? "" : `${speaker}: `;
    const content = (label + text).replace(/[\r\n]+/g, " ").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    return `${id + 1}\n${subtitleTime(start, vtt)} --> ${subtitleTime(end, vtt)}\n${content}\n\n`;
  });
  return transcriptResponse((vtt ? "WEBVTT\n\n" : "") + cues.join(""), format);
}

export function scribeTranscript(data, { format, fields }) {
  const { text, words, language_code, audio_duration_secs } = data;
  if (typeof text !== "string") throw invalidTranscript();
  if (!fields.timestamps_granularity || fields.timestamps_granularity === "none") return plainTranscript(text, format);
  if (!Array.isArray(words)) throw invalidTranscript("Scribe omitted requested word timing data");
  let hasSpeech = false;
  for (const word of words) {
    if (typeof word?.text !== "string") throw invalidTranscript();
    if (word.type === "spacing") continue;
    if (!timed(word)) throw invalidTranscript("Scribe omitted requested timestamps");
    hasSpeech = true;
    if (word.type === "audio_event") continue;
    if (fields.diarize === "true" && !nonempty(word.speaker_id)) throw invalidTranscript("Scribe omitted requested speaker labels");
    if (fields.timestamps_granularity === "character" && (!Array.isArray(word.characters) || !word.characters.length
      || word.characters.some(char => !timed(char) || typeof char.text !== "string"))) {
      throw invalidTranscript("Scribe omitted requested character timings");
    }
  }
  if (text && !hasSpeech) throw invalidTranscript("Scribe omitted requested timestamps");
  const result = { text, words, language_code, audio_duration_secs };
  if (probability(data.language_probability)) result.language_probability = data.language_probability;
  if (format !== "json" || fields.timestamp_granularities?.includes("segment")) {
    const segments = wordSegments(words, true);
    if (text && !segments.length) throw invalidTranscript("Scribe omitted requested segment timings");
    if (format === "srt" || format === "vtt") return subtitles(segments, format);
    result.segments = segments;
    if (typeof language_code === "string") result.language = language_code;
    if (Number.isFinite(audio_duration_secs)) result.duration = audio_duration_secs;
  }
  return transcriptResponse(result);
}
