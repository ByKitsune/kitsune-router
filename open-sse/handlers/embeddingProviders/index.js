// Embeddings provider adapter registry
import createOpenAIEmbeddingAdapter from "./openai.js";
import cloudflareAi from "./cloudflareAi.js";
import gemini from "./gemini.js";
import github from "./github.js";
import openaiCompatNode from "./openaiCompatNode.js";
import selfhostedEmbedding from "./selfhostedEmbedding.js";
import ollamaLocal from "./ollamaLocal.js";

const OPENAI_COMPAT_PROVIDERS = [
  "openai", "openrouter", "mistral", "voyage-ai", "fireworks",
  "together", "nebius", "nvidia", "jina-ai",
  "vercel-ai-gateway",
];

const ADAPTERS = {
  ...Object.fromEntries(OPENAI_COMPAT_PROVIDERS.map((id) => [id, createOpenAIEmbeddingAdapter(id)])),
  gemini,
  google_ai_studio: gemini,
  "cloudflare-ai": cloudflareAi,
  github,
  // The self-hosted adapter adds endpoint-specific configuration guidance.
  "selfhosted-embedding": selfhostedEmbedding,
  "ollama-local": ollamaLocal,
};

export function getEmbeddingAdapter(provider) {
  if (Object.hasOwn(ADAPTERS, provider)) return ADAPTERS[provider];
  if (provider?.startsWith?.("openai-compatible-") || provider?.startsWith?.("custom-embedding-")) {
    return openaiCompatNode;
  }
  return null;
}
