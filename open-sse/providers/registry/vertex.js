import { VERTEX_GEMINI_4 } from "../../config/vertexGemini4.js";

const scheduledFlashRetirement = { deprecationDate: "2027-01-28", deprecationNotice: "Google Cloud lists January 28, 2027 as the Vertex retirement date. Migrate to Gemini 4 Hydrogen." };
const retired25 = { deprecated: true, deprecationDate: "2026-10-20", deprecationNotice: "Google Cloud lists October 20, 2026 as the Vertex retirement date. Migrate to Gemini 3.8 Flash." };

export default {
  id: "vertex",
  priority: 40,
  alias: "vertex",
  aliases: [
    "vx",
  ],
  uiAlias: "vx",
  display: {
    name: "Vertex AI",
    icon: "cloud",
    color: "#4285F4",
    textIcon: "VX",
    website: "https://cloud.google.com/vertex-ai",
    notice: {
      text: "New Google Cloud accounts get $300 free credits. Requires GCP project + Service Account with Vertex AI API enabled.",
      apiKeyUrl: "https://console.cloud.google.com/iam-admin/serviceaccounts",
    },
  },
  category: "freeTier",
  transport: {
    baseUrl: "https://aiplatform.googleapis.com",
    format: "vertex",
  },
  models: [
    { id: "gemini-3.8-flash", name: "Gemini 3.8 Flash" },
    ...Object.entries(VERTEX_GEMINI_4).map(([id, { name }]) => ({ id, name })),
    { id: "gemini-3.7-flash", name: "Gemini 3.7 Flash", ...scheduledFlashRetirement },
    { id: "gemini-3.6-flash", name: "Gemini 3.6 Flash", ...scheduledFlashRetirement },
    { id: "gemini-3.5-flash", name: "Gemini 3.5 Flash" },
    { id: "gemini-3.5-flash-lite", name: "Gemini 3.5 Flash Lite" },
    { id: "gemini-3.1-pro-preview", name: "Gemini 3.1 Pro Preview" },
    { id: "gemini-3.1-pro-preview-customtools", name: "Gemini 3.1 Pro Preview Custom Tools" },
    { id: "gemini-3.1-flash-lite", name: "Gemini 3.1 Flash Lite" },
    { id: "gemini-3-flash-preview", name: "Gemini 3 Flash Preview" },
    { id: "gemini-2.5-pro", name: "Gemini 2.5 Pro", ...retired25 },
    { id: "gemini-2.5-flash", name: "Gemini 2.5 Flash", ...retired25 },
    { id: "gemini-2.5-flash-lite", name: "Gemini 2.5 Flash Lite", ...retired25 },
  ],
  serviceKinds: ["llm","imageToText"],
};
