import { modelKind, normalizeModel } from "../open-sse/providers/models/schema.js";
import { TTS_MODELS_CONFIG } from "../open-sse/config/ttsModels.js";

const serviceCatalogs = {
  embedding: "embeddingConfig", tts: "ttsConfig", stt: "sttConfig", image: "imageConfig",
  imageToText: "imageToTextConfig", video: "videoConfig", music: "musicConfig",
};

// Include model selectors from media adapters and standalone TTS tables.
// Voice names supplied as an additional request parameter are not model IDs.
export function providerEntries(provider) {
  const entries = new Map();
  function add(raw, kind, source, role = "model") {
    const model = normalizeModel(raw);
    if (!model.id) throw new Error(`Missing model ID in ${provider.id}/${source}`);
    const key = `${kind}/${model.id}`;
    const previous = entries.get(key);
    if (previous) {
      previous.sources.push(source);
      // Top-level registry fields take precedence over nested presentation defaults.
      previous.model = { ...model, ...previous.model };
    } else {
      entries.set(key, { model, kind, sources: [source], role });
    }
  }
  for (const row of provider.models || []) add(row, modelKind(normalizeModel(row), provider), "models");
  for (const [kind, config] of Object.entries(serviceCatalogs)) {
    for (const row of provider[config]?.models || []) add(row, kind, `${config}.models`);
  }
  const tts = TTS_MODELS_CONFIG[provider.id];
  for (const row of tts?.models || []) add(row, "tts", "TTS_MODELS_CONFIG.models");
  for (const row of tts?.defaults || []) {
    const role = provider.id === "google-tts" ? "language-selector" : "voice-selector";
    add(row, "tts", "TTS_MODELS_CONFIG.defaults", role);
  }
  if (provider.searchConfig || provider.searchViaChat) add({ id: "search", name: "Search" }, "webSearch", provider.searchConfig ? "searchConfig" : "searchViaChat", "service");
  if (provider.fetchConfig) add({ id: "fetch", name: "Fetch" }, "webFetch", "fetchConfig", "service");
  return entries.values();
}
