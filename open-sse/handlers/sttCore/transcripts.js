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

// https://developers.deepgram.com/docs/{diarization,utterances,multichannel}
export function deepgramTranscript(data, { format, fields }) {
  const raw = data.results?.channels;
  if (!Array.isArray(raw) || !raw.length) throw invalidTranscript();
  const multi = fields.multichannel === "true";
  if (multi && Number.isInteger(data.metadata?.channels) && data.metadata.channels !== raw.length) {
    throw invalidTranscript("Provider omitted requested audio channels");
  }
  const speakers = fields.diarize === "true" || !!fields.diarize_model;
  const detailed = format === "verbose_json" || speakers || fields.timestamp_granularities || multi;
  const channels = raw.map((channel, index) => {
    const primary = channel?.alternatives?.[0];
    if (typeof primary?.transcript !== "string") throw invalidTranscript();
    const result = { index, text: primary.transcript };
    if (detailed) {
      if (Number.isFinite(primary.confidence)) result.confidence = primary.confidence;
      if (typeof channel.detected_language === "string") result.language = channel.detected_language;
      if (primary.words != null) {
        if (!Array.isArray(primary.words) || !primary.words.every(w => timed(w) && typeof w.word === "string")) throw invalidTranscript();
        result.words = primary.words;
      }
      if (result.text && !result.words?.length && (multi || fields.timestamp_granularities?.includes("word"))) {
        throw invalidTranscript("Provider omitted requested word timings");
      }
    }
    return result;
  });
  const text = channels.map(c => c.text).filter(Boolean).join("\n");
  if (!detailed) return plainTranscript(text, format);
  const result = { text };
  if (Number.isFinite(data.metadata?.duration)) result.duration = data.metadata.duration;
  if (multi || channels.length > 1) result.channels = channels;
  else {
    if (channels[0].words) result.words = channels[0].words;
    if (channels[0].language) result.language = channels[0].language;
  }
  const utterances = data.results.utterances;
  if (utterances != null && !Array.isArray(utterances)) throw invalidTranscript();
  if (utterances?.length) {
    result.segments = utterances.map((entry, id) => {
      if (!timed(entry) || typeof entry.transcript !== "string") throw invalidTranscript();
      const segment = { id, start: entry.start, end: entry.end, text: entry.transcript };
      if (Number.isInteger(entry.channel)) segment.channel = entry.channel;
      if (Number.isInteger(entry.speaker)) segment.speaker = entry.speaker;
      if (Number.isFinite(entry.confidence)) segment.confidence = entry.confidence;
      return segment;
    });
  } else if (format === "verbose_json" || fields.timestamp_granularities?.includes("segment") || speakers) {
    result.segments = [];
    for (const channel of channels) {
      for (const segment of wordSegments(channel.words || [], false)) {
        segment.id = result.segments.length;
        if (result.channels) segment.channel = channel.index;
        result.segments.push(segment);
      }
    }
    if (text && !result.segments.length) throw invalidTranscript("Provider omitted requested segment timings");
  }
  if (speakers && text && !result.segments?.some(segment => segment.speaker != null)
    && !channels.some(channel => channel.words?.some(word => Number.isInteger(word.speaker)))) {
    throw invalidTranscript("Provider omitted requested speaker labels");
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
  if (!Array.isArray(words) || words.some(w => typeof w?.text !== "string")) throw invalidTranscript("Scribe omitted requested word timing data");
  if (text && !words.some(w => w.type !== "spacing" && timed(w))) throw invalidTranscript("Scribe omitted requested timestamps");
  if (text && fields.diarize === "true" && !words.some(w => w.speaker_id != null)) throw invalidTranscript("Scribe omitted requested speaker labels");
  if (text && fields.timestamps_granularity === "character" && !words.some(w => Array.isArray(w.characters) && w.characters.some(timed))) {
    throw invalidTranscript("Scribe omitted requested character timings");
  }
  const result = { text, words, language_code, audio_duration_secs };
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
