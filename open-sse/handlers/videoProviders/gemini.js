import gemini from "../../providers/registry/gemini.js";
import { validToken } from "../../services/tokenRefresh/grant.js";
import { toOpenAIUsage } from "../../translator/concerns/usage.js";
import { providerRejection, terminalFailure } from "../embeddingVideoResponse.js";

const config = gemini.videoConfig;

export function isGeminiVideoKey(credentials) {
  return credentials?.authType === config.authType && validToken(credentials.apiKey) &&
    (!credentials._connection?.provider || credentials._connection.provider === gemini.id);
}

function invalid(message, param, code = "invalid_parameter", status = 400) {
  return { error: terminalFailure(status, message, null, { code, param }).response };
}

// https://aistudio.google.com/docs/omni#best-practices
// Build a new request from scalars. Never pass through arbitrary interaction
// state, media, tool declarations, storage, callbacks or delivery controls.
export function prepareGeminiVideoRequest(body, model, action, idempotencyKey = null) {
  if (model !== config.model) return invalid("Unsupported video model", "model", "unsupported_parameter");
  if (action !== "generations") return invalid("This model only supports text-to-video generation", "model", "unsupported_parameter");
  if (!body) return invalid("This video model requires application/json", undefined, "unsupported_media_type", 415);
  if (idempotencyKey !== null) return invalid("Idempotency-Key is not supported for this video model", undefined, "unsupported_parameter");
  const { prompt, duration, aspect_ratio, resolution } = body;
  if (typeof prompt !== "string" || !prompt.trim() || /\p{Cs}/u.test(prompt)) {
    return invalid("A nonempty text prompt is required", "prompt");
  }
  if (Buffer.byteLength(prompt) > config.maxPromptBytes) {
    return invalid(`The prompt must be at most ${config.maxPromptBytes} UTF-8 bytes`, "prompt", "invalid_parameter", 413);
  }
  for (const key in body) {
    if (key === "model" || key === "prompt") continue;
    if (!Object.hasOwn(config.options, key)) {
      return invalid("Only model, prompt, duration, aspect_ratio and resolution are supported", undefined, "unsupported_parameter");
    }
    if (!config.options[key].includes(body[key])) return invalid(`Use one of: ${config.options[key].join(", ")}`, key);
  }
  return { request: {
    selector: body.model,
    body: JSON.stringify({
      model, input: prompt, store: false, background: false, stream: false,
      response_format: { type: "video", delivery: "inline", aspect_ratio, resolution,
        ...(duration !== undefined && { duration: `${duration}s` }) },
    }),
  } };
}

// Interactions reports separate output and thought counts. Convert only its
// documented measurements, never untrusted extensions or tariff estimates.
// https://aistudio.google.com/api-reference/interactions-api#Resource:Interaction
function modalityCounts(entries) {
  if (!Array.isArray(entries) || entries.length > 5) return undefined;
  return entries.map(entry => ({
    modality: typeof entry?.modality === "string" ? entry.modality.toUpperCase() : undefined,
    tokenCount: entry?.tokens,
  }));
}

export function geminiVideoUsage(body) {
  const raw = body?.usage ?? body?.error?.usage;
  if (!raw || raw.estimated === true || (raw.total_input_tokens == null && raw.total_output_tokens == null && raw.total_tokens == null)) return null;
  const usage = toOpenAIUsage({
    promptTokenCount: raw.total_input_tokens, candidatesTokenCount: raw.total_output_tokens,
    totalTokenCount: raw.total_tokens, thoughtsTokenCount: raw.total_thought_tokens,
    cachedContentTokenCount: raw.total_cached_tokens, toolUsePromptTokenCount: raw.total_tool_use_tokens,
    promptTokensDetails: modalityCounts(raw.input_tokens_by_modality),
    candidatesTokensDetails: modalityCounts(raw.output_tokens_by_modality),
    cacheTokensDetails: modalityCounts(raw.cached_tokens_by_modality),
    token_counts_partial: raw.total_input_tokens == null || raw.total_output_tokens == null,
  }, "gemini");
  if (!usage) return null;
  if (usage.usage_invalid || (usage.total_tokens !== undefined && !usage.token_counts_partial &&
      usage.total_tokens !== usage.prompt_tokens + usage.completion_tokens)) {
    return Number.isSafeInteger(raw.total_tokens) && raw.total_tokens >= 0
      ? { total_tokens: raw.total_tokens, token_counts_partial: true } : null;
  }
  return usage;
}

// Inspect the MP4 file-type box without decoding another full clip. Reject
// malformed/alphabet-mixed base64 and non-canonical padding before delivery.
function inlineMp4(part) {
  const data = part.data;
  if (part.mime_type !== "video/mp4" || part.uri != null || part.url != null || typeof data !== "string" || data.length % 4) return false;
  const padding = data.endsWith("==") ? 2 : data.endsWith("=") ? 1 : 0;
  const bytes = data.length / 4 * 3 - padding;
  if (bytes < 24 || bytes > config.maxVideoBytes || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return false;
  if (padding && Buffer.from(data.slice(-4), "base64").toString("base64") !== data.slice(-4)) return false;
  const header = Buffer.from(data.slice(0, 12), "base64");
  const size = header.readUInt32BE(0);
  return header.readUInt32BE(4) === 0x66747970 && size >= 16 && size <= bytes - 8;
}

// https://aistudio.google.com/docs/omni#rest-response-schema
// output_video is SDK-only. A user_input or thought is never a generated asset.
function generatedVideo(steps) {
  if (!Array.isArray(steps)) return null;
  let video;
  for (const step of steps) {
    if (step?.type === "user_input" || step?.type === "thought") continue;
    if (step?.type !== "model_output" || step.error != null || !Array.isArray(step.content)) return null;
    for (const part of step.content) {
      if (part?.type === "text") continue;
      if (part?.type !== "video" || video || !inlineMp4(part)) return null;
      video = part.data;
    }
  }
  return video;
}

export function geminiVideoResponse(upstream, document, usage, credentials, selector) {
  const failure = providerRejection(upstream, document, gemini.id, usage, credentials, true);
  if (failure) {
    if (failure.diagnostics?.providerAccessFailure || failure.diagnostics?.requestScoped) return failure;
    // A diagnostic may quote the prompt or contain private file links. Do not
    // forward it or inherit a generic quota fallback / token renewal decision.
    return terminalFailure(failure.status, "Video generation failed", usage, { code: "video_generation_failed" });
  }
  const { body } = document;
  if (upstream.status !== 200 || body.status !== "completed" || body.continuation_token ||
      (body.object != null && body.object !== "interaction") ||
      (body.errors != null && (!Array.isArray(body.errors) || body.errors.length)) ||
      (body.model != null && body.model !== config.model) || body.store === true) {
    return terminalFailure(502, "Video generation did not complete as requested", usage, { code: "incomplete_video_generation" });
  }
  const data = generatedVideo(body.steps);
  if (!data) return terminalFailure(502, "Expected one bounded inline MP4 video", usage, { code: "invalid_video_response" });
  // The interaction ID is not a pollable job. Publish neither that ID nor
  // the original steps, which can contain the prompt and private thoughts.
  return {
    success: true, hasOutput: true, usage,
    // Only a model_output clip with a measured video leg may use the
    // provider's modality tariff. The price calculator checks the full split.
    meteredVideo: usage?.completion_tokens_details?.video_tokens > 0,
    response: Response.json({
      status: "completed", model: selector, store: false,
      data: [{ url: `data:video/mp4;base64,${data}` }], ...(usage && { usage }),
    }, { headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store", "x-should-retry": "false" } }),
  };
}
