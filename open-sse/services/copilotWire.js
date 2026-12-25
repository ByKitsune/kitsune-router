import { createHash } from "node:crypto";
import { getDbImportGeneration } from "../../src/lib/db/helpers/importGeneration.js";
import { MODEL_CATALOG_CACHE_TTL_MS, MODEL_CATALOG_MAX_CACHE_ENTRIES } from "../config/modelCatalog.js";
import { FORMATS } from "../translator/formats.js";
import { parseSuffix } from "../translator/concerns/thinkingUnified.js";
import { visitRequestMedia } from "../translator/concerns/requestMedia.js";
import { normalizeMediaPart } from "../translator/concerns/multimodal.js";
import { OPENAI_BLOCK, RESPONSES_ITEM, RESPONSES_TOOL } from "../translator/schema/index.js";
import { setBounded } from "../utils/boundedCache.js";
import { getRefreshProxyKey } from "./tokenRefresh/dedup.js";
import { validToken } from "./tokenRefresh/grant.js";

// Discovery and inference can be served by separate Next route bundles.
// Share only the bounded, short-lived catalog and confirmed endpoint hints;
// never consult another credential's catalog or resolve a URL from its data.
export const copilotCatalog = globalThis[Symbol.for("kitsunerouter.copilot.catalog")] ||= {
  entries: new Map(), confirmed: new Map(), bytes: 0, generation: 0, imported: getDbImportGeneration(),
};

export function copilotToken(credentials) {
  const value = credentials?.copilotToken || credentials?.providerSpecificData?.copilotToken;
  return validToken(value) ? value : null;
}

export function copilotScope(credentials, proxyOptions) {
  return createHash("sha256").update(JSON.stringify([
    credentials?.id || credentials?.connectionId || null,
    copilotToken(credentials) || null,
    credentials?.accessToken || null,
    getRefreshProxyKey(proxyOptions ?? credentials?.providerSpecificData),
  ])).digest("hex");
}

export function supportsCopilotResponses(model) {
  return !/gemini|claude/i.test(model);
}

// ModelSupportedEndpoint, not a URL supplied by an upstream catalog:
// https://github.com/microsoft/vscode/blob/main/extensions/copilot/src/platform/endpoint/common/endpointProvider.ts
export function copilotFormats(model, endpoints) {
  const formats = [];
  if (endpoints.includes("/chat/completions")) formats.push(FORMATS.OPENAI);
  if (endpoints.includes("/responses") && supportsCopilotResponses(model)) formats.push(FORMATS.OPENAI_RESPONSES);
  if (endpoints.includes("/v1/messages") && /claude/i.test(model)) formats.push(FORMATS.CLAUDE);
  return Object.freeze(formats);
}

// Without catalog evidence, strip only recognized thinking annotations.
export function copilotWireModel(model) {
  const { cleanModel, override } = parseSuffix(model);
  return override ? cleanModel : model;
}

function confirmedRouteKey(scope, model) {
  return createHash("sha256").update(JSON.stringify([
    copilotCatalog.generation, getDbImportGeneration(), scope, model,
  ])).digest("hex");
}

export function confirmCopilotResponses(key) {
  setBounded(copilotCatalog.confirmed, key, Date.now() + MODEL_CATALOG_CACHE_TTL_MS, MODEL_CATALOG_MAX_CACHE_ENTRIES);
}

function currentRoutes(scope) {
  if (!copilotCatalog.entries.size || copilotCatalog.imported !== getDbImportGeneration()) return null;
  const passive = copilotCatalog.entries.get(`${scope}:false`);
  const active = copilotCatalog.entries.get(`${scope}:true`);
  const current = active && (!passive || active.expiresAt > passive.expiresAt) ? active : passive;
  return current?.expiresAt > Date.now() ? current.routes : null;
}

