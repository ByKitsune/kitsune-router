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
    buildBody: (model, { input, encoding_format, dimensions }) => {
      const body = { model, input };
      if (encoding_format) body.encoding_format = encoding_format;
      if (dimensions != null && dimensions !== "") {
        const dim = Number(dimensions);
        if (Number.isFinite(dim) && dim > 0) body.dimensions = dim;
      }
      return body;
    },
    normalize: (responseBody) => responseBody,
  };
}
