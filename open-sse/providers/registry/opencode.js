import { BRAND } from "../../../branding/identity.mjs";
import { OPENCODE_FREE_OVERLOAD } from "../../config/errorConfig.js";
import { getOpenCodeRegistryModel, isFreeOpenCodeModel, OPENCODE_CATALOG_URLS, unlistedOpenCodeChatModels } from "../../config/opencodeCatalog.js";
import { openCodeZenCatalog } from "../metadata/opencodeCatalogData.js";

const bundledFreeModels = openCodeZenCatalog.models.filter(isFreeOpenCodeModel).map(getOpenCodeRegistryModel);

const provider = {
  id: "opencode",
  priority: 40,
  hasFree: true,
  alias: "oc",
  uiAlias: "oc",
  display: {
    name: "OpenCode Free",
    icon: "terminal",
    color: "#E87040",
    textIcon: "OC",
    notice: { text: "OpenCode requires an eligible OpenCode client session for free chat models." },
  },
  category: "free",
  noAuth: true,
  transport: {
    baseUrl: "https://opencode.ai",
    headers: {
      "User-Agent": BRAND.binary,
      // OpenCode's signed-out transport uses a fixed public credential.
      // Never copy the downstream gateway key into this header.
      Authorization: "Bearer public",
    },
    noAuth: true,
    forceStream: true,
    retry: { 429: OPENCODE_FREE_OVERLOAD },
    reasoningInject: { scope: "all" },
    quirks: { reasoningAliasFields: true },
  },
  models: [
    { id: "muse-spark-1.2-contributor-free", name: "Muse Spark 1.2 Contributor Free", targetFormat: "openai-responses", deprecated: true, deprecationNotice: "Unlisted in the current OpenCode Zen catalog and marked deprecated by models.dev." },
    // Only documented Chat routes. The SystemOne/Jev wire is not implemented here.
    { id: "deepseek-v4.1-flash-free", name: "DeepSeek V4.1 Flash Free", targetFormat: "openai", supportedFormats: ["openai"] },
    { id: "minimax-m3.1-flash-free", name: "MiniMax M3.1 Flash Free", targetFormat: "openai", supportedFormats: ["openai"], deprecated: true, deprecationNotice: "Unlisted in the current OpenCode Zen catalog and marked deprecated by models.dev." },
    // The legacy Muse routes use Responses; the format is per model.
    { id: "muse-spark-1.3-contributor-free", name: "Muse Spark 1.3 Contributor Free", targetFormat: "openai-responses", deprecated: true, deprecationNotice: "Unlisted in the current OpenCode Zen catalog and marked deprecated by models.dev." },
    // 9Router v0.6.5 saved route. Absent from the public Free catalog.
    { id: "union-alpha", name: "Union Alpha Free", targetFormat: "claude", supportedFormats: ["claude"], deprecated: true, deprecationNotice: "Unlisted by OpenCode. Kept for saved routes." },
    // Exact hosted IDs and Chat Completions routes verified in the provider docs.
    { id: "fledge-alpha-free", name: "Fledge Alpha Free", targetFormat: "openai", supportedFormats: ["openai"], deprecated: true, deprecationNotice: "Unlisted in the current OpenCode Zen catalog and marked deprecated by models.dev." },
    { id: "ling-3.1-flash-free", name: "Ling 3.1 Flash Free", targetFormat: "openai", supportedFormats: ["openai"], deprecated: true, deprecationNotice: "Unlisted in the current OpenCode Zen catalog and marked deprecated by models.dev." },
    { id: "longcat-2.5-preview-free", name: "LongCat 2.5 Preview Free", targetFormat: "openai", supportedFormats: ["openai"], deprecated: true, deprecationNotice: "Unlisted in the current OpenCode Zen catalog and marked deprecated by models.dev." },
    { id: "space-bunny-free", name: "Space Bunny Free", targetFormat: "openai", supportedFormats: ["openai"], deprecated: true, deprecationNotice: "Unlisted in the current OpenCode Zen catalog and marked deprecated by models.dev." },
    { id: "mimo-v2.6-flash-free", name: "MiMo-V2.6-Flash Free", targetFormat: "openai", supportedFormats: ["openai"] },
    // OpenCode described this free listing as limited-time. Its December 2
    // Zen catalog and current model docs omit it, while models.dev marks it
    // deprecated. Keep the exact route and avoid inferring a shutdown date.
    { id: "glm-5.3-flash-free", name: "GLM-5.3-Flash Free", targetFormat: "openai", supportedFormats: ["openai"], deprecated: true },
    // Exact hosted routes from official OpenCode v1.19.5 documentation.
    {"id": "cat-jam-free", "name": "Cat Jam Free", "targetFormat": "openai", "supportedFormats": ["openai"], deprecated: true, deprecationNotice: "Unlisted in the current OpenCode Zen catalog and marked deprecated by models.dev." },
    {"id": "step-5-preview-free", "name": "Step 5 Preview Free", "targetFormat": "openai", "supportedFormats": ["openai"], deprecated: true, deprecationNotice: "Unlisted in the current OpenCode Zen catalog and marked deprecated by models.dev." },
    {"id": "exo-free", "name": "Exo Free", "targetFormat": "openai", "supportedFormats": ["openai"], deprecated: true, deprecationNotice: "Unlisted in the current OpenCode Zen catalog and marked deprecated by models.dev." },
    {"id": "mimo-v2.5-free", "name": "MiMo-V2.5 Free", "targetFormat": "openai", "supportedFormats": ["openai"], deprecated: true, deprecationNotice: "Unlisted in the current OpenCode Zen catalog and marked deprecated by models.dev." },
    {"id": "ling-3.0-flash-fin-free", "name": "Ling 3.0 Flash Fin Free", "targetFormat": "openai", "supportedFormats": ["openai"], deprecated: true, deprecationNotice: "Unlisted in the current OpenCode Zen catalog and marked deprecated by models.dev." },
    {"id": "nemotron-3-ultra-free", "name": "Nemotron 3 Ultra Free", "targetFormat": "openai", "supportedFormats": ["openai"], deprecated: true, deprecationNotice: "Unlisted in the current OpenCode Zen catalog and marked deprecated by models.dev." },
    {"id": "nemotron-3.5-lightning-free", "name": "Nemotron 3.5 Lightning Free", "targetFormat": "openai", "supportedFormats": ["openai"]},
  ],
  modelsFetcher: { url: OPENCODE_CATALOG_URLS.zen, type: "opencode-free" },
  passthroughModels: true,
};

const existingIds = new Set(provider.models.map(({ id }) => id));
provider.models.push(...bundledFreeModels.filter(({ id }) => !existingIds.has(id)));
provider.models.push(...unlistedOpenCodeChatModels(["longcat-2.5-free", "inkling-2-small-free", "beam-free"], openCodeZenCatalog)
  .filter(({ id }) => !existingIds.has(id)));

export default provider;
