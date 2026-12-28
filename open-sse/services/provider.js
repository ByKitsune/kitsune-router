import { PROVIDERS } from "../config/providers.js";
import { vertexModelTransport } from "../config/vertexConfig.js";
import { FORMATS } from "../translator/formats.js";
import { CLAUDE_BLOCK, OPENAI_BLOCK } from "../translator/schema/blocks.js";
import { stripThinkingSuffix } from "../translator/concerns/thinkingUnified.js";
import { OPENAI_COMPAT_BASE, ANTHROPIC_COMPAT_BASE } from "../providers/shared.js";

const OPENAI_COMPATIBLE_PREFIX = "openai-compatible-";
const OPENAI_COMPATIBLE_DEFAULTS = {
  baseUrl: OPENAI_COMPAT_BASE,
};

const ANTHROPIC_COMPATIBLE_PREFIX = "anthropic-compatible-";
const ANTHROPIC_COMPATIBLE_DEFAULTS = {
  baseUrl: ANTHROPIC_COMPAT_BASE,
};

export function isOpenAICompatible(provider) {
  return typeof provider === "string" && provider.startsWith(OPENAI_COMPATIBLE_PREFIX);
}

export function isAnthropicCompatible(provider) {
  return typeof provider === "string" && provider.startsWith(ANTHROPIC_COMPATIBLE_PREFIX);
}

// Resolve the API type (chat vs responses) for an openai-compatible node.
// The stored apiType on the connection's providerSpecificData (kept in sync with
// the node on create/update) is authoritative. Falls back to the node ID
// substring for legacy nodes created before apiType was persisted — their IDs
// embed the type: openai-compatible-<chat|responses>-<uuid>.
export function resolveOpenAICompatibleApiType(provider, credentials = null) {
  const stored = credentials?.providerSpecificData?.apiType;
  if (stored === "chat" || stored === "responses") return stored;
  return typeof provider === "string" && provider.includes("responses") ? "responses" : "chat";
}

// A saved LLM declaration may choose a dialect, never a destination. Match
// only the two OpenAI client formats; other clients keep the node default.
export function compatibleModelApi(mode, sourceFormat) {
  if (mode === "chat" || mode === "responses") return mode;
  if (mode === "match") {
    if (sourceFormat === FORMATS.OPENAI_RESPONSES) return "responses";
    if (sourceFormat === FORMATS.OPENAI) return "chat";
  }
  return null;
}

// Detect request format from body structure
export function detectFormat(body) {
  // OpenAI Responses API: has input (array or string) instead of messages[]
  // The Responses API accepts both input as array and input as a plain string
  if (body.messages == null && (Array.isArray(body.input) || typeof body.input === "string")) {
    return "openai-responses";
  }

  // Antigravity format: Gemini wrapped in body.request
  if (body.request?.contents && body.userAgent === "antigravity") {
    return "antigravity";
  }

  // Gemini format: has contents array
  if (body.contents && Array.isArray(body.contents)) {
    return "gemini";
  }

  // OpenAI-specific indicators (check BEFORE Claude)
  // These fields are OpenAI-specific and never appear in Claude format
  if (
    body.stream_options ||           // OpenAI streaming options
    body.response_format ||           // JSON mode, etc.
    body.logprobs !== undefined ||    // Log probabilities
    body.top_logprobs !== undefined ||
    body.n !== undefined ||           // Number of completions
    body.presence_penalty !== undefined ||  // Penalties
    body.frequency_penalty !== undefined ||
    body.logit_bias ||                // Token biasing
    body.user                         // User identifier
  ) {
    return "openai";
  }

  // This heuristic runs only when the endpoint has not fixed the dialect.
  // Claude tools and thinking do not require a leading text block or system.
  if (Array.isArray(body.messages)) {
    if (body.system != null || body.anthropic_version) return FORMATS.CLAUDE;
    if (typeof body.model !== "string" || !body.model.includes("/")) {
      for (const message of body.messages) {
        if (!Array.isArray(message?.content)) continue;
        for (const block of message.content) {
          switch (block?.type) {
            case CLAUDE_BLOCK.IMAGE:
              if (block.source?.type) return FORMATS.CLAUDE;
              break;
            case CLAUDE_BLOCK.TOOL_USE:
            case CLAUDE_BLOCK.TOOL_RESULT:
            case CLAUDE_BLOCK.THINKING:
            case CLAUDE_BLOCK.REDACTED_THINKING:
              return FORMATS.CLAUDE;
            case OPENAI_BLOCK.IMAGE_URL:
              return FORMATS.OPENAI;
          }
        }
      }
    }
  }
  return FORMATS.OPENAI;
}

// Get provider config (internal — no external runtime consumer)
function getProviderConfig(provider, credentials = null) {
  if (isOpenAICompatible(provider)) {
    const apiType = resolveOpenAICompatibleApiType(provider, credentials);
    return {
      ...PROVIDERS.openai,
      format: apiType === "responses" ? "openai-responses" : "openai",
      baseUrl: OPENAI_COMPATIBLE_DEFAULTS.baseUrl,
    };
  }
  if (isAnthropicCompatible(provider)) {
    return {
      ...PROVIDERS.anthropic, // Use Anthropic defaults (header: x-api-key)
      format: "claude",
      baseUrl: ANTHROPIC_COMPATIBLE_DEFAULTS.baseUrl,
    };
  }
  return PROVIDERS[provider] || PROVIDERS.openai;
}

// Get target format for provider
export function getTargetFormat(provider, credentials = null) {
  if (isOpenAICompatible(provider)) {
    return resolveOpenAICompatibleApiType(provider, credentials) === "responses" ? "openai-responses" : "openai";
  }
  if (isAnthropicCompatible(provider)) {
    return "claude";
  }
  const config = getProviderConfig(provider, credentials);
  return config.format || "openai";
}

// Resolve which transport to use for a provider given the client sourceFormat.
// Multi-endpoint providers (transport.transports[]) pick the entry matching sourceFormat
// to avoid lossy translation; falls back to the default transport when no match.
export function resolveTransport(provider, sourceFormat, model) {
  // Unlike a dual-surface model, each reviewed Vertex publisher has one
  // destination protocol regardless of the client's input format.
  if (provider === "vertex" || provider === "vertex-partner") return vertexModelTransport(stripThinkingSuffix(model));
  const config = PROVIDERS[provider];
  const transports = config?.transports;
  if (!Array.isArray(transports) || !transports.length) return null;
  const id = stripThinkingSuffix(model);
  return (id && transports.find(t => t.format === sourceFormat && t.modelIds?.includes(id)))
    || transports.find(t => t.format === sourceFormat && !t.modelIds) || null;
}

// Check if request has thinking config
export function hasThinkingConfig(body) {
  return !!(body.reasoning_effort || body.thinking?.type === "enabled");
}

