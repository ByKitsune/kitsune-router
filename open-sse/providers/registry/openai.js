const gptImage26Params = ["n", "size", "quality", "background", "output_format", "complexity", "frame_count", "frame_duration_ms"];
const nativeChatModels = [
  { id: "gpt-audio-1.5", name: "GPT Audio 1.5" },
  { id: "gpt-5-search-api", name: "GPT-5 Search API" },
].map(model => ({ ...model, targetFormat: "openai", supportedFormats: ["openai"] }));

export default {
  id: "openai",
  priority: 30,
  alias: "openai",
  display: {
    name: "OpenAI",
    icon: "auto_awesome",
    color: "#10A37F",
    textIcon: "OA",
    website: "https://platform.openai.com",
    notice: {
      apiKeyUrl: "https://platform.openai.com/api-keys",
    },
  },
  category: "apikey",
  thinkingConfig: {
    options: [
      "auto",
      "none",
      "low",
      "medium",
      "high",
    ],
    defaultMode: "auto",
  },
  transport: {
    baseUrl: "https://api.openai.com/v1/chat/completions",
    forceStream: true,
    // Native JSON includes audio IDs and bytes or search citation annotations.
    // Honor the caller's mode so these fields survive a non-streaming request.
    honorClientStreamFor: nativeChatModels.map(model => model.id),
    quirks: { preservePromptCacheKey: true },
  },
  // A model's targetFormat is the translation fallback; supportedFormats prevents
  // Chat Completions passthrough for models whose tools require Responses.
  transports: [
    { format: "openai", baseUrl: "https://api.openai.com/v1/chat/completions" },
    { format: "openai-responses", baseUrl: "https://api.openai.com/v1/responses" },
  ],
  models: [
    // Scheduled API shutdowns: https://developers.openai.com/api/docs/deprecations.md
    // Publisher-deprecated models remain resolvable for stored routes, but are
    // excluded from new advertisements even before their shutdown date.
    { id: "gpt-6.3-astra", name: "GPT-6.3 Astra", targetFormat: "openai-responses", supportedFormats: ["openai", "openai-responses"] },
    // https://developers.openai.com/api/docs/models/gpt-6.1-sol.md
    { id: "gpt-6.1-sol", name: "GPT-6.1 Sol", targetFormat: "openai-responses", supportedFormats: ["openai-responses"] },
    // Tool calling for the GPT-6.2 API models requires Responses.
    { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", targetFormat: "openai-responses", supportedFormats: ["openai-responses"] },
    { id: "gpt-6.2-astra", name: "GPT-6.2 Astra", targetFormat: "openai-responses", supportedFormats: ["openai-responses"] },
    // The publisher exposes these literal configurations via the Responses API.
    ...[
      ["gpt-6.3-astra-healthcare", "GPT-6.3 Astra Healthcare"],
      ["gpt-6.2-astra-healthcare", "GPT-6.2 Astra Healthcare"],
      ["gpt-6.2-sol-healthcare", "GPT-6.2 Sol Healthcare"],
      ["gpt-6-astra-healthcare", "GPT-6 Astra Healthcare"],
      ["gpt-6.1-sol-healthcare", "GPT-6.1 Sol Healthcare"],
      ["gpt-6.1-terra-healthcare", "GPT-6.1 Terra Healthcare"],
      ["gpt-6-luna-healthcare", "GPT-6 Luna Healthcare"],
    ].map(([id, name]) => ({ id, name, targetFormat: "openai-responses", supportedFormats: ["openai-responses"] })),
    // Chat Completions is supported upstream, but tool calling requires Responses.
    // Route all client formats through Responses until routing can depend on the request body.
    { id: "gpt-6.1-terra", name: "GPT-6.1 Terra", targetFormat: "openai-responses", supportedFormats: ["openai-responses"] },
    { id: "gpt-6-astra", name: "GPT-6 Astra" },
    { id: "gpt-6-sol", name: "GPT-6 Sol" },
    { id: "gpt-6-luna", name: "GPT-6 Luna" },
    { id: "gpt-5.6-sol", name: "GPT-5.6 Sol" },
    { id: "gpt-5.6", name: "GPT-5.6 (Sol Alias)" },
    { id: "gpt-5.6-terra", name: "GPT-5.6 Terra" },
    { id: "gpt-5.6-luna", name: "GPT-5.6 Luna" },
    // Responses-only API models; API availability does not establish Codex entitlement.
    { id: "gpt-5.6-cyber", name: "GPT-5.6 Cyber", targetFormat: "openai-responses", supportedFormats: ["openai-responses"] },
    { id: "chat-latest", name: "Chat Latest" },
    ...nativeChatModels,
    { id: "gpt-5.3-codex", deprecated: true, name: "GPT-5.3 Codex", targetFormat: "openai-responses", supportedFormats: ["openai-responses"], deprecationDate: "2027-04-01", deprecationNotice: "Scheduled API shutdown April 1, 2027. Migrate to GPT-6.2 Sol." },
    { id: "gpt-5.5", name: "GPT 5.5" },
    { id: "gpt-5.5-pro", name: "GPT 5.5 Pro", targetFormat: "openai-responses", supportedFormats: ["openai-responses"] },
    { id: "gpt-5.4", name: "GPT-5.4" },
    { id: "gpt-5.4-mini", name: "GPT-5.4 Mini" },
    { id: "gpt-5.4-nano", deprecated: true, name: "GPT-5.4 Nano", deprecationDate: "2027-04-01", deprecationNotice: "Scheduled API shutdown April 1, 2027; migrate to GPT-6 Luna." },
    { id: "gpt-5.4-pro", name: "GPT-5.4 Pro", targetFormat: "openai-responses", supportedFormats: ["openai-responses"] },
    { id: "gpt-5.2", name: "GPT-5.2" },
    { id: "gpt-5.2-pro", name: "GPT-5.2 Pro", targetFormat: "openai-responses", supportedFormats: ["openai-responses"] },
    { id: "gpt-5.1", deprecated: true, name: "GPT-5.1", deprecationDate: "2027-04-01", deprecationNotice: "Scheduled API shutdown April 1, 2027. Migrate to GPT-6.2 Sol." },
    { id: "gpt-5", deprecated: true, name: "GPT-5", deprecationDate: "2026-12-11", deprecationNotice: "Scheduled API shutdown December 11, 2026. Migrate to GPT-6.2 Sol." },
    { id: "gpt-5-mini", deprecated: true, name: "GPT-5 Mini", deprecationDate: "2026-12-11", deprecationNotice: "Scheduled API shutdown December 11, 2026. Migrate to GPT-6.1 Terra." },
    { id: "gpt-5-nano", deprecated: true, name: "GPT-5 Nano", deprecationDate: "2026-12-11", deprecationNotice: "Scheduled API shutdown December 11, 2026. Migrate to GPT-6 Luna." },
    { id: "gpt-5-pro", deprecated: true, name: "GPT-5 Pro", targetFormat: "openai-responses", supportedFormats: ["openai-responses"], deprecationDate: "2026-12-11", deprecationNotice: "Scheduled API shutdown December 11, 2026. Migrate to GPT-6.2 Sol with reasoning.mode: pro on Responses." },
    { id: "gpt-4o", deprecated: true, name: "GPT-4o", deprecationDate: "2027-01-14", deprecationNotice: "Scheduled API shutdown January 14, 2027. Migrate to GPT-6 Luna." },
    { id: "gpt-4o-2024-08-06", deprecated: true, name: "GPT-4o (2024-08-06)", deprecationDate: "2027-01-14", deprecationNotice: "Scheduled API shutdown January 14, 2027. Migrate to GPT-6 Luna." },
    { id: "gpt-4o-2024-11-20", deprecated: true, name: "GPT-4o (2024-11-20)", deprecationDate: "2027-01-14", deprecationNotice: "Scheduled API shutdown January 14, 2027. Migrate to GPT-6 Luna." },
    { id: "gpt-4o-mini", deprecated: true, name: "GPT-4o Mini", deprecationDate: "2027-01-14", deprecationNotice: "Scheduled API shutdown January 14, 2027. Migrate to GPT-6 Luna." },
    { id: "gpt-4-turbo", deprecated: true, name: "GPT-4 Turbo", deprecationDate: "2026-10-23", deprecationNotice: "Scheduled API shutdown October 23, 2026; migrate to GPT-5.6 Sol." },
    { id: "gpt-4.1", deprecated: true, name: "GPT-4.1", deprecationDate: "2027-01-14", deprecationNotice: "Scheduled API shutdown January 14, 2027. Migrate to GPT-6 Luna." },
    { id: "gpt-4.1-mini", deprecated: true, name: "GPT-4.1 Mini", deprecationDate: "2027-01-14", deprecationNotice: "Scheduled API shutdown January 14, 2027. Migrate to GPT-6 Luna." },
    { id: "gpt-4.1-nano", deprecated: true, name: "GPT-4.1 Nano", deprecationDate: "2026-10-23", deprecationNotice: "Scheduled API shutdown October 23, 2026; migrate to GPT-5.6 Luna." },
    { id: "o3", deprecated: true, name: "O3", deprecationDate: "2026-12-11", deprecationNotice: "Scheduled API shutdown December 11, 2026. Migrate to GPT-6.2 Sol." },
    { id: "o3-mini", deprecated: true, name: "O3 Mini", deprecationDate: "2026-10-23", deprecationNotice: "Scheduled API shutdown October 23, 2026; migrate to GPT-5.6 Sol." },
    { id: "o3-pro", deprecated: true, name: "O3 Pro", targetFormat: "openai-responses", supportedFormats: ["openai-responses"], deprecationDate: "2026-12-11", deprecationNotice: "Scheduled API shutdown December 11, 2026. Migrate to GPT-6.2 Sol with reasoning.mode: pro on Responses." },
    { id: "o4-mini", deprecated: true, name: "O4 Mini", deprecationDate: "2026-10-23", deprecationNotice: "Scheduled API shutdown October 23, 2026; migrate to GPT-5.6 Terra." },
    { id: "o1", deprecated: true, name: "O1", deprecationDate: "2026-10-23", deprecationNotice: "Scheduled API shutdown October 23, 2026; migrate to GPT-5.6 Sol." },
    { id: "o1-pro", deprecated: true, name: "O1 Pro", targetFormat: "openai-responses", supportedFormats: ["openai-responses"], deprecationDate: "2026-10-23", deprecationNotice: "Scheduled API shutdown October 23, 2026; migrate to GPT-5.6 Sol with reasoning.mode: pro." },
    { id: "text-embedding-3-large", name: "Text Embedding 3 Large", kind: "embedding" },
    { id: "text-embedding-3-small", name: "Text Embedding 3 Small", kind: "embedding" },
    { id: "text-embedding-ada-002", name: "Text Embedding Ada 002", kind: "embedding" },
    { id: "tts-1", deprecated: true, name: "TTS-1", kind: "tts", deprecationDate: "2027-01-06", deprecationNotice: "Scheduled API shutdown January 6, 2027; migrate to GPT Realtime 2.1 Mini via the Realtime API." },
    { id: "tts-1-hd", deprecated: true, name: "TTS-1 HD", kind: "tts", deprecationDate: "2027-01-06", deprecationNotice: "Scheduled API shutdown January 6, 2027; migrate to GPT Realtime 2.1 Mini via the Realtime API." },
    { id: "gpt-4o-mini-tts", deprecated: true, name: "GPT-4o Mini TTS", kind: "tts", deprecationDate: "2027-01-06", deprecationNotice: "Scheduled API shutdown January 6, 2027. Migrate to GPT Realtime 2.1 Mini via the Realtime API." },
    { id: "whisper-1", deprecated: true, name: "Whisper 1", params: ["language","response_format","temperature","prompt"], kind: "stt", deprecationDate: "2027-02-26", deprecationNotice: "Scheduled API shutdown February 26, 2027; migrate to GPT Transcribe or GPT Live Transcribe." },
    { id: "gpt-4o-transcribe", deprecated: true, name: "GPT-4o Transcribe", params: ["language","response_format","temperature","prompt"], kind: "stt", deprecationDate: "2027-02-26", deprecationNotice: "Scheduled API shutdown February 26, 2027; migrate to GPT Transcribe or GPT Live Transcribe." },
    { id: "gpt-4o-mini-transcribe", deprecated: true, name: "GPT-4o Mini Transcribe", params: ["language","response_format","temperature","prompt"], kind: "stt", deprecationDate: "2027-02-26", deprecationNotice: "Scheduled API shutdown February 26, 2027; migrate to GPT Transcribe or GPT Live Transcribe." },
    { id: "gpt-transcribe", name: "GPT Transcribe", params: ["language","response_format","temperature","prompt"], kind: "stt" },
    { id: "gpt-image-2.5-flare", name: "GPT Image 2.5 Flare", params: ["n", "size", "quality", "background", "output_format"], kind: "image" },
    { id: "gpt-image-2.5-sunburst", name: "GPT Image 2.5 Sunburst", params: ["n", "size", "quality", "background", "output_format"], kind: "image" },
    { id: "gpt-image-2.6-flare", name: "GPT Image 2.6 Flare", params: gptImage26Params, kind: "image" },
    { id: "gpt-image-2.6-sunburst", name: "GPT Image 2.6 Sunburst", params: gptImage26Params, kind: "image" },
    { id: "gpt-image-1", deprecated: true, name: "GPT Image 1", params: ["n","size","quality","response_format"], kind: "image", deprecationDate: "2026-10-23", deprecationNotice: "Scheduled API shutdown October 23, 2026; migrate to GPT Image 2.5 Sunburst or Flare." },
    { id: "gpt-image-2", deprecated: true, name: "GPT Image 2", params: ["n", "size", "quality", "background", "output_format"], kind: "image", deprecationDate: "2027-02-10", deprecationNotice: "Scheduled API shutdown February 10, 2027. Migrate to GPT Image 2.6 Sunburst or Flare." },
  ],
  serviceKinds: ["llm","embedding","tts","stt","image","imageToText","webSearch"],
  ttsConfig: {
    baseUrl: "https://api.openai.com/v1/audio/speech",
    authType: "apikey",
    authHeader: "bearer",
    format: "openai",
    // The publisher has deprecated every model supported by this Speech lane.
    // Realtime replacements require another protocol, so require an explicit route.
    defaultModel: null,
  },
  sttConfig: {
    baseUrl: "https://api.openai.com/v1/audio/transcriptions",
    authType: "apikey",
    authHeader: "bearer",
    format: "openai",
  },
  embeddingConfig: { baseUrl: "https://api.openai.com/v1/embeddings", authType: "apikey", authHeader: "bearer" },
  imageConfig: { baseUrl: "https://api.openai.com/v1/images/generations" },
  // GPT-6 Luna hosted web_search requires Responses, including flat URL citations.
  // https://developers.openai.com/api/docs/models/gpt-6-luna
  searchViaChat: {
    defaultModel: "gpt-6-luna",
    endpoint: "https://api.openai.com/v1/responses",
    pricingUrl: "https://openai.com/api/pricing",
  },
};
