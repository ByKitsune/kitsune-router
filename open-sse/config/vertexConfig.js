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
  // Cloud project IDs or numeric project numbers, never resource paths/URLs.
  projectPattern: /^(?:[a-z][a-z0-9-]{4,28}[a-z0-9]|[0-9]{1,20})$/,
  modelPattern: /^[a-zA-Z0-9][a-zA-Z0-9._@-]{0,255}$/,
});
