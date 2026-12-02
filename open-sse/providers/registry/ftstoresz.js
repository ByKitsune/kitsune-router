export default {
  id: "ftstoresz",
  alias: "ftstoresz",
  display: {
    name: "FTStoresz AI",
    icon: "cloud",
    color: "#2563EB",
    textIcon: "FT",
    website: "https://ai.ftstoresz.com",
  },
  category: "apikey",
  authType: "apikey",
  authModes: ["apikey"],
  transport: {
    baseUrl: "https://ai.ftstoresz.com/v1/chat/completions",
    validateUrl: "https://ai.ftstoresz.com/v1/models",
  },
  // The upstream currently exposes this model through Chat Completions.
  models: [
    { id: "ft-ai-unsensor", name: "FT AI Unsensor" },
  ],
};
