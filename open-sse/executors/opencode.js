import { readNativeOpenCodeHeaders } from "../utils/opencodeClientHeaders.js";
import { OPENCODE_FREE_COMPAT_PATHS, openCodeTransports, usesPublishedOpenCodeFreeRoute } from "../config/opencodeCatalog.js";
import { getModelTargetFormat, getModelUpstreamId } from "../config/providerModels.js";
import { openCodeZenCatalog } from "../providers/metadata/opencodeCatalogData.js";
import { ANTHROPIC_API_VERSION } from "../providers/shared.js";
import { FORMATS } from "../translator/formats.js";
import { prepareOpenCodeResponses } from "../translator/concerns/opencodeResponses.js";
import { BaseExecutor, DEFER_RETRY_TO_ROUTER } from "./base.js";
import { PROVIDERS } from "../config/providers.js";
import { OPENCODE_FREE_OVERLOAD } from "../config/errorConfig.js";
import { getThinkingLevels } from "../providers/thinkingLevels.js";
import { injectReasoningContent } from "../utils/reasoningContentInjector.js";
import { isOpenCodeOverload } from "../utils/opencodeQuota.js";
import { retryVetoResponses } from "../config/accountTransport.js";

const transports = new Map(openCodeTransports("zen").map(transport => [transport.format, transport]));
const freeRoutes = new Map(openCodeZenCatalog.models.filter(usesPublishedOpenCodeFreeRoute)
  .map(model => [model.id, model]));
const clientHeaders = Symbol("OpenCode client headers");

// Strip the thinking suffix "model(level)" so registry lookups hit the base id.
function baseModelId(model) {
  return String(model || "").replace(/\([^()]+\)\s*$/, "").trim();
}

function wireModel(model) {
  return getModelUpstreamId("oc", baseModelId(model));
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
  if (effort === "auto") {
    // Adaptive means use the model default. "auto" is a summary value, not
    // an effort level. Keep any separately requested display controls.
    const { effort: _effort, ...other } = currentReasoning || {};
    if (Object.keys(other).length) body.reasoning = other;
    else delete body.reasoning;
    delete body.reasoning_effort;
    return;
  }
  if ((effort === "max" || effort === "ultra") && supportedLevels?.length && !supportedLevels.includes(effort)) {
    if (effort === "ultra" && supportedLevels.includes("max")) effort = "max";
    else if (supportedLevels.includes("xhigh")) effort = "xhigh";
  }

  // Muse Spark models on OpenCode free tier with external tools (e.g. Claude Code)
  // reject xhigh with HTTP 500 server_error (#4149). Clamp to high when custom tools present.
  if (cleanModel.includes("muse-spark")) {
    const hasExternalTools = Array.isArray(body.tools) && body.tools.some((t) => {
      const name = t?.name || t?.function?.name;
      return name && name !== "bash" && name !== "read";
    });
    if (hasExternalTools && (effort === "xhigh" || effort === "max" || effort === "ultra")) {
      effort = "high";
    }
  }

  body.reasoning = { ...currentReasoning, effort };
  if (body.reasoning.summary === undefined && body.reasoning.generate_summary === undefined) body.reasoning.summary = "auto";
  delete body.reasoning_effort;
}

export class OpenCodeExecutor extends BaseExecutor {
  constructor() {
    super("opencode", PROVIDERS.opencode);
  }

  async execute(options) {
    // Snapshot the caller once, including across a transient overload. Never
    // replace the supplied session or try another identity on a refusal.
    const credentials = { ...options.credentials, [clientHeaders]: readNativeOpenCodeHeaders(options.credentials?.rawHeaders) };
    const result = await super.execute({ ...options, credentials, stream: true, body: { ...options.body } });
    if ([400, 401, 403].includes(result.response.status)) {
      retryVetoResponses.add(result.response);
      result.skipAccountRetry = true;
    }
    return result;
  }

  computeRetryDelay(response, attempt, delayMs, { inspectedText }) {
    if (response.status !== 429) return delayMs;
    if (!isOpenCodeOverload(inspectedText)) return DEFER_RETRY_TO_ROUTER;
    const { maxDelayMs, jitterMs } = OPENCODE_FREE_OVERLOAD;
    return Math.min(delayMs * attempt, maxDelayMs) + Math.floor(Math.random() * jitterMs);
  }

  transformRequest(model, body) {
    const id = wireModel(model || body.model);
    const format = getModelTargetFormat("oc", id) || FORMATS.OPENAI;
    body.model = id;
    body.stream = true;
    if (format === FORMATS.OPENAI_RESPONSES) {
      prepareOpenCodeResponses(body);
      body.store = false;
      normalizeOpencodeReasoning(id, body);
      return body;
    }
    if (format !== FORMATS.OPENAI) return body;
    if (body.reasoning_effort === "auto") delete body.reasoning_effort;
    if (freeRoutes.get(id)?.capabilities.toolChoiceAutoOnly && body.tool_choice != null && body.tool_choice !== "auto") {
      throw Object.assign(new Error("This model supports only automatic tool choice. Omit tool_choice or choose another model."), {
        code: "unsupported_parameter", param: "tool_choice",
      });
    }
    return injectReasoningContent({ provider: this.provider, model: id, body });
  }

  buildUrl(model) {
    const id = wireModel(model);
    const published = freeRoutes.get(id);
    if (published) return transports.get(published.targetFormat).baseUrl;
    const format = getModelTargetFormat("oc", id) || FORMATS.OPENAI;
    return this.config.baseUrl + OPENCODE_FREE_COMPAT_PATHS[format];
  }

  buildHeaders(credentials, stream = true, url = "") {
    const native = credentials && Object.hasOwn(credentials, clientHeaders)
      ? credentials[clientHeaders] : readNativeOpenCodeHeaders(credentials?.rawHeaders);
    const headers = {
      "Content-Type": "application/json",
      ...this.config.headers,
      "Accept": stream ? "text/event-stream" : "*/*",
    };
    if (url.endsWith("/messages")) headers["anthropic-version"] = ANTHROPIC_API_VERSION;
    if (!native) return headers;
    const { "user-agent": ua, ...metadata } = native;
    return { ...headers, "User-Agent": ua, ...metadata };
  }
}
