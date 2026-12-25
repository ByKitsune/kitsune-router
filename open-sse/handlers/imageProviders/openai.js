// OpenAI-compatible adapter (used by openai, minimax, openrouter, recraft)
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { openAIKeyMediaHeaders } from "../../config/clientVersions.js";
import { MAX_OPENAI_IMAGE_COUNT } from "../../config/mediaConfig.js";
import { nativeEditBody } from "./references.js";

const imageCfg = (id) => PROVIDER_MEDIA[id]?.imageConfig || {};
const imageUrl = (id) => imageCfg(id).baseUrl;

function applyGptImage26Options(request, body) {
  const { complexity, output_format: format, output_compression: compression,
    frame_count: frames, frame_duration_ms: duration } = body;
  if (complexity !== undefined) {
    if (!["low", "medium", "high"].includes(complexity)) throw new Error("complexity must be low, medium, or high");
    request.complexity = complexity;
  }
  if (format === "svg" && request.n !== 1) throw new Error("SVG output requires n=1");
  if (["svg", "gif"].includes(format) && compression !== undefined) throw new Error("SVG and GIF output do not support output_compression");
  if (frames === undefined && duration === undefined) return;
  if (format !== "gif") throw new Error("frame_count and frame_duration_ms require GIF output");
  if (frames !== undefined) {
    if (!Number.isInteger(frames) || frames < 2 || frames > 16) throw new Error("frame_count must be an integer between 2 and 16");
    request.frame_count = frames;
  }
  if (duration !== undefined) {
    if (!Number.isInteger(duration) || duration < 20 || duration > 2000) throw new Error("frame_duration_ms must be an integer between 20 and 2000");
    request.frame_duration_ms = duration;
  }
}

export default function createOpenAIAdapter(providerId) {
  const cfg = imageCfg(providerId);
  return {
    buildUrl: (_model, _credentials, body) => providerId === "openai" && (body?.image != null || body?.images != null)
      ? imageUrl(providerId).replace(/\/generations$/, "/edits") : imageUrl(providerId),
    buildHeaders: (creds) => {
      const headers = { "Content-Type": "application/json", ...(cfg.headers || {}) };
      const key = creds?.apiKey || creds?.accessToken;
      if (key) headers["Authorization"] = `Bearer ${key}`;
      return { ...headers, ...openAIKeyMediaHeaders(providerId, creds, cfg.baseUrl) };
    },
    buildBody: (model, body, options) => {
      const gptImage = providerId === "openai" && model.startsWith("gpt-image-");
      if (gptImage && (body.stream === true || body.partial_images != null)) throw new Error("Progressive OpenAI image streaming is not supported on this route; request JSON output");
      const { prompt, quality, style, response_format } = body;
      const n = body.n ?? 1;
      const size = body.size ?? (gptImage ? "auto" : "1024x1024");
      if (gptImage && (!Number.isSafeInteger(n) || n < 1 || n > MAX_OPENAI_IMAGE_COUNT)) throw new Error("n must be an integer between 1 and 10");
      const full = { model, prompt, n, size };
      if (quality) full.quality = quality;
      if (style) full.style = style;
      if (response_format) full.response_format = response_format;
      if (gptImage) {
        for (const key of ["background", "output_format", "output_compression", "moderation"]) {
          if (body[key] !== undefined) full[key] = body[key];
        }
      }
      if (gptImage && /^gpt-image-2\.6-(?:flare|sunburst)$/.test(model)) applyGptImage26Options(full, body);
      if (gptImage && (body.image != null || body.images != null)) {
        if (body.input_fidelity != null) full.input_fidelity = body.input_fidelity;
        return nativeEditBody(full, body, options);
      }
      // bodyFields whitelist (e.g. xAI accepts only model/prompt/n/response_format)
      const bodyFields = cfg.modelBodyFields?.[model] || cfg.bodyFields;
      if (Array.isArray(bodyFields)) {
        const req = {};
        for (const f of bodyFields) {
          const value = full[f] ?? body[f];
          if (value !== undefined) req[f] = value;
        }
        return req;
      }
      return full;
    },
    normalize: (responseBody) => responseBody,
  };
}
