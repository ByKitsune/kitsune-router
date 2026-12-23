const transcriptUrl = "https://api.assemblyai.com/v2/transcript";
const current = "assemblyai-stt-3-7";
const previousGeneration = {
  kind: "stt", params: ["language"], deprecated: true,
  deprecationNotice: `Previous generation; choose ${current}. No retirement date has been announced.`,
};

export default {
  id: "assemblyai",
  priority: 30,
  alias: "assemblyai",
  aliases: [
    "aai",
  ],
  uiAlias: "aai",
  display: {
    name: "AssemblyAI",
    icon: "record_voice_over",
    color: "#0062FF",
    textIcon: "AA",
    website: "https://assemblyai.com",
    notice: {
      apiKeyUrl: "https://www.assemblyai.com/app/api-keys",
    },
  },
  category: "apikey",
  authType: "apikey",
  transport: {
    baseUrl: transcriptUrl,
    validateUrl: `${transcriptUrl}?limit=1`,
  },
  models: [
    { id: current, name: "AssemblyAI-STT-3.7", params: ["language"], kind: "stt" },
    { id: "universal-2", name: "Universal 2", params: ["language"], kind: "stt" },
    { id: "universal-3-5-pro", name: "Universal 3.5 Pro", ...previousGeneration },
    { id: "universal-3-pro", name: "Universal 3 Pro", ...previousGeneration },
    { id: "best", name: "Best (Legacy; AssemblyAI-STT-3.7)", kind: "stt", upstreamModelId: current, deprecated: true, deprecationNotice: `Deprecated alias; choose ${current}.` },
    { id: "nano", name: "Nano (Legacy; Universal 2)", kind: "stt", upstreamModelId: "universal-2", deprecated: true, deprecationNotice: "Deprecated alias; choose universal-2." },
  ],
  serviceKinds: ["stt"],
  sttConfig: {
    baseUrl: transcriptUrl,
    uploadUrl: "https://api.assemblyai.com/v2/upload",
    authType: "apikey",
    authHeader: "authorization",
    format: "assemblyai",
  },
};
