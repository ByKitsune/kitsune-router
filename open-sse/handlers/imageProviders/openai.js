// OpenAI-compatible adapter (used by openai, minimax, openrouter, recraft)
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { openAIKeyMediaHeaders } from "../../config/clientVersions.js";
import { MAX_OPENAI_IMAGE_COUNT } from "../../config/mediaConfig.js";
import { imageReferences, nativeEditBody, rasterReference } from "./references.js";
import { getProviderModels } from "../../config/providerModels.js";
import { resolveImageReferences, sizeToAspectRatio } from "./_base.js";

const imageCfg = (id) => PROVIDER_MEDIA[id]?.imageConfig || {};
const imageUrl = (id) => imageCfg(id).baseUrl;

function applyGptImage26Options(request, body) {
  const { complexity, output_format: format, output_compression: compression,
    frame_count: frames, frame_duration_ms: duration } = body;
  if (complexity != null) {
    if (!["low", "medium", "high"].includes(complexity)) throw new Error("complexity must be low, medium, or high");
    request.complexity = complexity;
  }
  if (format === "svg" && request.n !== 1) throw new Error("SVG output requires n=1");
  if (["svg", "gif"].includes(format) && compression != null) throw new Error("SVG and GIF output do not support output_compression");
  if (frames == null && duration == null) return;
  if (format !== "gif") throw new Error("frame_count and frame_duration_ms require GIF output");
  if (frames != null) {
    if (!Number.isInteger(frames) || frames < 2 || frames > 16) throw new Error("frame_count must be an integer between 2 and 16");
    request.frame_count = frames;
  }
  if (duration != null) {
    if (!Number.isInteger(duration) || duration < 20 || duration > 2000) throw new Error("frame_duration_ms must be an integer between 20 and 2000");
    request.frame_duration_ms = duration;
  }
}

async function xaiImageRequest(request, body, { clientSignal, transport } = {}) {
  const row = getProviderModels("xai").find(entry => entry.id === request.model && entry.kind === "image");
  if (request.quality != null) {
    request.quality = request.quality.trim();
    if (!request.quality) delete request.quality;
    else if (row?.paramOptions?.quality && !row.paramOptions.quality.includes(request.quality)) throw new Error("Unsupported image quality");
  }
  if (body.size && body.size !== "auto") {
    const ratio = sizeToAspectRatio(body.size);
    if (request.aspect_ratio && request.aspect_ratio !== ratio) throw new Error("Conflicting size and aspect_ratio");
    request.aspect_ratio = ratio;
  }
  const inputs = imageReferences(body, 1);
  if (!inputs.length) return request;
  if (!row) throw new Error("This model does not support image edits");
  // Use the same pinned, bounded reference resolver as native edits. A remote
  // URL is never a reason to bypass the selected account's transport policy.
  const [image] = await resolveImageReferences([rasterReference(inputs[0], { strict: true })], clientSignal, transport);
  request.image = { type: "image_url", url: `data:${image.mimeType};base64,${image.base64}` };
  return request;
}

export default function createOpenAIAdapter(providerId) {
  const cfg = imageCfg(providerId);
  return {
    buildUrl: (_model, _credentials, body) => (providerId === "openai" || providerId === "xai") && (body?.image != null || body?.images != null)
      ? imageUrl(providerId).replace(/\/generations$/, "/edits") : imageUrl(providerId),
    buildHeaders: (creds) => {
      const headers = { "Content-Type": "application/json", ...(cfg.headers || {}) };
      const key = creds?.apiKey || creds?.accessToken;
      if (key) headers["Authorization"] = `Bearer ${key}`;
      return { ...headers, ...openAIKeyMediaHeaders(providerId, creds, cfg.baseUrl) };
    },
    buildBody: (model, body, options) => {
      const gptImage = providerId === "openai" && model.startsWith("gpt-image-");
      const gptImage26 = gptImage && /^gpt-image-2\.6-(?:flare|sunburst)$/.test(model);
      if (gptImage && body.response_format === "url") throw new Error("This model supports only b64_json output");
      if (!gptImage26 && (body.frame_count != null || body.frame_duration_ms != null || body.complexity != null)) {
        throw new Error("Frame count, duration and complexity are not supported by this image model");
      }
      const { prompt, quality, style, response_format } = body;
      const n = body.n ?? 1;
      const size = body.size ?? (gptImage ? "auto" : "1024x1024");
      if (gptImage && (!Number.isSafeInteger(n) || n < 1 || n > MAX_OPENAI_IMAGE_COUNT)) throw new Error("n must be an integer between 1 and 10");
      const full = { model, prompt, n, size };
      if (quality) full.quality = quality;
      if (style) full.style = style;
      if (response_format && !gptImage) full.response_format = response_format;
      if (gptImage) {
        if (!/^(?:auto|[1-9]\d{1,4}x[1-9]\d{1,4})$/.test(size)) throw new Error("Invalid image size");
        if (body.output_format != null && !["png", "jpeg", "webp"].includes(body.output_format) &&
            !(gptImage26 && ["gif", "svg"].includes(body.output_format))) throw new Error("Unsupported image output_format");
        for (const key of ["background", "output_format", "output_compression", "moderation", "user"]) {
          if (body[key] != null) full[key] = body[key];
        }
        if (gptImage26) applyGptImage26Options(full, body);
      }
      if (gptImage && (body.image != null || body.images != null)) {
        if (body.input_fidelity != null) full.input_fidelity = body.input_fidelity;
        return nativeEditBody(full, body, options);
      }
      // The publisher's allowlist can depend on the model (e.g. xAI quality).
      const bodyFields = cfg.modelBodyFields?.[model] || cfg.bodyFields;
      if (Array.isArray(bodyFields)) {
        const req = {};
        for (const f of bodyFields) {
          const value = full[f] ?? body[f];
          if (value != null) req[f] = value;
        }
        return providerId === "xai" ? xaiImageRequest(req, body, options) : req;
      }
      return full;
    },
    normalize: (responseBody) => responseBody,
  };
}
