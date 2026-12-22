import { openRouterSpeech } from "../providers/metadata/openrouterSpeech.js";
import { GOOGLE_TTS_LANGUAGES } from "./googleTtsLanguages.js";

// ── Voice definitions (DRY — reused across providers) ──────────────────────
const VOICES = {
  alloy:   { id: "alloy",   name: "Alloy" },
  ash:     { id: "ash",     name: "Ash" },
  ballad:  { id: "ballad",  name: "Ballad" },
  cedar:   { id: "cedar",   name: "Cedar" },
  coral:   { id: "coral",   name: "Coral" },
  echo:    { id: "echo",    name: "Echo" },
  fable:   { id: "fable",   name: "Fable" },
  marin:   { id: "marin",   name: "Marin" },
  nova:    { id: "nova",    name: "Nova" },
  onyx:    { id: "onyx",    name: "Onyx" },
  sage:    { id: "sage",    name: "Sage" },
  shimmer: { id: "shimmer", name: "Shimmer" },
  verse:   { id: "verse",   name: "Verse" },
};

const v = (...keys) => keys.map((k) => ({ ...VOICES[k], type: "tts" }));

// 9 voices for tts-1 / tts-1-hd
const VOICES_STANDARD = v("alloy", "ash", "coral", "echo", "fable", "nova", "onyx", "sage", "shimmer");
// 13 voices for gpt-4o-mini-tts
const VOICES_FULL = v("alloy", "ash", "ballad", "cedar", "coral", "echo", "fable", "marin", "nova", "onyx", "sage", "shimmer", "verse");

// Gemini prebuilt voices (30 voices, multi-language auto-detect)
const GEMINI_VOICES = [
  "Zephyr", "Puck", "Charon", "Kore", "Fenrir", "Leda", "Orus", "Aoede",
  "Callirrhoe", "Autonoe", "Enceladus", "Iapetus", "Umbriel", "Algieba",
  "Despina", "Erinome", "Algenib", "Rasalgethi", "Laomedeia", "Achernar",
  "Alnilam", "Schedar", "Gacrux", "Pulcherrima", "Achird", "Zubenelgenubi",
  "Vindemiatrix", "Sadachbia", "Sadaltager", "Sulafat",
].map((id) => ({ id, name: id, type: "tts" }));

// Xiaomi MiMo preset voices (from https://mimo.mi.com/docs/zh-CN/quick-start/usage-guide/audio/speech-synthesis-v2.5).
// Voice id is passed via `audio.voice`; `mimo_default` = default (冰糖 on CN cluster, Mia elsewhere).
// Voices are language-independent — the spoken language is a separate hint, not bound to the voice.
const MIMO_VOICES = [
  { id: "mimo_default", name: "mimo_default" },
  { id: "冰糖",           name: "冰糖" },
  { id: "茉莉",           name: "茉莉" },
  { id: "苏打",           name: "苏打" },
  { id: "白桦",           name: "白桦" },
  { id: "Mia",           name: "Mia" },
  { id: "Chloe",         name: "Chloe" },
  { id: "Milo",          name: "Milo" },
  { id: "Dean",          name: "Dean" },
].map((v) => ({ type: "tts", ...v }));

// Phonon catalog from upstream Ollama Local TTS support (31a9d262). These
// are selectable tags, not a claim that a tag is installed on a given server.
export const OLLAMA_PHONON_MODELS = [
  { id: "phonon", name: "Phonon" },
  { id: "phonon:latest", name: "Phonon (Latest)" },
  { id: "phonon:multilingual", name: "Phonon Multilingual" },
  { id: "phonon:40m-multilingual", name: "Phonon 40M Multilingual" },
  { id: "phonon:en", name: "Phonon English" },
  { id: "phonon:31m-en", name: "Phonon 31M English" },
  { id: "phonon:40m-en", name: "Phonon 40M English" },
  { id: "phonon:de", name: "Phonon German" },
  { id: "phonon:40m-de", name: "Phonon 40M German" },
  { id: "phonon:es", name: "Phonon Spanish" },
  { id: "phonon:40m-es", name: "Phonon 40M Spanish" },
  { id: "phonon:fr", name: "Phonon French" },
  { id: "phonon:40m-fr", name: "Phonon 40M French" },
  { id: "phonon:pt", name: "Phonon Portuguese" },
  { id: "phonon:40m-pt", name: "Phonon 40M Portuguese" },
].map((model) => ({ ...model, type: "tts" }));

