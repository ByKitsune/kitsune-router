import { BRAND } from "../../../branding/identity.mjs";
import { getOpenCodeRegistryModel, openCodeTransports, unlistedOpenCodeChatModels } from "../../config/opencodeCatalog.js";
import { openCodeGoCatalog } from "../metadata/opencodeCatalogData.js";

// https://opencode.ai/v2/docs/console/go/#where-can-i-use-it
// This identifies the router, not an OpenCode/free-tier client fingerprint.
const routerHeaders = Object.freeze({ "User-Agent": BRAND.binary });

const provider = {
  id: "opencode-go",
  priority: 210,
  alias: "opencode-go",
  aliases: [
    "ocg",
  ],
  uiAlias: "ocg",
  display: {
    name: "OpenCode Go",
    icon: "terminal",
    color: "#E87040",
    textIcon: "OC",
    website: "https://opencode.ai/auth",
    notice: {
      text: "OpenCode Go: $10/month. Go Plus: $40/month. Go Teams: $20/member/month with a two-member minimum. Token reference rates measure plan quota. Extra Usage can draw from the Console balance after plan limits are reached and is enabled by default for Teams. https://opencode.ai/v2/docs/console/go/",
      apiKeyUrl: "https://opencode.ai/auth",
    },
  },
  category: "apikey",
  transport: {
    baseUrl: "https://opencode.ai/zen/go/v1/chat/completions",
    headers: routerHeaders,
  },
  // Multi-endpoint: pick the transport matching the client sourceFormat to skip
  // translation. Guarded per-model by `supportedFormats` (see chatCore) because
  // opencode-go models differ in endpoint support.
  transports: [
    { format: "openai", baseUrl: "https://opencode.ai/zen/go/v1/chat/completions", headers: routerHeaders, auth: { combined: true, header: "Authorization", scheme: "bearer" } },
    { format: "claude", baseUrl: "https://opencode.ai/zen/go/v1/messages", headers: routerHeaders, auth: { combined: true, header: "x-api-key", scheme: "raw", anthropicVersion: true } },
    { format: "openai-responses", baseUrl: "https://opencode.ai/zen/go/v1/responses", headers: routerHeaders, auth: { combined: true, header: "Authorization", scheme: "bearer" } },
    ...openCodeTransports("go", routerHeaders).filter(({ format }) => format === "gemini"),
  ],
  models: [
    { id: "glm-5.3-flash", name: "GLM 5.3 Flash (Vision)", supportedFormats: ["openai"] },
    // 9Router 2aa99d9f; ID and native Chat lane rechecked against
    // https://opencode.ai/v2/docs/console/go/ and the captured catalog. The
    // configured /zen endpoint's live compatibility and account access are unverified.
    { id: "glm-5.3", name: "GLM 5.3", targetFormat: "openai", supportedFormats: ["openai"] },
    { id: "glm-5.2", name: "GLM 5.2", supportedFormats: ["openai"], deprecated: true, deprecationNotice: "Unlisted in the current OpenCode Go catalog and marked deprecated by models.dev." },
    { id: "glm-5.1", name: "GLM 5.1", supportedFormats: ["openai"] },
    { id: "kimi-k2.7-code", name: "Kimi K2.7 Code", supportedFormats: ["openai"] },
    { id: "kimi-k2.6", name: "Kimi K2.6", supportedFormats: ["openai"] },
    { id: "deepseek-v4-pro", name: "DeepSeek V4 Pro", supportedFormats: ["openai", "claude", "openai-responses"] },
    { id: "deepseek-v4-flash", name: "DeepSeek V4 Flash", supportedFormats: ["openai", "claude", "openai-responses"] },
    { id: "deepseek-v4-flash-vision-exp", name: "DeepSeek V4 Flash Vision (Exp)", supportedFormats: ["openai", "claude", "openai-responses"] },
    { id: "mimo-v2.5", name: "MiMo V2.5", supportedFormats: ["openai"], deprecated: true, deprecationNotice: "Unlisted in the current OpenCode Go catalog and marked deprecated by models.dev." },
    { id: "mimo-v2.5-pro", name: "MiMo V2.5 Pro", supportedFormats: ["openai"], deprecated: true, deprecationNotice: "Unlisted in the current OpenCode Go catalog and marked deprecated by models.dev." },
    { id: "minimax-m3", name: "MiniMax M3", supportedFormats: ["openai", "claude"] },
    { id: "minimax-m2.7", name: "MiniMax M2.7", supportedFormats: ["openai", "claude"], deprecated: true, deprecationNotice: "Unlisted in the current OpenCode Go catalog and marked deprecated by models.dev." },
    { id: "minimax-m2.5", name: "MiniMax M2.5", supportedFormats: ["openai", "claude"] },
    { id: "qwen3.7-max", name: "Qwen 3.7 Max", supportedFormats: ["openai", "claude"] },
    { id: "qwen3.7-plus", name: "Qwen 3.7 Plus", supportedFormats: ["openai", "claude"] },
    { id: "qwen3.6-plus", name: "Qwen 3.6 Plus", supportedFormats: ["openai", "claude"] },
    // These hosted models require their documented target endpoint, including
    // when the incoming client needs translation from Chat Completions.
    { id: "grok-4.7", name: "Grok 4.7", targetFormat: "openai-responses", supportedFormats: ["openai-responses"] },
    { id: "gpt-6-luna", name: "GPT 6 Luna", targetFormat: "openai-responses", supportedFormats: ["openai-responses"] },
    { id: "qwen3.8-max", name: "Qwen 3.8 Max", targetFormat: "claude", supportedFormats: ["claude"] },
    { id: "qwen3.8-flash", name: "Qwen 3.8 Flash", targetFormat: "claude", supportedFormats: ["claude"] },
    // Exact hosted IDs and Chat Completions routes verified in the provider docs.
    { id: "mimo-v2.6-pro", name: "MiMo-V2.6-Pro", targetFormat: "openai", supportedFormats: ["openai"] },
    { id: "mimo-v2.6-flash", name: "MiMo-V2.6-Flash", targetFormat: "openai", supportedFormats: ["openai"] },
    { id: "longcat-2.5-preview-free", name: "LongCat 2.5 Preview Free", targetFormat: "openai", supportedFormats: ["openai"], deprecated: true, deprecationNotice: "Unlisted in the current OpenCode Go catalog and marked deprecated by models.dev." },
    { id: "space-bunny-free", name: "Space Bunny Free", targetFormat: "openai", supportedFormats: ["openai"] },
    { id: "kimi-k3", name: "Kimi K3", targetFormat: "openai", supportedFormats: ["openai"] },
    // 9Router 5cd4a756; exact ID and Chat lane in OpenCode Go's model table.
    { id: "kimi-k3.1-pro", name: "Kimi K3.1 Pro", targetFormat: "openai", supportedFormats: ["openai"] },
    { id: "deepseek-v4.1-flash", name: "DeepSeek V4.1 Flash", targetFormat: "openai", supportedFormats: ["openai"] },
    // Exact hosted routes from official OpenCode v1.19.5 documentation.
    {"id": "grok-4.6", "name": "Grok 4.6", "targetFormat": "openai-responses", "supportedFormats": ["openai-responses"]},
    {"id": "gpt-5.6-luna", "name": "GPT 5.6 Luna", "targetFormat": "openai-responses", "supportedFormats": ["openai-responses"]},
    {"id": "claude-haiku-5-5", "name": "Claude Haiku 5.5", "targetFormat": "claude", "supportedFormats": ["claude"]},
    {"id": "longcat-2.0", "name": "LongCat-2.0", "targetFormat": "openai", "supportedFormats": ["openai"], deprecated: true, deprecationNotice: "Unlisted in the current OpenCode Go catalog and marked deprecated by models.dev." },
    {"id": "step-5-preview-free", "name": "Step 5 Preview Free", "targetFormat": "openai", "supportedFormats": ["openai"], deprecated: true, deprecationNotice: "Unlisted in the current OpenCode Go catalog and marked deprecated by models.dev." },
    {"id": "muse-spark-1.3-contributor", "name": "Muse Spark 1.3 Contributor", "targetFormat": "openai-responses", "supportedFormats": ["openai-responses"]},
    {"id": "muse-spark-1.2-contributor", "name": "Muse Spark 1.2 Contributor", "targetFormat": "openai-responses", "supportedFormats": ["openai-responses"]},
    {"id": "hy4-preview", "name": "Hy4 preview", "targetFormat": "openai", "supportedFormats": ["openai"]},
    {"id": "hy3", "name": "Hy3", "targetFormat": "openai", "supportedFormats": ["openai"]},
    {"id": "space-bunny", "name": "Space Bunny", "targetFormat": "openai", "supportedFormats": ["openai"], deprecated: true, deprecationNotice: "Unlisted in the current OpenCode Go catalog and marked deprecated by models.dev." },
  ],
};

const existingIds = new Set(provider.models.map(({ id }) => id));
const publishedModels = openCodeGoCatalog.models.filter(({ id }) => !existingIds.has(id));
provider.models.push(...publishedModels.map(getOpenCodeRegistryModel));
for (const transport of openCodeTransports("go", routerHeaders)) {
  const modelIds = publishedModels.filter(model => model.supportedFormats.includes(transport.format)).map(model => model.id);
  if (modelIds.length) provider.transports.push({ ...transport, modelIds });
}
provider.models.push(...unlistedOpenCodeChatModels(["step-5-preview", "beam-free", "longcat-2.5-free", "hy4-flash-free"], openCodeGoCatalog));

export default provider;
