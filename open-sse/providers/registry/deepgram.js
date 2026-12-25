// https://developers.deepgram.com/docs/diarization — Nova batch only, not Whisper.
const transcriptParams = ["language", "response_format", "multichannel"];
const novaParams = [...transcriptParams, "diarize", "diarize_model"];

export default {
  id: "deepgram",
  priority: 20,
  alias: "deepgram",
  aliases: [
    "dg",
  ],
  uiAlias: "dg",
  display: {
    name: "Deepgram",
    icon: "mic",
    color: "#13EF93",
    textIcon: "DG",
    website: "https://deepgram.com",
    notice: {
      text: "$200 free credit on signup (no card required). Aura-1: $0.015/1k chars, Aura-2: $0.030/1k chars (Pay-As-You-Go).",
      apiKeyUrl: "https://console.deepgram.com/api-keys",
    },
  },
  category: "apikey",
  authType: "apikey",
  transport: {
    baseUrl: "https://api.deepgram.com/v1/listen",
  },
  models: [
    { id: "nova-3", name: "Nova 3", params: novaParams, kind: "stt" },
    { id: "nova-2", name: "Nova 2", params: novaParams, kind: "stt" },
    { id: "whisper-large", name: "Whisper Large", params: transcriptParams, kind: "stt" },
    { id: "nova", name: "Nova", params: novaParams, kind: "stt" },
    // Additional Aura voice IDs are listed by /v1/audio/voices.
    { id: "aura-asteria-en", name: "Aura Asteria (English)", kind: "tts", params: ["response_format"] },
    { id: "aura-2-thalia-en", name: "Aura 2 Thalia (English)", kind: "tts", params: ["response_format"] },
  ],
  serviceKinds: ["stt", "tts"],
  ttsConfig: { baseUrl: "https://api.deepgram.com/v1/speak", authType: "apikey", authHeader: "token", format: "deepgram" },
  sttConfig: { baseUrl: "https://api.deepgram.com/v1/listen", authType: "apikey", authHeader: "token", format: "deepgram" },
};
