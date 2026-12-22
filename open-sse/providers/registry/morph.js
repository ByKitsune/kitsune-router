import { withGatewayChatModels } from "../models/gatewayChatModels.js";

export default {
  id: "morph",
  alias: "morph",
  aliases: ["morphllm"],
  uiAlias: "morph",
  display: {
    name: "Morph",
    icon: "change_history",
    color: "#14B8A6",
    textIcon: "MP",
    website: "https://morphllm.com",
    notice: { apiKeyUrl: "https://morphllm.com" },
  },
  category: "apikey",
  authType: "apikey",
  authModes: ["apikey"],
  transport: {
    baseUrl: "https://api.morphllm.com/v1/chat/completions",
    validateUrl: "https://api.morphllm.com/v1/models",
  },
  models: withGatewayChatModels("morph", [
    { id: "morph-v3-large", name: "Morph v3 Large" },
    { id: "morph-ergo", name: "Morph: Amazon Ergo", supportedFormats: ["openai"] },
    { id: "morph-dsv41flash-1017-fast", name: "Morph: DeepSeek V4.1 Flash 1017 Ultrafast", supportedFormats: ["openai"] },
    // Exact provider-hosted catalog IDs reviewed 2026-11-04; account entitlement may differ.
    {id: "morph-glm52-744b", name: "Morph: GLM-5.2", targetFormat: "openai", supportedFormats: ["openai"]},
    {id: "morph-dsv4flash-0731", name: "Morph: DeepSeek V4 Flash 0731", targetFormat: "openai", supportedFormats: ["openai"]},
    {id: "morph-kimik3-fast", name: "Morph: Kimi K3 Fast", targetFormat: "openai", supportedFormats: ["openai"]},
    { id: "morph-dsv41flash-1017", name: "DeepSeek V4.1 Flash 1017 (Morph)", targetFormat: "openai", supportedFormats: ["openai"] },
    // New chat IDs from the publisher model list captured on 2026-12-22.
    { id: "morph-dsv41flash-1214-fast", name: "Morph: DeepSeek V4.1 Flash 1214 Ultrafast", supportedFormats: ["openai"] },
    { id: "morph-kimik31-fast", name: "Morph: Kimi K3.1 Pro Fast", supportedFormats: ["openai"] },
    { id: "morph-v3-fast", name: "Morph v3 Fast" },
    { id: "morph-qwen35-397b", name: "Qwen 3.5 397B (Morph)", contextLength: 262144 },
    { id: "morph-minimax27-230b", name: "MiniMax M2.7 (Morph)", contextLength: 200704 },
    { id: "morph-qwen36-27b", name: "Qwen 3.6 27B (Morph)", contextLength: 262144 },
    { id: "morph-dsv4flash", name: "DeepSeek V4 Flash (Morph)", contextLength: 1048576 },
    // Exact hosted IDs and Chat Completions routes verified in the provider docs.
    { id: "morph-kimik3", name: "Kimi K3 (Morph)", targetFormat: "openai", supportedFormats: ["openai"] },
    { id: "morph-glm53-744b", name: "GLM-5.3 744B (Morph)", targetFormat: "openai", supportedFormats: ["openai"] },
    { id: "morph-glm53flash", name: "GLM-5.3 Flash (Morph)", targetFormat: "openai", supportedFormats: ["openai"] },
    { id: "morph-dsv41flash", name: "DeepSeek V4.1 Flash (Morph)", targetFormat: "openai", supportedFormats: ["openai"] },
  ]),
};
