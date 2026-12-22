export default {
  id: "nebius",
  priority: 70,
  alias: "nebius",
  display: {
    name: "Nebius AI",
    icon: "cloud",
    color: "#6C5CE7",
    textIcon: "NB",
    website: "https://nebius.com",
    notice: {
      apiKeyUrl: "https://studio.nebius.com/settings/api-keys",
    },
  },
  category: "apikey",
  authType: "apikey",
  transport: {
    baseUrl: "https://api.tokenfactory.nebius.com/v1/chat/completions",
    validateUrl: "https://api.tokenfactory.nebius.com/v1/models",
  },
  models: [
    { id: "deepseek-ai/DeepSeek-V4-Flash-0731", name: "DeepSeek V4 Flash" },
    { id: "zai-org/GLM-5.4", name: "GLM-5.4", supportedFormats: ["openai"] },
    // Public Token Factory models_info; account/region entitlement is not verified.
    { id: "deepseek-ai/DeepSeek-V4.1-Flash", name: "DeepSeek V4.1 Flash", supportedFormats: ["openai"] },
    { id: "MiniMaxAI/MiniMax-M3", name: "MiniMax M3" },
    // Publisher's replacements for December 2026 Token Factory Serverless routes.
    { id: "zai-org/GLM-5.3-Flash", name: "GLM-5.3 Flash", supportedFormats: ["openai"] },
    { id: "nvidia/Nemotron-3.5-Super-VL", name: "Nemotron 3.5 Super VL", supportedFormats: ["openai"] },
    { id: "nvidia/Nemotron-3_5-Lightning", name: "Nemotron 3.5 Lightning", supportedFormats: ["openai"] },
    // New chat IDs from the publisher model list captured on 2026-12-22.
    { id: "deepseek-ai/DeepSeek-V4.1-Flash-1017", name: "DeepSeek V4.1 Flash 1017", supportedFormats: ["openai"] },
    { id: "deepseek-ai/DeepSeek-V4.1-Flash-1017-fast", name: "DeepSeek V4.1 Flash 1017 fast", supportedFormats: ["openai"] },
    { id: "deepseek-ai/DeepSeek-V4-Pro-0813", name: "DeepSeek-V4-Pro-0813", supportedFormats: ["openai"] },
    { id: "meta-models/muse-spark-open", name: "Muse Spark Open", supportedFormats: ["openai"] },
    { id: "moonshotai/Kimi-K3", name: "Kimi-K3", supportedFormats: ["openai"] },
    { id: "moonshotai/Kimi-K3.1-Pro", name: "Kimi-K3.1-Pro", supportedFormats: ["openai"] },
    { id: "openai/gpt-oss-120b", name: "gpt-oss-120b", supportedFormats: ["openai"] },
    { id: "Qwen/Qwen3-30B-A3B-Instruct-2507", name: "Qwen3-30B-A3B-Instruct-2507", supportedFormats: ["openai"] },
    { id: "Qwen/Qwen3.8-27B", name: "Qwen3.8-27B", supportedFormats: ["openai"] },
    { id: "reflection/beam", name: "Reflection Beam 1.0", supportedFormats: ["openai"] },
    { id: "thinkingmachines/Inkling-2-Small", name: "Inkling-2-Small", supportedFormats: ["openai"] },
    { id: "zai-org/GLM-5.3", name: "GLM-5.3", supportedFormats: ["openai"] },
    { id: "Qwen/Qwen3-Embedding-8B", name: "Qwen3 Embedding 8B", kind: "embedding" },
  ],
  serviceKinds: ["llm", "embedding"],
  embeddingConfig: { baseUrl: "https://api.tokenfactory.nebius.com/v1/embeddings" },
};
