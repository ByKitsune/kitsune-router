const usChatUrl = "https://us.api.fireworks.ai/inference/v1/chat/completions";
const usModels = [
  { id: "accounts/fireworks/routers/kimi-k3p1-pro-us", name: "Kimi K3.1 Pro (US)" },
  { id: "accounts/fireworks/routers/kimi-k3-us", name: "Kimi K3 (US)" },
  { id: "accounts/fireworks/routers/deepseek-v4p1-flash-us", name: "DeepSeek V4.1 Flash (US)" },
  { id: "accounts/fireworks/routers/deepseek-v4p1-flash-1017-us", name: "DeepSeek V4.1 Flash 1017 (US)" },
  { id: "accounts/fireworks/routers/glm-5p3-us", name: "GLM 5.3 (US)" },
  { id: "accounts/fireworks/routers/glm-5p3-flash-us", name: "GLM 5.3 Flash (US)" },
];

export default {
  id: "fireworks",
  priority: 50,
  alias: "fireworks",
  display: {
    name: "Fireworks AI",
    icon: "local_fire_department",
    color: "#7B2EF2",
    textIcon: "FW",
    website: "https://fireworks.ai",
    notice: {
      apiKeyUrl: "https://fireworks.ai/account/api-keys",
    },
  },
  category: "apikey",
  authType: "apikey",
  transport: {
    baseUrl: "https://api.fireworks.ai/inference/v1/chat/completions",
    modelUrls: Object.fromEntries(usModels.map(model => [model.id, usChatUrl])),
    validateUrl: "https://api.fireworks.ai/inference/v1/models",
  },
  models: [
    { id: "accounts/fireworks/models/deepseek-v3p1", name: "DeepSeek V3.1" },
    { id: "accounts/fireworks/models/glm-5p3", name: "GLM 5.3" },
    { id: "accounts/fireworks/models/kimi-k3", name: "Kimi K3" },
    { id: "accounts/fireworks/models/deepseek-v4p1-flash", name: "DeepSeek V4.1 Flash" },
    { id: "accounts/fireworks/routers/deepseek-v4p1-flash-spot", name: "DeepSeek V4.1 Flash Spot" },
    { id: "accounts/fireworks/models/deepseek-v4p1-flash-1017", name: "DeepSeek V4.1 Flash 1017" },
    { id: "accounts/fireworks/routers/deepseek-v4p1-flash-1017-spot", name: "DeepSeek V4.1 Flash 1017 Spot" },
    { id: "accounts/fireworks/routers/kimi-k3-spot", name: "Kimi K3 (Spot)", supportedFormats: ["openai"] },
    { id: "accounts/fireworks/models/llama-v3p3-70b-instruct", name: "Llama 3.3 70B" },
    { id: "accounts/fireworks/models/qwen3-235b-a22b", name: "Qwen3 235B" },
    ...usModels,
    { id: "fireworks/qwen3-embedding-8b", name: "Qwen3 Embedding 8B", kind: "embedding" },
    { id: "nomic-ai/nomic-embed-text-v1.5", name: "Nomic Embed Text v1.5", kind: "embedding" },
  ],
  serviceKinds: ["llm", "embedding"],
  embeddingConfig: { baseUrl: "https://api.fireworks.ai/inference/v1/embeddings" },
};