const PHONON_VOICES = [
  "default", "Zoey", "Juniper", "Everly", "Harper", "Hadley", "Delia",
  "Easton", "Micah", "Trevor", "Russell", "Preston", "Miles", "Maeve",
  "Freya", "Pippa", "Elodie-Rose", "Imogen", "Lottie", "Bryony", "Alfie",
  "Hugh", "Edwin", "Spencer", "Toby", "Teddy", "Azgorath",
  "Captain Silas Blackwater", "Fairy Godmother", "Fennick the Young Elf",
  "Grub the Ogre", "Master Aldric", "Morwenna of the Deep", "Old Mortlake",
  "Sir Bramwell", "The Snow Queen", "The Thing Under the Stairs",
  "Vyrmathrax the Ancient",
].map((id) => ({ id, name: id === "default" ? "Default" : id, type: "tts" }));
const PHONON_DEFAULT_VOICE = PHONON_VOICES.slice(0, 1);

// ── TTS Config (config-driven, single source of truth) ─────────────────────
export const TTS_MODELS_CONFIG = {
  openai: {
    models: [
      { id: "gpt-4o-mini-tts", name: "GPT-4o Mini TTS", type: "tts" },
      { id: "tts-1-hd",        name: "TTS-1 HD",        type: "tts" },
      { id: "tts-1",           name: "TTS-1",           type: "tts" },
    ],
    voices: {
      "gpt-4o-mini-tts": VOICES_FULL,
      "tts-1":           VOICES_STANDARD,
      "tts-1-hd":        VOICES_STANDARD,
    },
    // Flat voice list (all unique voices) for backward compat
    allVoices: VOICES_FULL,
  },
  openrouter: {
    models: [
      ...openRouterSpeech.map(({ id, name }) => ({ id, name, type: "tts" })),
      { id: "openai/gpt-4o-mini-tts", name: "GPT-4o Mini TTS", type: "tts" },
      { id: "openai/tts-1-hd",        name: "TTS-1 HD",        type: "tts" },
      { id: "openai/tts-1",           name: "TTS-1",           type: "tts" },
    ],
    voices: {
      ...Object.fromEntries(openRouterSpeech.map(({ id, voices }) => [
        id, voices.map(voice => ({ id: voice, name: voice, type: "tts" })),
      ])),
      "openai/gpt-4o-mini-tts": VOICES_FULL,
      "openai/tts-1":           VOICES_STANDARD,
      "openai/tts-1-hd":        VOICES_STANDARD,
    },
    allVoices: VOICES_FULL,
  },
  elevenlabs: {
    models: [
      { id: "eleven_v4", name: "Eleven v4", type: "tts" },
      { id: "eleven_v4_turbo", name: "Eleven v4 Turbo", type: "tts" },
      { id: "eleven_flash_v2_5",      name: "Flash v2.5 (Fastest)",      type: "tts" },
      { id: "eleven_turbo_v2_5",      name: "Turbo v2.5 (Fast)",         type: "tts" },
      { id: "eleven_multilingual_v2", name: "Multilingual v2 (Quality)",  type: "tts" },
      { id: "eleven_monolingual_v1",  name: "Monolingual v1 (English)",  type: "tts" },
    ],
    // voices come from API, not hardcoded
  },
  inworld: {
    models: [
      { id: "inworld-tts-2", name: "Inworld TTS 2", type: "tts" },
      { id: "inworld-tts-2-flash", name: "Inworld TTS 2 Flash", type: "tts" },
    ],
    // Voice IDs are supplied explicitly; no new voice catalog was verified.
  },
  "edge-tts": {
    defaults: [
      { id: "en-US-AriaNeural",    name: "Aria (en-US)",    type: "tts" },
      { id: "en-US-GuyNeural",     name: "Guy (en-US)",     type: "tts" },
      { id: "en-GB-SoniaNeural",   name: "Sonia (en-GB)",   type: "tts" },
      { id: "vi-VN-HoaiMyNeural",  name: "Hoai My (vi-VN)", type: "tts" },
      { id: "vi-VN-NamMinhNeural", name: "Nam Minh (vi-VN)", type: "tts" },
      { id: "zh-CN-XiaoxiaoNeural", name: "Xiaoxiao (zh-CN)", type: "tts" },
      { id: "zh-CN-YunxiNeural",   name: "Yunxi (zh-CN)",   type: "tts" },
      { id: "fr-FR-DeniseNeural",  name: "Denise (fr-FR)",  type: "tts" },
      { id: "de-DE-KatjaNeural",   name: "Katja (de-DE)",   type: "tts" },
      { id: "ja-JP-NanamiNeural",  name: "Nanami (ja-JP)",  type: "tts" },
      { id: "ko-KR-SunHiNeural",   name: "SunHi (ko-KR)",   type: "tts" },
    ],
  },
  "local-device": {
    defaults: [
      { id: "default", name: "System Default Voice", type: "tts" },
    ],
  },
  "google-tts": {
    defaults: GOOGLE_TTS_LANGUAGES,
  },
  gemini: {
    models: [
      { id: "gemini-3.1-flash-tts-preview", name: "Gemini 3.1 Flash TTS", type: "tts" },
      { id: "gemini-2.5-flash-preview-tts", name: "Gemini 2.5 Flash TTS", type: "tts" },
      { id: "gemini-2.5-pro-preview-tts",   name: "Gemini 2.5 Pro TTS",   type: "tts" },
      { id: "gemini-3.8-flash-tts", name: "Gemini 3.8 Flash TTS", type: "tts" },
      { id: "gemini-3.8-flash-lite-tts", name: "Gemini 3.8 Flash Lite TTS", type: "tts" },
    ],
    voices: {
      "gemini-3.8-flash-tts": GEMINI_VOICES,
      "gemini-3.8-flash-lite-tts": GEMINI_VOICES,
      "gemini-3.1-flash-tts-preview": GEMINI_VOICES,
      "gemini-2.5-flash-preview-tts": GEMINI_VOICES,
      "gemini-2.5-pro-preview-tts":   GEMINI_VOICES,
    },
    allVoices: GEMINI_VOICES,
  },
  "xiaomi-mimo": {
    models: [
      { id: "mimo-v2.5-tts", name: "MiMo V2.5 TTS", type: "tts" },
    ],
    voices: {
      "mimo-v2.5-tts": MIMO_VOICES,
    },
  },
  "ollama-local": {
    models: OLLAMA_PHONON_MODELS,
    voices: Object.fromEntries(OLLAMA_PHONON_MODELS.map(({ id }) => [
      id,
      ["phonon", "phonon:latest", "phonon:en", "phonon:31m-en", "phonon:40m-en"].includes(id)
        ? PHONON_VOICES : PHONON_DEFAULT_VOICE,
    ])),
    allVoices: PHONON_VOICES,
  },
};

// ── Helper: get voices for a specific model ────────────────────────────────
export function getTtsVoicesForModel(provider, modelId) {
  const cfg = TTS_MODELS_CONFIG[provider];
  if (!cfg?.voices) return null;
  return cfg.voices[modelId] || cfg.allVoices || null;
}

// ── Build flat entries for PROVIDER_MODELS backward compat ─────────────────
export function buildTtsProviderModels() {
  const entries = {};
  for (const [provider, cfg] of Object.entries(TTS_MODELS_CONFIG)) {
    if (cfg.models) entries[`${provider}-tts-models`] = cfg.models;
    if (cfg.allVoices) entries[`${provider}-tts-voices`] = cfg.allVoices;
    if (cfg.defaults) entries[provider] = cfg.defaults;
  }
  // Keep openai-tts-voices key pointing to full voice list for backward compat
  entries["openai-tts-voices"] = TTS_MODELS_CONFIG.openai.allVoices;
  entries["openrouter-tts-voices"] = TTS_MODELS_CONFIG.openrouter.allVoices;
  return entries;
}
