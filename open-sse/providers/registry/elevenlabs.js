// Recorded Scribe, not the Realtime/Live WebSocket models.
// https://elevenlabs.io/docs/api-reference/speech-to-text/convert
const scribeParams = [
  "language", "response_format", "timestamps_granularity", "diarize", "num_speakers",
  "diarization_threshold", "tag_audio_events", "temperature", "seed",
];

export default {
  id: "elevenlabs",
  alias: "el",
  display: {
    name: "ElevenLabs",
    icon: "record_voice_over",
    color: "#6C47FF",
    textIcon: "EL",
    website: "https://elevenlabs.io",
    notice: {
      apiKeyUrl: "https://elevenlabs.io/app/settings/api-keys"
    }
  },
  category: "apikey",
  authType: "apikey",
  models: [
    { id: "eleven_v4", name: "Eleven v4", kind: "tts" },
    { id: "eleven_v4_turbo", name: "Eleven v4 Turbo", kind: "tts" },
    { id: "eleven_v3", name: "Eleven v3", kind: "tts" },
    { id: "eleven_flash_v2_5", name: "Eleven Flash v2.5 (Low Latency)", kind: "tts" },
    { id: "eleven_multilingual_v2", name: "Eleven Multilingual v2", kind: "tts" },
    { id: "eleven_turbo_v2_5", name: "Eleven Turbo v2.5", kind: "tts" },
    { id: "scribe_v3", name: "Scribe v3", kind: "stt", params: scribeParams },
    { id: "scribe_v2", name: "Scribe v2", kind: "stt", params: scribeParams },
    { id: "scribe_v1", name: "Scribe v1", kind: "stt", params: scribeParams, deprecated: true },
  ],
  serviceKinds: ["tts", "stt"],
  sttConfig: {
    baseUrl: "https://api.elevenlabs.io/v1/speech-to-text",
    authType: "apikey",
    authHeader: "xi-api-key",
    format: "elevenlabs-stt",
  },
  ttsConfig: {
    baseUrl: "https://api.elevenlabs.io/v1/text-to-speech",
    authType: "apikey",
    authHeader: "xi-api-key",
    format: "elevenlabs",
    models: [
      { id: "eleven_v4", name: "Eleven v4" },
      { id: "eleven_v4_turbo", name: "Eleven v4 Turbo" },
      {
        id: "eleven_v3",
        name: "Eleven v3 (Flagship)"
      },
      {
        id: "eleven_flash_v2_5",
        name: "Eleven Flash v2.5 (Low Latency)"
      },
      {
        id: "eleven_multilingual_v2",
        name: "Eleven Multilingual v2"
      },
      {
        id: "eleven_turbo_v2_5",
        name: "Eleven Turbo v2.5 (Superseded by Flash)"
      }
    ]
  }
};
