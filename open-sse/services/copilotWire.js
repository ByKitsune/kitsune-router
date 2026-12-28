import { createHash } from "node:crypto";
import { getDbImportGeneration } from "../../src/lib/db/helpers/importGeneration.js";
import { MODEL_CATALOG_CACHE_TTL_MS, MODEL_CATALOG_MAX_CACHE_ENTRIES } from "../config/modelCatalog.js";
import { FORMATS } from "../translator/formats.js";
import { parseSuffix } from "../translator/concerns/thinkingUnified.js";
import { lowerResponsesNamespaces } from "../translator/concerns/responsesNamespaces.js";
import { translateOpenAIToolChoice } from "../translator/concerns/openAIToolChoice.js";
import { visitRequestMedia } from "../translator/concerns/requestMedia.js";
import { normalizeMediaPart } from "../translator/concerns/multimodal.js";
import { OPENAI_BLOCK, RESPONSES_ITEM, RESPONSES_TOOL } from "../translator/schema/index.js";
import { setBounded } from "../utils/boundedCache.js";
import { forEachToolSubschema, localToolSchemaTarget } from "../utils/toolSchemaTraversal.js";
import { catalogRouteOptions } from "../utils/modelCatalog.js";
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

export function copilotScope(credentials, proxyOptions, serviceToken = copilotToken(credentials)) {
  // Listing reads receive a repository row. ChatCore retains the selected
  // registration privately while projecting the live grant onto the attempt.
  const registration = credentials?._writeFence?.connection ?? credentials?._healthWriteFence?.connection
    ?? credentials?._healthWriteFence?.original ?? credentials?._connection;
  return createHash("sha256").update(JSON.stringify([
    credentials?.id ?? credentials?.connectionId ?? registration?.id,
    credentials?.credentialEpoch ?? registration?.credentialEpoch,
    credentials?.refreshToken ?? registration?.refreshToken,
    serviceToken,
    credentials?.accessToken || null,
    getRefreshProxyKey(catalogRouteOptions(proxyOptions ?? credentials?.providerSpecificData)),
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
  if (evidence?.disabled || formats?.length === 0) return { ...evidence, id };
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
  const requiresThinking = !literal && (override?.mode === "budget" || override?.mode === "auto");
  return { ...evidence, format, id, effort, requiresThinking, confirmationKey };
}

function unsupported(param, message) {
  throw Object.assign(new Error(message), { code: "unsupported_parameter", param });
}

function callable(tool) {
  return tool?.type === RESPONSES_TOOL.FUNCTION || tool?.type === RESPONSES_TOOL.CUSTOM ||
    tool?.type === RESPONSES_TOOL.NAMESPACE || (tool?.type === RESPONSES_TOOL.TOOL_SEARCH && tool.execution === "client") ||
    tool?.input_schema != null || tool?.functionDeclarations?.length || tool?.function_declarations?.length;
}

// Validate only explicit account facts and protocol fields. In particular,
// don't walk example schemas, JSON arguments, or stringified tool results.
export function validateCopilotRequest(wire, body, stream) {
  if (wire?.disabled) unsupported("model", "This model is disabled by the selected Copilot account policy.");
  if (wire?.formats?.length === 0) unsupported("model", "The Copilot catalog lists no supported HTTP endpoint for this model.");
  if (stream && wire?.streaming === false) unsupported("stream", "This model does not support streaming. Send stream: false.");
  const caps = wire?.capabilities;
  if (!caps) return;
  if (caps.tools === false && body.tool_choice !== "none" && body.tool_choice?.type !== "none") {
    if (Array.isArray(body.tools) && body.tools.some(callable)) unsupported("tools", "This model does not support tool calls.");
    if (body.function_call !== "none" && Array.isArray(body.functions) && body.functions.length) {
      unsupported("functions", "This model does not support tool calls.");
    }
    if (Array.isArray(body.input)) {
      const index = body.input.findIndex(item =>
        (item?.type === RESPONSES_ITEM.ADDITIONAL_TOOLS || item?.type === RESPONSES_ITEM.TOOL_SEARCH_OUTPUT) &&
        Array.isArray(item.tools) && item.tools.some(callable));
      if (index >= 0) unsupported(`input.${index}.tools`, "This model does not support tool calls.");
    }
  }
  if (caps.reasoning === false) {
    const param = wire.requiresThinking ? "model" : body.thinking === true || ["enabled", "adaptive", "auto"].includes(body.thinking?.type)
      ? "thinking" : body.reasoning === true || body.reasoning?.enabled === true ? "reasoning"
      : body.enable_thinking === true ? "enable_thinking" : null;
    if (param) unsupported(param, "This model does not support thinking.");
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

// CLIProxyAPI #8853: oneOf means exactly one, not odd parity. Flattening is
// safe if it is the only alternative or its own members cannot overlap.
// A different required tag in each object proves the latter without
// interpreting arbitrary client schemas, patterns or examples.
function disjointObjectTags(branches) {
  if (branches.length === 1) return true;
  const tags = new Map();
  for (const branch of branches) {
    if (branch?.type !== "object" || !Array.isArray(branch.required)) return false;
    for (const name of branch.required) {
      if (typeof name !== "string" || !Object.hasOwn(branch.properties ?? {}, name)) continue;
      const field = branch.properties[name];
      const value = field?.const ?? (Array.isArray(field?.enum) && field.enum.length === 1 ? field.enum[0] : undefined);
      if (typeof value !== "string") continue;
      let values = tags.get(name);
      if (!values) tags.set(name, values = new Set());
      values.add(value);
      if (values.size === branches.length) return true;
    }
  }
  return false;
}

const SCHEMA_DEPTH = 64;
const SCHEMA_NODES = 16_384;
const SCHEMA_EXPANSION_BYTES = 2 * 1024 * 1024;

// Resolve only local schema pointers. Count each expansion, including repeated
// defaults/examples, against one dispatch budget. A cycle, changed base URI
// or ambiguous intersection cannot be fixed by deleting a constraint.
function grokParameters(root, param, budget) {
  const fail = () => unsupported(param, "Copilot Grok requires bounded, inlinable local tool schemas and unambiguous oneOf alternatives.");
  let active, references;
  function visit(node, depth) {
    if (!node || typeof node !== "object" || Array.isArray(node)) return node;
    if (++budget.nodes > SCHEMA_NODES || depth > SCHEMA_DEPTH) fail();
    if (node.$dynamicRef !== undefined || node.$recursiveRef !== undefined || (depth && node.$id != null)) fail();
    if (node.$defs !== undefined && (!node.$defs || typeof node.$defs !== "object" || Array.isArray(node.$defs))) fail();
    if (node.$ref !== undefined) {
      const ref = node.$ref;
      if (typeof ref !== "string" || active?.has(ref)) fail();
      let resolved = references?.get(ref);
      if (!resolved) {
        const target = localToolSchemaTarget(root, ref, SCHEMA_DEPTH);
        if (!target || target.root !== root || target.target === root) fail();
        resolved = { schema: target.target, bytes: Buffer.byteLength(JSON.stringify(target.target)) };
        (references ??= new Map()).set(ref, resolved);
      }
      budget.expansion += resolved.bytes;
      if (budget.expansion > SCHEMA_EXPANSION_BYTES) fail();
      (active ??= new Set()).add(ref);
      let result = visit(resolved.schema, depth + 1);
      active.delete(ref);
      for (const key of Object.keys(node)) {
        if (key === "$ref" || key === "$defs") continue;
        if (!["type", "title", "description", "$comment"].includes(key) || typeof result !== "object" ||
            (key === "type" && node.type !== result.type)) fail();
        if (key !== "type") result = { ...result, [key]: node[key] };
      }
      return result;
    }
    let result = node;
    if (node.$defs !== undefined) {
      result = { ...node };
      delete result.$defs;
    }
    forEachToolSubschema(result, (child, key, member) => {
      const normalized = visit(child, depth + 1);
      if (normalized === child) return;
      if (result === node) result = { ...node };
      if (member === undefined) result[key] = normalized;
      else {
        if (result[key] === node[key]) result[key] = Array.isArray(node[key]) ? node[key].slice() : { ...node[key] };
        result[key][member] = normalized;
      }
    });
    const alternatives = result.oneOf;
    if (Array.isArray(alternatives) && alternatives.some(branch => Array.isArray(branch?.oneOf))) {
      const flat = [];
      for (const branch of alternatives) {
        if (!Array.isArray(branch?.oneOf)) { flat.push(branch); continue; }
        if (Object.keys(branch).length !== 1 || !branch.oneOf.length ||
            (alternatives.length > 1 && !disjointObjectTags(branch.oneOf))) fail();
        for (const option of branch.oneOf) flat.push(option);
      }
      result = { ...result, oneOf: flat };
    }
    return result;
  }
  return visit(root, 0);
}

// The executor owns the envelope, not its arrays. Use the same request-local
// namespace allocator as the Responses bridge without a lossy Chat round trip.
// Only the selected function identities, never the schemas or history, survive
// into the native response decoder.
export function prepareCopilotGrokResponses(body) {
  const budget = { nodes: 0, expansion: 0 };
  let scoped = body.tool_choice?.namespace != null || body.tool_choice?.type === RESPONSES_TOOL.NAMESPACE;
  function normalize(tools, path, nested = false) {
    if (!Array.isArray(tools)) return tools;
    let copy;
    for (const [index, tool] of tools.entries()) {
      const param = `${path}.${index}`;
      let next = tool;
      if (tool?.type === RESPONSES_TOOL.NAMESPACE) {
        if (nested || tool.defer_loading === true) unsupported(param, "Copilot Grok requires directly callable functions.");
        scoped = true;
        const children = normalize(tool.tools, `${param}.tools`, true);
        if (children !== tool.tools) next = { ...tool, tools: children };
      } else if (tool?.type === RESPONSES_TOOL.FUNCTION) {
        const parameters = grokParameters(tool.parameters, `${param}.parameters`, budget);
        if (parameters !== tool.parameters) next = { ...tool, parameters };
      } else if (tool?.type === RESPONSES_TOOL.WEB_SEARCH && tool.external_web_access !== undefined) {
        // Only an affirmative network permission can use ordinary hosted
        // search. Dropping false would silently enable external access.
        if (tool.external_web_access !== true) unsupported(`${param}.external_web_access`,
          "Copilot Grok does not support offline-only web search. Omit the hosted search tool or select another route.");
        next = { ...tool };
        delete next.external_web_access;
      } else if (tool?.type === RESPONSES_TOOL.CUSTOM || tool?.type === RESPONSES_TOOL.TOOL_SEARCH ||
          tool?.type === `${RESPONSES_TOOL.WEB_SEARCH}_preview`) {
        unsupported(param, "Copilot Grok cannot preserve this tool protocol. Use function tools or another Responses route.");
      }
      if (next !== tool) {
        copy ??= tools.slice();
        copy[index] = next;
      }
    }
    return copy ?? tools;
  }
  if (Array.isArray(body.tools)) body.tools = normalize(body.tools, "tools");
  const input = Array.isArray(body.input) ? body.input : null;
  let history;
  if (input) for (const [index, item] of input.entries()) {
    if (item?.namespace != null) scoped = true;
    if (item?.type === RESPONSES_ITEM.REASONING && item.content === null) {
      history ??= input.slice();
      history[index] = { ...item };
      delete history[index].content;
    } else if (item?.type === RESPONSES_ITEM.ADDITIONAL_TOOLS) {
      const tools = normalize(item.tools, `input.${index}.tools`);
      if (tools !== item.tools) {
        history ??= input.slice();
        history[index] = { ...item, tools };
      }
    }
  }
  if (history) body.input = history;
  if (!scoped) return;
  if (input && !history) body.input = input.slice();
  const identities = lowerResponsesNamespaces(body)?.byWireName;
  if (body.tool_choice != null && typeof body.tool_choice === "object") {
    const declarations = Array.isArray(body.tools) ? body.tools.slice() : [];
    if (input) for (const item of body.input) {
      if (item?.type === RESPONSES_ITEM.ADDITIONAL_TOOLS && Array.isArray(item.tools)) {
        for (const tool of item.tools) declarations.push(tool);
      }
    }
    body.tool_choice = translateOpenAIToolChoice(body.tool_choice, declarations, FORMATS.OPENAI_RESPONSES);
    if (typeof body.tool_choice === "object" && body.tool_choice.type !== RESPONSES_TOOL.FUNCTION &&
        body.tool_choice.type !== RESPONSES_TOOL.ALLOWED_TOOLS) return;
  }
  return identities?.size ? identities : undefined;
}
