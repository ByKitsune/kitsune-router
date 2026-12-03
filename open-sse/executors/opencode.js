import { BaseExecutor } from "./base.js";
import { PROVIDERS } from "../config/providers.js";
import { getThinkingLevels } from "../providers/thinkingLevels.js";
import { injectReasoningContent } from "../utils/reasoningContentInjector.js";

// Models served by /zen/v1/responses; every other model stays on /chat/completions.
const RESPONSES_MODELS = new Set([
  "muse-spark-1.2-contributor-free",
  "muse-spark-1.3-contributor-free",
]);

// Strip the thinking suffix "model(level)" so registry lookups hit the base id.
function baseModelId(model) {
  return String(model || "").replace(/\([^()]+\)\s*$/, "").trim();
}

function isResponsesModel(model) {
  const base = baseModelId(model);
  return /muse/i.test(base) || RESPONSES_MODELS.has(base);
}

// Read identity from each request so concurrent sessions stay independent.
function nativeRequestHeaders(rawHeaders) {
  const native = {};
  const entries = typeof rawHeaders?.entries === "function" ? rawHeaders.entries() : Object.entries(rawHeaders || {});
  for (const [key, value] of entries) {
    if (typeof value !== "string" || value.length > 512 || /[^\x20-\x7e]/.test(value) || !value.trim()) continue;
    const name = key.toLowerCase();
    if (NATIVE_HEADERS.has(name)) native[name] = value.trim();
  }
  return native;
}

const NATIVE_HEADERS = new Set([
  "user-agent", "x-opencode-client", "x-opencode-request", "x-opencode-project", "x-opencode-session",
  "x-opencode-session-id", "x-opencode-parent-session-id", "x-parent-session-id",
]);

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
    const base = this.config.baseUrl;
    return isResponsesModel(model)
      ? `${base}/zen/v1/responses`
      : `${base}/zen/v1/chat/completions`;
  }

  buildHeaders(credentials, stream = true) {
    const native = nativeRequestHeaders(credentials?.rawHeaders);
    const ua = native["user-agent"];
    const headers = {
      "Content-Type": "application/json",
      ...this.config.headers,
      "Accept": stream ? "text/event-stream" : "*/*",
    };
    if (!/^opencode\/[^\s]+(?:\s|$)/i.test(ua || "")) return headers;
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
