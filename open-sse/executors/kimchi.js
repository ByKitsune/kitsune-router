import { DefaultExecutor } from "./default.js";
import { getCachedKimchiModelMetadata } from "../services/kimchiModels.js";
import { KIMCHI_ORGANIZATION_HEADER, normalizeKimchiEndpoint, readKimchiOrganizationId,
  readKimchiToken } from "../config/kimchiConfig.js";

const TOP_LEVEL_OPENAI_GATEWAY_DROPS = [
  "anthropic_version",
  "anthropic_beta",
  "client_metadata",
  "mcp_servers",
  "stop_sequences",
  "thinking",
  "top_k",
];

function systemToText(system) {
  if (typeof system === "string") return system;
  if (Array.isArray(system)) {
    return system
      .map((part) => {
        if (typeof part === "string") return part;
        if (typeof part?.text === "string") return part.text;
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function mergeTopLevelSystem(body) {
  if (!body?.system || !Array.isArray(body.messages)) return;
  const text = systemToText(body.system).trim();
  if (!text) return;

  const existing = body.messages.find((msg) => msg?.role === "system");
  if (!existing) {
    body.messages.unshift({ role: "system", content: text });
    return;
  }

  if (typeof existing.content === "string") {
    existing.content = `${text}\n\n${existing.content}`;
  } else if (Array.isArray(existing.content)) {
    existing.content.unshift({ type: "text", text });
  }
}

function stripMessageArtifacts(body) {
  if (!Array.isArray(body?.messages)) return;
  // System merging and reasoning cleanup below must never edit caller history
  // (or the history used by a retry). Detach only the affected containers.
  body.messages = body.messages.map(msg => {
    if (!msg || typeof msg !== "object") return msg;
    const parts = Array.isArray(msg.content);
    const mergeSystem = body.system && msg.role === "system";
    if (!parts && !mergeSystem && msg.cache_control === undefined && !hasEchoedReasoning(msg)) return msg;
    const { cache_control, ...clean } = msg;
    if (parts) clean.content = msg.content.map(part => {
      if (!part || typeof part !== "object" || (part.cache_control === undefined && part.signature === undefined)) return part;
      const { cache_control, signature, ...value } = part;
      return value;
    });
    return clean;
  });
}

function stripToolArtifacts(body) {
  if (!Array.isArray(body?.tools) || !body.tools.some(tool => tool?.cache_control !== undefined)) return;
  body.tools = body.tools.map((tool) => {
    if (tool?.cache_control === undefined) return tool;
    const { cache_control, ...clean } = tool;
    return clean;
  });
}

// Strip `reasoning_content` echoed by clients on assistant messages — but
// only when it's a real thinking block. `DefaultExecutor.transformRequest`
// runs `injectReasoningContent` first and may inject a 1-char placeholder
// (" ") for upstream validation; the placeholder is small (no token cost
// worth stripping) and stripping it would re-trigger upstream to complain
// about missing reasoning on the next turn. Threshold matches the
// placeholder length with a safety margin.
const REASONING_PLACEHOLDER_MAX_LEN = 8;
const hasEchoedReasoning = msg => msg?.role === "assistant" && typeof msg.reasoning_content === "string"
  && msg.reasoning_content.length > REASONING_PLACEHOLDER_MAX_LEN;

export function stripReasoningContent(body) {
  if (!Array.isArray(body?.messages)) return;
  for (const msg of body.messages) {
    if (hasEchoedReasoning(msg)) {
      delete msg.reasoning_content;
    }
  }
}

function isAnthropicBackedKimchiModel(model, credentials) {
  const meta = getCachedKimchiModelMetadata(model, credentials);
  const provider = meta?.upstreamProvider || meta?.provider;
  if (provider) return provider === "anthropic";
  return /(^|[-_/])(?:claude|anthropic)(?:[-_/]|$)/i.test(String(model || ""));
}

export class KimchiExecutor extends DefaultExecutor {
  constructor() {
    super("kimchi");
  }

  buildUrl(model, stream, urlIndex = 0, credentials = null) {
    const endpoint = credentials?.providerSpecificData?.kimchiEndpoint;
    if (!endpoint || credentials?.runtimeTransport?.baseUrl) return super.buildUrl(model, stream, urlIndex, credentials);
    return `${normalizeKimchiEndpoint(endpoint)}/openai/v1/chat/completions`;
  }

  buildHeaders(credentials, stream = true, url, model, body = null) {
    const token = readKimchiToken(credentials);
    const resolved = !credentials?.apiKey && !credentials?.accessToken && token
      ? { ...credentials, apiKey: token } : credentials;
    const headers = super.buildHeaders(resolved, stream, url, model, body);
    const organizationId = readKimchiOrganizationId(credentials);
    if (organizationId) headers[KIMCHI_ORGANIZATION_HEADER] = organizationId;
    return headers;
  }

  transformRequest(model, body, stream, credentials) {
    const prepared = super.transformRequest(model, body, stream, credentials);
    if (!prepared || typeof prepared !== "object") return prepared;
    const transformed = prepared === body ? { ...prepared } : prepared;

    stripMessageArtifacts(transformed);
    mergeTopLevelSystem(transformed);
    for (const key of TOP_LEVEL_OPENAI_GATEWAY_DROPS) {
      if (transformed[key] !== undefined) delete transformed[key];
    }
    delete transformed.system;

    if (isAnthropicBackedKimchiModel(model, credentials)) {
      delete transformed.reasoning_effort;
      delete transformed.reasoning;
      delete transformed.thinking;
    }

    stripToolArtifacts(transformed);
    stripReasoningContent(transformed);
    return transformed;
  }
}

export default KimchiExecutor;
