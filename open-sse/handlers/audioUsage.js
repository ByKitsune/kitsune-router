import { geminiUsageMetadata, reportedUsageCost, toOpenAIUsage } from "../translator/concerns/usage.js";
import { ollamaUsage } from "../translator/concerns/ollamaUsage.js";
import { hasIncurredUsage } from "../utils/incurredUsage.js";
import { mergeUsageSnapshot } from "../utils/usageTracking.js";

const count = value => {
  if (typeof value === "string" && /^\d{1,16}$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
};
const amount = value => Number.isFinite(value) && value >= 0 ? value : undefined;
const characterCost = value => /^\d{1,16}(?:\.\d{1,12})?$/.test(value) && Number(value) <= Number.MAX_SAFE_INTEGER
  ? Number(value) : undefined;

// OpenAI's file endpoint uses input_token_details (singular); Chat and
// Responses use the plural. Only known numeric counters can enter the ledger.
// https://developers.openai.com/api/reference/resources/audio/subresources/transcriptions/methods/create/
function tokenReport(raw, google, transcription) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const result = {};
  const cost = reportedUsageCost(raw);
  if (cost !== undefined) result.cost = cost;
  if (raw.estimated === true) return cost === undefined ? null : result;
  function put(target, key, value) {
    if (value === undefined) return;
    const n = count(value);
    if (n === undefined) result.usage_invalid = true;
    else target[key] = n;
  }
  put(result, "prompt_tokens", transcription ? raw.input_tokens ?? raw.prompt_tokens : raw.prompt_tokens ?? raw.input_tokens);
  put(result, "completion_tokens", transcription ? raw.output_tokens ?? raw.completion_tokens : raw.completion_tokens ?? raw.output_tokens);
  put(result, "total_tokens", raw.total_tokens);
  const input = transcription ? raw.input_token_details ?? raw.input_tokens_details ?? raw.prompt_tokens_details
    : raw.prompt_tokens_details ?? raw.input_tokens_details ?? raw.input_token_details;
  const output = transcription ? raw.output_token_details ?? raw.output_tokens_details ?? raw.completion_tokens_details
    : raw.completion_tokens_details ?? raw.output_tokens_details ?? raw.output_token_details;
  put(result, "cached_tokens", input?.cached_tokens ?? raw.prompt_cache_hit_tokens ?? raw.cached_tokens);
  put(result, "reasoning_tokens", output?.reasoning_tokens ?? raw.reasoning_tokens);
  function details(key, counters, modalities) {
    const fields = {};
    put(fields, "audio_tokens", counters?.audio_tokens);
    put(fields, "text_tokens", counters?.text_tokens);
    if (Array.isArray(modalities)) {
      for (const detail of modalities) {
        if (detail?.modality === "AUDIO" || detail?.modality === "TEXT") {
          put(fields, detail.modality === "AUDIO" ? "audio_tokens" : "text_tokens", detail.tokenCount ?? detail.token_count);
        }
      }
    }
    if (Object.keys(fields).length) result[key] = fields;
  }
  details("prompt_tokens_details", input, google?.promptTokensDetails ?? google?.prompt_tokens_details);
  details("completion_tokens_details", output, google?.candidatesTokensDetails ?? google?.candidates_tokens_details);
  if (raw.usage_invalid === true) result.usage_invalid = true;
  return Object.keys(result).length ? result : null;
}

// One meter per account attempt, including all snapshots of the same job.
// Native audio, credit and character units never feed the text-token tariff.
export function createAudioUsage(provider, kind) {
  let tokens = null;
  let units;
  let incurred = false;
  function measure(field, value, parse = count) {
    if (value == null) return;
    const n = parse(value);
    if (n === undefined) { incurred = true; return; }
    (units ??= {})[field] = n;
    if (n > 0) incurred = true;
  }
  function observe(source) {
    if (!source || typeof source !== "object") return;
    const google = provider === "gemini" && geminiUsageMetadata(source);
    const raw = source.usage;
    if (raw?.cost != null && reportedUsageCost(raw) === undefined) incurred = true;
    if (source.x_groq?.usage) observe({ usage: source.x_groq.usage });
    const native = google ? toOpenAIUsage(google, "gemini") : provider === "ollama-local" ? ollamaUsage(source) : null;
    const report = tokenReport(native ?? raw, google, kind === "STT");
    if (report) {
      if (native && reportedUsageCost(raw) !== undefined) report.cost = raw.cost;
      tokens = mergeUsageSnapshot(tokens, { usage: report }, report);
      if (hasIncurredUsage(report)) incurred = true;
    }
    if (kind === "STT") {
      if (raw?.type === "duration") measure("usage_seconds", raw.seconds, amount);
      if (provider === "deepgram") {
        measure("audio_duration_seconds", source.metadata?.duration, amount);
        measure("audio_channels", source.metadata?.channels);
      } else if (provider === "elevenlabs") measure("audio_duration_seconds", source.audio_duration_secs, amount);
      else if (provider === "assemblyai") measure("audio_duration_seconds", source.audio_duration, amount);
      else measure("audio_duration_seconds", source.duration, amount);
    } else if (provider === "inworld") {
      // UTF-16 code units, not the number of output audio tokens.
      measure("processed_characters", raw?.processedCharactersCount);
    } else if (provider === "minimax" || provider === "minimax-cn") {
      const extra = source.extra_info ?? source.extraInfo;
      measure("usage_characters", extra?.usage_characters ?? extra?.usageCharacters);
      measure("usage_voice_count", extra?.usage_voice_count ?? extra?.usageVoiceCount);
      measure("audio_duration_ms", extra?.audio_length ?? extra?.audioLength);
    }
  }
  return {
    provider,
    get incurred() { return incurred; },
    observe(body) {
      // Keep the same native envelopes as the replay veto, including
      // provider errors which put the measured report under data.usage.
      if (body?.data?.usage) observe({ usage: body.data.usage });
      observe(body?.response?.error);
      observe(body?.error);
      observe(body?.response);
      observe(body);
    },
    headers(headers) {
      if (kind !== "TTS") return;
      // https://developers.deepgram.com/docs/text-to-speech#example-response-headers
      // https://elevenlabs.io/docs/api-reference/introduction#tracking-generation-costs
      if (provider === "deepgram") measure("characters", headers?.get("dg-char-count"));
      if (provider === "elevenlabs") measure("character_cost", headers?.get("character-cost"), characterCost);
    },
    snapshot() {
      if (!tokens && !units) return null;
      // A model may also support Chat at a different input/output rate. Even
      // a complete audio token split cannot authorize a text tariff.
      const result = { ...tokens, ...units, audio_pricing_unavailable: true };
      const { prompt_tokens: input, completion_tokens: output, total_tokens: total } = result;
      if (input === undefined && output === undefined && total === undefined && result.cached_tokens === undefined &&
          result.reasoning_tokens === undefined && !result.prompt_tokens_details && !result.completion_tokens_details) result.token_counts_missing = true;
      else if (input === undefined || output === undefined) result.token_counts_partial = true;
      else if (!Number.isSafeInteger(input + output) || (total !== undefined && total !== input + output)) result.usage_invalid = true;
      else result.total_tokens = input + output;
      return result;
    },
  };
}
