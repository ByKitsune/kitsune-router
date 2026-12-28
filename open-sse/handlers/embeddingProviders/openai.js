// OpenAI-compatible embeddings adapter (most providers)
import { openAIKeyMediaHeaders } from "../../config/clientVersions.js";
import { bearerAuth } from "./_base.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";

// media-only providers without a registry file keep URL here; rest derive from registry media.embeddingConfig.baseUrl
const ENDPOINTS = {
  "jina-ai": "https://api.jina.ai/v1/embeddings",
};

const embedCfg = (id) => PROVIDER_MEDIA[id]?.embeddingConfig || {};
const embedUrl = (id) => embedCfg(id).baseUrl || ENDPOINTS[id];

export default function createOpenAIEmbeddingAdapter(providerId) {
  const cfg = embedCfg(providerId);
  return {
    buildUrl: () => embedUrl(providerId),
    buildHeaders: (creds, ctx = {}) => {
      // Voyage SDK v0.6.1 requires a per-request header matching the wire body.
      const extra = {};
      if (providerId === "voyage-ai") {
        if (typeof ctx.model !== "string" || !ctx.model || /[^!-~]/.test(ctx.model)) {
          throw Object.assign(new Error("Invalid Voyage embedding model"), { isConfigError: true });
        }
        extra["X-Voyage-Model"] = ctx.model;
      }
      return { "Content-Type": "application/json", ...bearerAuth(creds), ...(cfg.headers || {}), ...extra, ...openAIKeyMediaHeaders(providerId, creds, cfg.baseUrl) };
    },
    buildBody: (model, params) => {
      const { input, encoding_format, dimensions, input_type } = params;
      const body = { model, input };
      // Voyage's default numeric representation is selected by omission;
      // its only non-null encoding_format is base64. Jina uses embedding_type.
      if (providerId === "jina-ai") body.embedding_type = encoding_format;
      else if (encoding_format && (providerId !== "voyage-ai" || encoding_format !== "float")) body.encoding_format = encoding_format;
      if (dimensions != null) {
        if (providerId === "voyage-ai" || providerId === "mistral") body.output_dimension = dimensions;
        else body.dimensions = dimensions;
      }
      if (input_type != null && ["nvidia", "voyage-ai", "openrouter"].includes(providerId)) body.input_type = input_type;
      if (providerId === "voyage-ai" && params.truncation != null) body.truncation = params.truncation;
      if (providerId === "nvidia" && params.modality != null) body.modality = params.modality;
      if ((providerId === "nvidia" || providerId === "jina-ai") && params.truncate != null) body.truncate = params.truncate;
      if (providerId === "jina-ai") {
        if (params.task != null) body.task = params.task;
        if (params.normalized != null) body.normalized = params.normalized;
      }
      return body;
    },
    normalize: (responseBody) => responseBody,
  };
}
