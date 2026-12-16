import { canonicalizeProviderId } from "./identity.js";

// Catalog products, not interchangeable vendor families or account entitlements.
export const MODELS_DEV_PROVIDER_IDS = Object.freeze({
  // Codex is the ChatGPT-account subscription route over the same public
  // OpenAI model facts (limits/capabilities reference only; entitlement,
  // plan credits and USD billing stay separate in reviewed metadata).
  codex: "openai",
  glm: "zai-coding-plan",
  "glm-cn": "zhipuai-coding-plan",
  claude: null,
  commandcode: null, // Public /v1 metadata does not establish the native /alpha route.
  byteplus: null, // The Singapore Coding Plan has no models.dev product for /api/coding/v3.
  huggingface: null, // Kitsune serves /hf-inference media, outside the /v1 chat catalog.
  gemini: "google",
  vertex: "google-vertex",
  "vertex-partner": "google-vertex",
  kimi: "kimi-code-plan-cn",
  "kimi-cn": "moonshotai-cn",
  qwen: "alibaba",
  "qwen-cn": "alibaba-cn",
  zhipu: "zhipuai",
  hunyuan: "tencent",
  doubao: "volcengine",
  "cloudflare-ai": "cloudflare-workers-ai",
  "jina-ai": "jina",
  alicode: "alibaba-coding-plan-cn",
  "alicode-intl": "alibaba-coding-plan",
  "alims-intl": "alibaba",
  "alitp-intl": "alibaba-token-plan",
  together: "togetherai",
  fireworks: "fireworks-ai",
  "volcengine-ark": "volcengine-coding-plan",
  "vercel-ai-gateway": "vercel",
  "kilo-gateway": "kilo",
  "opencode-zen": "opencode",
  iflow: "iflowcn",
  ollama: "ollama-cloud",
  github: "github-copilot",
  clinepass: "cline-pass",
  "xiaomi-mimo": "xiaomi",
});

export function getModelsDevProviderId(provider) {
  if (Object.hasOwn(MODELS_DEV_PROVIDER_IDS, provider)) return MODELS_DEV_PROVIDER_IDS[provider];
  const id = canonicalizeProviderId(provider);
  return Object.hasOwn(MODELS_DEV_PROVIDER_IDS, id) ? MODELS_DEV_PROVIDER_IDS[id] : id;
}