// Select the wire before Core translates a request. A native Responses input
// can carry scoped tools, continuations and typed items with no Chat equivalent.
export function resolveCopilotWire(model, sourceFormat, credentials, proxyOptions) {
  const scope = copilotScope(credentials, proxyOptions);
  const routes = currentRoutes(scope);
  const literal = routes?.get(model);
  const { cleanModel, override } = parseSuffix(model);
  const id = !literal && override ? cleanModel : model;
  const evidence = literal ?? routes?.get(id);
  const formats = evidence?.formats;
  let format, confirmationKey;
  if (formats?.length) {
    format = formats.includes(FORMATS.CLAUDE) ? FORMATS.CLAUDE : formats.includes(sourceFormat) ? sourceFormat : formats[0];
  } else if (/claude/i.test(id)) {
    format = FORMATS.CLAUDE;
  } else if (supportsCopilotResponses(id)) {
    if (sourceFormat === FORMATS.OPENAI_RESPONSES && /^(?:gpt-|o[134](?:-|$))/i.test(id)) {
      format = FORMATS.OPENAI_RESPONSES;
    } else {
      // Freeze the identity before dispatch. An import or credential change
      // during the POST must not grant the replacement account a route hint.
      confirmationKey = confirmedRouteKey(scope, id);
      if (copilotCatalog.confirmed.get(confirmationKey) > Date.now()) format = FORMATS.OPENAI_RESPONSES;
    }
  }
  const effort = !literal && override?.mode === "level" ? override.level
    : !literal && override?.mode === "none" ? "none" : undefined;
  return { ...evidence, format, id, effort, confirmationKey };
}

function unsupported(param, message) {
  throw Object.assign(new Error(message), { code: "unsupported_parameter", param });
}

function callable(tool) {
  return tool?.type === RESPONSES_TOOL.FUNCTION || tool?.type === RESPONSES_TOOL.CUSTOM ||
    tool?.type === RESPONSES_TOOL.NAMESPACE || tool?.input_schema != null || tool?.functionDeclarations?.length;
}

// Validate only explicit account facts and protocol fields. In particular,
// don't walk example schemas, JSON arguments, or stringified tool results.
export function validateCopilotRequest(wire, body, stream) {
  if (stream && wire?.streaming === false) unsupported("stream", "This model does not support streaming. Send stream: false.");
  const caps = wire?.capabilities;
  if (!caps) return;
  if (caps.tools === false && body.tool_choice !== "none") {
    if (Array.isArray(body.tools) && body.tools.some(callable)) unsupported("tools", "This model does not support tool calls.");
    if (Array.isArray(body.input)) {
      const index = body.input.findIndex(item => item?.type === RESPONSES_ITEM.ADDITIONAL_TOOLS &&
        Array.isArray(item.tools) && item.tools.some(callable));
      if (index >= 0) unsupported(`input.${index}.tools`, "This model does not support tool calls.");
    }
  }
  const effort = wire.effort ?? body.reasoning_effort ?? body.reasoning?.effort ?? body.output_config?.effort;
  if (typeof effort === "string" && (caps.reasoning === false ? !["none", "off", "disabled"].includes(effort)
    : caps.thinkingEfforts && !caps.thinkingEfforts.includes(effort))) {
    const param = wire.effort ? "model" : body.reasoning_effort != null ? "reasoning_effort"
      : body.reasoning?.effort != null ? "reasoning.effort" : "output_config.effort";
    unsupported(param, "The selected model does not support this reasoning effort. Select a listed level or omit it.");
  }
  if (caps.vision === false) visitRequestMedia(body, (part, path) => {
    if (part.type === RESPONSES_ITEM.INPUT_IMAGE || part.type === OPENAI_BLOCK.IMAGE_URL ||
      part.type === OPENAI_BLOCK.IMAGE || normalizeMediaPart(part)?.type === OPENAI_BLOCK.IMAGE_URL) {
      unsupported(path, "This model does not support image input. Select a vision-capable model.");
    }
  });
}
