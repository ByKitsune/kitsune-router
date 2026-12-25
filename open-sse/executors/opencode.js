import { readNativeOpenCodeHeaders } from "../utils/opencodeClientHeaders.js";
import { isFreeOpenCodeModel, OPENCODE_FREE_PUBLISHED_CHAT_MODELS, openCodeTransports } from "../config/opencodeCatalog.js";
import { openCodeZenCatalog } from "../providers/metadata/opencodeCatalogData.js";
import { BaseExecutor } from "./base.js";
import { PROVIDERS } from "../config/providers.js";
import { getThinkingLevels } from "../providers/thinkingLevels.js";
import { injectReasoningContent } from "../utils/reasoningContentInjector.js";
import { retryVetoResponses } from "../config/accountTransport.js";

const publishedResponsesModels = new Set(openCodeZenCatalog.models
  .filter(model => model.targetFormat === "openai-responses" && isFreeOpenCodeModel(model))
  .map(model => model.id));
const publishedTransports = openCodeTransports("zen");
const publishedResponsesUrl = publishedTransports.find(transport => transport.format === "openai-responses").baseUrl;
const publishedChatUrl = publishedTransports.find(transport => transport.format === "openai").baseUrl;

// Strip the thinking suffix "model(level)" so registry lookups hit the base id.
function baseModelId(model) {
  return String(model || "").replace(/\([^()]+\)\s*$/, "").trim();
}

function isResponsesModel(model) {
  const base = baseModelId(model);
  return /muse/i.test(base) || publishedResponsesModels.has(base);
}

function normalizeOpencodeReasoning(model, body) {
  const current = body.reasoning;
  const currentReasoning = current && typeof current === "object" && !Array.isArray(current)
    ? current
    : null;
  const requestedEffort = typeof body.reasoning_effort === "string"
    ? body.reasoning_effort
    : currentReasoning?.effort;
  if (typeof requestedEffort !== "string") return;

  const cleanModel = baseModelId(model || body.model);
  const supportedLevels = getThinkingLevels("opencode", cleanModel);
  let effort = requestedEffort.toLowerCase().trim();
  if ((effort === "max" || effort === "ultra") && supportedLevels?.length && !supportedLevels.includes(effort)) {
    if (effort === "ultra" && supportedLevels.includes("max")) effort = "max";
    else if (supportedLevels.includes("xhigh")) effort = "xhigh";
  }

  // Muse Spark models on OpenCode free tier with external tools (e.g. Claude Code)
  // reject xhigh with HTTP 500 server_error (#4149). Clamp to high when custom tools present.
  if (cleanModel.includes("muse-spark")) {
    const hasExternalTools = Array.isArray(body.tools) && body.tools.some((t) => {
      const name = t.name || t.function?.name;
      return name && name !== "bash" && name !== "read";
    });
    if (hasExternalTools && (effort === "xhigh" || effort === "max" || effort === "ultra")) {
      effort = "high";
    }
  }

  body.reasoning = { ...currentReasoning, effort };
  if (!body.reasoning.summary) body.reasoning.summary = "auto";
  delete body.reasoning_effort;
}

export class OpenCodeExecutor extends BaseExecutor {
  constructor() {
    super("opencode", PROVIDERS.opencode);
  }

  async execute(options) {
    // The free service's refusal is not a prompt to try a different identity.
    // Preserve the original envelope for typed quota and access diagnostics.
    const result = await super.execute({ ...options, body: { ...options.body } });
    if ([400, 401, 403].includes(result.response.status)) {
      retryVetoResponses.add(result.response);
      result.skipAccountRetry = true;
    }
    return result;
  }

  transformRequest(model, body) {
    const responses = isResponsesModel(model);
    if (responses) {
      // Responses API names the output cap max_output_tokens and takes thinking
      // as reasoning:{effort,summary} — normalize the Chat fields at this boundary.
      if (body.max_output_tokens === undefined) {
        if (body.max_completion_tokens !== undefined) body.max_output_tokens = body.max_completion_tokens;
        else if (body.max_tokens !== undefined) body.max_output_tokens = body.max_tokens;
      }
      delete body.max_tokens;
      delete body.max_completion_tokens;
      normalizeOpencodeReasoning(model, body);
    }
    return injectReasoningContent({ provider: this.provider, model, body });
  }

  buildUrl(model) {
    const id = baseModelId(model);
    if (publishedResponsesModels.has(id)) return publishedResponsesUrl;
    if (OPENCODE_FREE_PUBLISHED_CHAT_MODELS.has(id)) return publishedChatUrl;
    const base = this.config.baseUrl;
    return isResponsesModel(model)
      ? `${base}/zen/v1/responses`
      : `${base}/zen/v1/chat/completions`;
  }

  buildHeaders(credentials, stream = true) {
    const native = readNativeOpenCodeHeaders(credentials?.rawHeaders);
    const headers = {
      "Content-Type": "application/json",
      ...this.config.headers,
      "Accept": stream ? "text/event-stream" : "*/*",
    };
    if (!native) return headers;
    const ua = native["user-agent"];
    delete native["user-agent"];
    const session = native["x-opencode-session-id"] || native["x-opencode-session"];
    const parent = native["x-opencode-parent-session-id"] || native["x-parent-session-id"];
    return {
      ...headers, "User-Agent": ua, ...native,
      ...(session && { "x-opencode-session-id": session, "x-opencode-session": session }),
      ...(parent && { "x-opencode-parent-session-id": parent, "x-parent-session-id": parent }),
    };
  }
}
