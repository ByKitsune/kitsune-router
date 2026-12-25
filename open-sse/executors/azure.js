import { DefaultExecutor } from "./default.js";
import { readOutputTokenCap, requiresMaxCompletionTokens } from "../translator/formats/maxTokens.js";
import { getAccountRoutingPolicy } from "../utils/accountTransport.js";
import { normalizeProviderNodeBaseUrl } from "../utils/providerNodeUrl.js";

function azureEndpoint(credentials) {
  const configured = credentials?.providerSpecificData?.azureEndpoint;
  const endpoint = normalizeProviderNodeBaseUrl(configured === undefined ? process.env.AZURE_ENDPOINT : configured);
  if (!endpoint) throw new Error("[ProxyFetch] A valid Azure endpoint is required");
  return endpoint;
}

export class AzureExecutor extends DefaultExecutor {
  constructor() {
    super("azure");
  }

  async execute(options) {
    options.signal?.throwIfAborted();
    const { credentials } = options;
    if (credentials?.apiKey || credentials?.accessToken) return super.execute(options);

    // The process-wide fallback belongs to the operator's exact resource,
    // never to another connection's host/path or a URL-rewriting relay.
    const endpoint = azureEndpoint(credentials);
    const apiKey = process.env.OPENAI_API_KEY;
    const policy = getAccountRoutingPolicy(credentials, options.proxyOptions);
    if (!apiKey || !endpoint.startsWith("https://") || endpoint !== normalizeProviderNodeBaseUrl(process.env.AZURE_ENDPOINT)
        || policy.vercelRelayUrl || options.transport) {
      throw new Error("[ProxyFetch] A connection-specific Azure credential is required");
    }
    return super.execute({ ...options, proxyOptions: policy, credentials: {
      ...credentials, apiKey, providerSpecificData: { ...credentials?.providerSpecificData, azureEndpoint: endpoint },
    } });
  }

  buildUrl(model, stream, urlIndex = 0, credentials = null) {
    const endpoint = azureEndpoint(credentials);

    const apiVersion = credentials?.providerSpecificData?.apiVersion
      || process.env.AZURE_API_VERSION
      || "2024-10-01-preview";

    const deployment = credentials?.providerSpecificData?.deployment
      || model
      || process.env.AZURE_DEPLOYMENT
      || "gpt-4";
    // URL parsers normalize both literal and percent-encoded dot segments.
    // Such values cannot identify a deployment and must not change the route.
    if (deployment === "." || deployment === "..") {
      throw Object.assign(new Error("Deployment must not be a dot path segment."), { code: "unsupported_parameter", param: "deployment" });
    }

    return `${endpoint}/openai/deployments/${encodeURIComponent(deployment)}/chat/completions?api-version=${encodeURIComponent(apiVersion)}`;
  }

  buildHeaders(credentials, stream = true) {
    const headers = {
      "Content-Type": "application/json",
      ...this.config.headers
    };

    const apiKey = credentials?.apiKey || credentials?.accessToken;

    if (apiKey) {
      headers["api-key"] = apiKey;
    }

    const organization = credentials?.providerSpecificData?.organization
      || process.env.AZURE_ORGANIZATION;

    if (organization) {
      headers["OpenAI-Organization"] = organization;
    }

    if (stream) {
      headers["Accept"] = "text/event-stream";
    }

    return headers;
  }

  transformRequest(model, body, stream, credentials) {
    const outputCap = readOutputTokenCap(body);
    if (outputCap !== undefined && (requiresMaxCompletionTokens(model) || body.max_completion_tokens !== undefined)) {
      const transformed = { ...body, max_completion_tokens: outputCap };
      delete transformed.max_tokens;
      return transformed;
    }
    return body;
  }
}
