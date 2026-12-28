import { FORMATS } from "../translator/formats.js";
import { VERTEX_GEMINI_4 } from "./vertexGemini4.js";

// Exact public service endpoints; never construct a hostname from account data.
// https://docs.cloud.google.com/gemini/platform/reference/rest#service-endpoint
// https://docs.cloud.google.com/gemini/platform/resources/locations#specify_an_endpoint
const regions = [
  "africa-south1", "asia-east1", "asia-east2", "asia-northeast1", "asia-northeast2", "asia-northeast3",
  "asia-south1", "asia-south2", "asia-southeast1", "asia-southeast2", "australia-southeast1", "australia-southeast2",
  "europe-central2", "europe-north1", "europe-southwest1", "europe-west1", "europe-west2", "europe-west3",
  "europe-west4", "europe-west6", "europe-west8", "europe-west9", "europe-west12", "me-central1", "me-central2",
  "me-west1", "northamerica-northeast1", "northamerica-northeast2", "southamerica-east1", "southamerica-west1",
  "us-central1", "us-east1", "us-east4", "us-east5", "us-south1", "us-west1", "us-west2", "us-west3", "us-west4",
];
export const VERTEX_ORIGINS = Object.freeze({
  global: "https://aiplatform.googleapis.com",
  eu: "https://aiplatform.eu.rep.googleapis.com",
  us: "https://aiplatform.us.rep.googleapis.com",
  ...Object.fromEntries(regions.map(region => [region, `https://${region}-aiplatform.googleapis.com`])),
});

// These models list global (and in some cases multi-region) PayGo, not the
// historical us-central1 default. Never override an explicit account location.
// https://docs.cloud.google.com/gemini/platform/models/start/get-started-with-gemini-3
// https://docs.cloud.google.com/gemini/platform/models/migrate/openai#supported-models
const globalGemini = [
  ...Object.keys(VERTEX_GEMINI_4), "gemini-helium",
  "gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.6-flash", "gemini-3.5-flash", "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite", "gemini-3.1-pro-preview", "gemini-3-flash-preview",
];
const geminiChat = new Set([...globalGemini, "gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.5-flash-lite"]
  .map(model => `google/${model}`));
// https://docs.cloud.google.com/gemini/platform/models/tools/function-calling#mm-fr
const mediaTools = new Set([...globalGemini, "gemini-3.1-pro-preview-customtools"]);
export const vertexSupportsResultMedia = model => mediaTools.has(model);
const globalNative = new Set([...mediaTools, "gemini-3.1-flash-image", "gemini-3-pro-image"]);

// https://docs.cloud.google.com/gemini/platform/models/capabilities/content-generation-parameters
const noPenalties = new Set([...Object.keys(VERTEX_GEMINI_4), "gemini-helium", "gemini-3.8-flash", "gemini-3.7-flash", "gemini-3.6-flash"]);
export const vertexRejectsPenalties = model => noPenalties.has(model);

// A publisher selects a wire protocol, not a different authority. Only
// reviewed IDs can opt the native connection into another protocol. This is
// not a discovery catalog, a permission check or an enrollment operation.
// https://docs.cloud.google.com/gemini/platform/models/partner-models/claude/use-claude
const claudeModels = new Set([
  "claude-sonnet-5-6", "claude-sonnet-5-5", "claude-sonnet-5", "claude-sonnet-4-6",
  "claude-opus-5-6", "claude-opus-5-5", "claude-opus-5", "claude-opus-4-8", "claude-opus-4-7",
  "claude-opus-4-6", "claude-opus-4-5", "claude-haiku-5-5", "claude-haiku-4-5",
  "claude-fable-5-2", "claude-fable-5-1", "claude-fable-5",
]);
// https://docs.cloud.google.com/gemini/platform/models/maas/use-open-models
// https://docs.cloud.google.com/gemini/platform/models/partner-models/grok
const openModels = new Set([
  "deepseek-ai/deepseek-v4.1-flash-maas", "deepseek-ai/deepseek-v4.1-flash-1017-maas",
  "google/gemma-4-26b-a4b-it-maas", "openai/gpt-oss-120b-maas", "zai-org/glm-5.2-maas",
  "xai/grok-4.7", "xai/grok-4.6", "xai/grok-4.3", "xai/grok-4.20-reasoning", "xai/grok-4.20-non-reasoning",
]);
const claude = Object.freeze({ format: FORMATS.CLAUDE, publisherPath: "publishers/anthropic/models",
  generateAction: "rawPredict", streamAction: "streamRawPredict", anthropicVersion: "vertex-2023-10-16" });
const openapi = Object.freeze({ format: FORMATS.OPENAI });
const googleOpenapi = Object.freeze({ ...openapi, gemini: true });
// https://docs.cloud.google.com/gemini/platform/models/partner-models/llama/use-llama
const llama = Object.freeze({ ...openapi, defaultLocation: "us-east5", apiVersion: "v1beta1" });

export function vertexModelTransport(model) {
  if (typeof model !== "string") return null;
  if (claudeModels.has(model) || (model.startsWith("anthropic/") && claudeModels.has(model.slice("anthropic/".length)))) return claude;
  if (openModels.has(model)) return openapi;
  if (geminiChat.has(model)) return googleOpenapi;
  if (model === "meta/llama-4-maverick-17b-128e-instruct-maas" || model === "meta/llama-4-scout-17b-16e-instruct-maas") return llama;
  return null;
}

export function vertexDefaultLocation(model, apiKey, format) {
  return apiKey || format !== FORMATS.VERTEX || globalNative.has(model)
    ? VERTEX_CONFIG.defaultLocation : VERTEX_CONFIG.oauthDefaultLocation;
}

export const VERTEX_CONFIG = Object.freeze({
  origin: VERTEX_ORIGINS.global,
  apiVersion: "v1",
  publisherPath: "publishers/google/models",
  partnerPath: "endpoints/openapi/chat/completions",
  defaultLocation: "global",
  oauthDefaultLocation: "us-central1",
  generateAction: "generateContent",
  streamAction: "streamGenerateContent",
  projectProbeModel: "__probe__",
  metadataTimeoutMs: 10_000,
  metadataMaxBytes: 16 * 1024,
  projectCacheTtlMs: 5 * 60 * 1000,
  projectCacheMaxEntries: 256,
  credentialMaxBytes: 64 * 1024,
  headerMaxBytes: 8 * 1024,
  maxStopSequences: 5,
  // Cloud project IDs or numeric project numbers, never resource paths/URLs.
  projectPattern: /^(?:[a-z][a-z0-9-]{4,28}[a-z0-9]|[0-9]{1,20})$/,
  modelPattern: /^[a-zA-Z0-9][a-zA-Z0-9._@-]{0,255}$/,
});
