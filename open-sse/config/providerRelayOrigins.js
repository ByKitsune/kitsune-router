import { hasPublicHttpsHost } from "./relayOrigin.js";
export { isRelayOrigin } from "./relayOrigin.js";
import REGISTRY from "../providers/registry/index.js";
import { FAL_MODEL_CATALOG } from "./fal.js";
import { IMAGE_POLLING_ORIGINS } from "./imagePolling.js";
import { VERTEX_ORIGINS } from "./vertexConfig.js";

// These are server request destinations. Display/registration links, redirect
// URIs, OAuth scopes, Referer/Origin headers and pricing docs are descriptive.
const transportKeys = ["baseUrl", "baseUrls", "billingUrl", "messagesUrl", "modelsUrl", "refreshUrl",
  "responsesUrl", "tokenUrl", "userUrl", "validateUrl"];
const usageKeys = ["url", "urls", "cwHost", "qHost", "loadCodeAssistUrl", "loadProjectApiUrl",
  "oauthUrl", "orgUrl", "quotaApiUrl", "quotaSummaryApiUrl", "quotaUrl", "resetCreditsConsumeUrl",
  "resetCreditsUrl", "settingsUrl", "tokenUrl", "userUrl"];
const oauthKeys = ["apiBaseUrl", "apiEndpoint", "api3Endpoint", "agentEndpoint", "agentNonPrivacyEndpoint",
  "baseUrl", "centerBaseUrl", "chatBaseUrl", "openApiBaseUrl", "copilotTokenUrl", "defaultBaseUrl",
  "deviceAuthUrl", "deviceCodeUrl", "deviceTokenUrl", "exchangeTokenUrl", "initiateUrl",
  "loadCodeAssistEndpoint", "modelsUrl", "onboardUserEndpoint", "pollUrlBase", "quotaUsageUrl",
  "refreshUrl", "registerClientUrl", "socialRefreshUrl", "socialTokenUrl", "ssoOidcEndpoint",
  "stateUrl", "tokenExchangeUrl", "tokenUrl", "userInfoUrl", "validationUrl"];
const mediaConfigs = ["embeddingConfig", "fetchConfig", "imageConfig", "imageToTextConfig", "musicConfig",
  "searchConfig", "sttConfig", "ttsConfig", "videoConfig"];

// Some provider adapters resolve service names instead of storing their URLs
// in a baseUrl field. Keep exact host companions beside the registry extraction.
const additionalEndpoints = {
  "black-forest-labs": IMAGE_POLLING_ORIGINS["black-forest-labs"],
  "fal-ai": [FAL_MODEL_CATALOG, ...IMAGE_POLLING_ORIGINS["fal-ai"]],
  "edge-tts": ["https://www.bing.com", "https://speech.platform.bing.com"],
  "google-tts": ["https://translate.google.com"],
  vertex: Object.values(VERTEX_ORIGINS),
};

function endpoints(object, fields) {
  return fields.flatMap(key => object?.[key] ?? []);
}

function bundledOrigins() {
  const origins = new Set();
  for (const entry of REGISTRY) {
    // This registry adapter imports its endpoint from the deployment environment.
    // Operator-managed services belong in the explicit origin list.
    if (entry.id === "searxng") continue;
    const targets = [...endpoints(entry.oauth, oauthKeys), entry.modelsFetcher?.url,
      entry.searchViaChat?.endpoint, ...(additionalEndpoints[entry.id] ?? [])];
    for (const transport of [entry.transport, ...(entry.transports ?? [])]) {
      if (!transport) continue;
      targets.push(...endpoints(transport, transportKeys), ...endpoints(transport.usage, usageKeys),
        ...Object.values(transport.regions ?? {}), ...Object.values(transport.modelUrls ?? {}), transport.modelsFetcher?.url);
    }
    for (const key of mediaConfigs) {
      targets.push(...endpoints(entry[key], ["baseUrl", "pollUrl", "validateUrl"]));
    }
    for (const target of targets) {
      if (typeof target !== "string" || !target.startsWith("https://") || !URL.canParse(target)) continue;
      const url = new URL(target);
      if (hasPublicHttpsHost(url)) origins.add(url.origin);
    }
  }
  return Object.freeze([...origins].sort());
}

const builtInOrigins = bundledOrigins();

export function getProviderRelayOrigins() {
  return builtInOrigins;
}
