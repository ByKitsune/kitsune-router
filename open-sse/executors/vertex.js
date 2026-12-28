import { BaseExecutor } from "./base.js";
import { PROVIDERS } from "../config/providers.js";
import { VERTEX_CONFIG, vertexDefaultLocation, vertexModelTransport } from "../config/vertexConfig.js";
import { FETCH_CONNECT_TIMEOUT_MS, STREAM_HEADERS_TIMEOUT_MS } from "../config/runtimeConfig.js";
import { UpstreamHeadersTimeout } from "../config/accountTransport.js";
import { checkAttemptWindow } from "../services/attemptBudget.js";
import { parseVertexSaJson, refreshVertexToken } from "../services/tokenRefresh.js";
import { readVertexCredentials, validVertexBearer } from "../services/vertexCredentials.js";
import { acquireVertexBearer, resolveVertexProject, vertexEndpoint, vertexPolicy } from "../services/vertexProject.js";
import { fetchWithAccountPolicy, isAccountRoutingFailure } from "../utils/accountTransport.js";
import { googleCallSignature, splitToolCallId, validateGoogleThoughtSignatures } from "../translator/concerns/thoughtSignature.js";
import { parseSuffix } from "../translator/concerns/thinkingUnified.js";
import { FORMATS } from "../translator/formats.js";
import { GEMINI_ROLE, ROLE } from "../translator/schema/index.js";
import { convertOpenAIContentToParts, normalizeGoogleRequestAliases, orderFunctionResponsesLast } from "../translator/formats/gemini.js";
import { readOutputTokenCap } from "../translator/formats/maxTokens.js";

function invalid(param, message) {
  throw Object.assign(new Error(message), { code: "unsupported_parameter", param });
}

function vertexModel(model, provider) {
  // Translation owns the effort. Strip only a recognized router suffix; an
  // arbitrary parenthesized string must not turn an invalid path into a model.
  if (typeof model === "string" && model.length <= 512 && !/\s/.test(model)) {
    const { cleanModel, override } = parseSuffix(model);
    const id = override ? cleanModel : model;
    const transport = vertexModelTransport(id);
    const format = transport?.format ?? (provider === "vertex-partner" ? FORMATS.OPENAI : FORMATS.VERTEX);
    if (format === FORMATS.CLAUDE) return { id: id.slice(id.lastIndexOf("/") + 1), format, transport };
    if (VERTEX_CONFIG.modelPattern.test(id)) return { id, format, transport };
    if (format === FORMATS.OPENAI) {
      const parts = id.split("/");
      if (parts.length === 2 && parts.every(part => VERTEX_CONFIG.modelPattern.test(part))) return { id, format, transport };
    }
  }
  invalid("model", "Vertex: invalid model identifier. Supply a model ID, not a URL or resource path.");
}

function vertexUrl({ id, format, transport }, stream, { apiKey, projectId, location }) {
  if (format === FORMATS.CLAUDE && apiKey) invalid("model", "Vertex Claude requires a Google Cloud OAuth or service-account credential.");
  if (format !== FORMATS.VERTEX && !projectId) throw new Error("Vertex partner models require a project_id.");
  const region = location ?? transport?.defaultLocation ?? vertexDefaultLocation(id, apiKey, format);
  const endpoint = vertexEndpoint(projectId, region, transport?.apiVersion);
  if (format === FORMATS.OPENAI) return `${endpoint}/${VERTEX_CONFIG.partnerPath}`;
  const rpc = transport ?? VERTEX_CONFIG;
  const action = stream ? rpc.streamAction : rpc.generateAction;
  const query = stream && format === FORMATS.VERTEX ? "?alt=sse" : "";
  return `${endpoint}/${rpc.publisherPath}/${encodeURIComponent(id)}:${action}${query}`;
}

function vertexHeaders(apiKey, accessToken, stream) {
  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers["x-goog-api-key"] = apiKey;
  else if (validVertexBearer(accessToken)) headers.Authorization = `Bearer ${accessToken}`;
  else throw new Error("Vertex: a valid access token is required.");
  if (stream) headers.Accept = "text/event-stream";
  return headers;
}

// Only strip gateway/credential carriers at the request root. Identically
// named fields under labels, schemas, tool arguments and results are data.
const credentialFields = [
  "providerSpecificData", "provider_specific_data", "apiKey", "api_key", "key", "accessToken", "access_token", "refreshToken",
  "refresh_token", "private_key", "client_secret", "credentials", "headers", "proxyOptions", "connectionProxyUrl", "vercelRelayUrl",
  "proxyPoolId", "connectionProxyPoolId", "connectionProxyEnabled", "connectionNoProxy", "strictProxy", "baseUrl", "base_url",
  "project", "projectId", "project_id", "location", "region", "_toolNameMap",
];
const generateContentFields = [...credentialFields, "model", "stream", "stream_options", "sessionId"];

function omitRequestFields(body, fields) {
  let result = body;
  for (const field of fields) {
    if (!Object.hasOwn(body, field)) continue;
    if (result === body) result = { ...body };
    delete result[field];
  }
  return result;
}

// The Chat pivot carries an opaque signature in the call ID. Vertex's
// OpenAPI Gemini surface instead expects the original ID and the signature
// on the exact tool call. Never apply this convention to other publishers.
// https://docs.cloud.google.com/gemini/platform/models/migrate/openai#extra_content_features
function googleChatMessages(model, messages) {
  if (!messages.some(msg => msg?.tool_calls?.length)) return messages;
  let result = messages;
  let signedIds;
  const history = [];
  for (const [index, msg] of messages.entries()) {
    let next = msg;
    if (msg?.role === ROLE.USER) {
      signedIds = null;
      // Only a genuine *later* user prompt can retire a missing signature.
      if (history.length) history.push({ role: GEMINI_ROLE.USER, parts: convertOpenAIContentToParts(msg.content) });
    } else if (msg?.role === ROLE.ASSISTANT && msg.tool_calls?.length) {
      if (!Array.isArray(msg.tool_calls)) invalid(`messages.${index}.tool_calls`, "Supply an array of Vertex tool calls.");
      const parts = [];
      const ids = new Set();
      signedIds = null;
      for (const [i, call] of msg.tool_calls.entries()) {
        const param = `messages.${index}.tool_calls.${i}`;
        if (!call || typeof call.id !== "string" || !call.id.trim()) invalid(`${param}.id`, "Supply a Vertex tool call ID.");
        const { rawId, thoughtSignature } = splitToolCallId(call.id, null, { strict: true, param: `${param}.id` });
        const signature = googleCallSignature(call, thoughtSignature, param);
        if (ids.has(rawId)) invalid(`${param}.id`, "Vertex tool calls require distinct original IDs.");
        ids.add(rawId);
        parts.push({ functionCall: { name: call.function?.name }, thoughtSignature: signature });
        if (!signature) continue;
        if (thoughtSignature) (signedIds ??= new Map()).set(call.id, rawId);
        if (!thoughtSignature && call.extra_content?.google?.thought_signature === signature) continue;
        if (next === msg) next = { ...msg, tool_calls: msg.tool_calls.slice() };
        const extra = call.extra_content;
        next.tool_calls[i] = { ...call, id: rawId, extra_content: { ...extra, google: { ...extra?.google, thought_signature: signature } } };
      }
      history.push({ role: GEMINI_ROLE.MODEL, parts });
    } else if (msg?.role === ROLE.TOOL && signedIds?.has(msg.tool_call_id)) {
      next = { ...msg, tool_call_id: signedIds.get(msg.tool_call_id) };
      signedIds.delete(msg.tool_call_id);
    }
    if (next === msg) continue;
    if (result === messages) result = messages.slice();
    result[index] = next;
  }
  // Includes first-call requirements, incompatible issuers and parallel
  // signature placement. The check never decodes or changes the arguments.
  validateGoogleThoughtSignatures(history, model, "messages", FORMATS.VERTEX);
  return result;
}

function partnerRequest({ id, format, transport }, stream, body) {
  if (!Array.isArray(body?.messages)) invalid("messages", "Vertex partner models require a message array.");
  if (format === FORMATS.CLAUDE) {
    const result = omitRequestFields(body, generateContentFields);
    if (result === body) return { ...body, anthropic_version: transport.anthropicVersion, stream };
    result.anthropic_version = transport.anthropicVersion;
    result.stream = stream;
    return result;
  }
  const result = omitRequestFields(body, credentialFields);
  const messages = transport?.gemini ? googleChatMessages(id, body.messages) : body.messages;
  if (result.model === id && result.stream === stream && result.messages === messages) return result;
  if (result === body) return { ...body, model: id, stream, messages };
  result.model = id;
  result.stream = stream;
  result.messages = messages;
  return result;
}

function vertexRequest(model, body, stream, sourceFormat) {
  const normalized = normalizeGoogleRequestAliases(body, FORMATS.VERTEX);
  const request = normalized.request ?? normalized;
  const config = request.generationConfig;
  if (config) {
    readOutputTokenCap(config, ["maxOutputTokens"], { sourceFormat: FORMATS.VERTEX });
    if (config.candidateCount > 1 && (stream || sourceFormat === FORMATS.OPENAI_RESPONSES || sourceFormat === FORMATS.CLAUDE)) {
      invalid("generationConfig.candidateCount", "Multiple Vertex candidates require non-streaming Chat or GenerateContent.");
    }
    if (config.stopSequences?.length > VERTEX_CONFIG.maxStopSequences) {
      invalid("generationConfig.stopSequences", "Vertex accepts at most five stop sequences.");
    }
  }
  let contents = validateGoogleThoughtSignatures(request.contents, model, normalized.request ? "request.contents" : "contents", FORMATS.VERTEX);
  // Older Vertex models also require same-turn follow-ups before tool replies.
  for (let i = 0; i < (contents?.length || 0); i++) {
    const turn = contents[i];
    if (turn.role !== GEMINI_ROLE.USER || !turn.parts?.length) continue;
    const parts = orderFunctionResponsesLast(turn.parts);
    if (parts === turn.parts) continue;
    if (contents === request.contents) contents = contents.slice();
    contents[i] = { ...turn, parts };
  }
  // Model and streaming mode are path/RPC choices, not GenerateContent body
  // fields. Keep native labels, tool IDs, optional fields and signed Parts.
  const result = omitRequestFields(request, generateContentFields);
  if (contents === request.contents) return result;
  if (result === request) return { ...request, contents };
  result.contents = contents;
  return result;
}

/** GenerateContent, Model Garden Chat and Claude publisher RPCs use distinct wires. */
export class VertexExecutor extends BaseExecutor {
  constructor(providerId = "vertex") {
    super(providerId, PROVIDERS[providerId] || {});
  }

  buildUrl(model, stream, urlIndex = 0, credentials = null) {
    return vertexUrl(vertexModel(model, this.provider), stream, readVertexCredentials(credentials));
  }

  buildHeaders(credentials, stream = true) {
    const { apiKey, accessToken } = readVertexCredentials(credentials);
    return vertexHeaders(apiKey, accessToken, stream);
  }

  canRefreshCredentials(credentials) {
    return Boolean(parseVertexSaJson(credentials?.apiKey));
  }

  async refreshCredentials(credentials, log, proxyOptions = null, signal = null) {
    signal?.throwIfAborted();
    const saJson = parseVertexSaJson(credentials?.apiKey);
    if (!saJson) return null;
    const result = await refreshVertexToken(saJson, log, vertexPolicy(credentials, proxyOptions), signal);
    signal?.throwIfAborted();
    return result;
  }

  async execute({ model, body, stream = false, sourceFormat, targetFormat, credentials, signal, log, proxyOptions = null, attemptBudget, checkAdmission }) {
    checkAttemptWindow(attemptBudget, signal);
    if (typeof stream !== "boolean") invalid("stream", "Vertex streaming mode must be a boolean.");
    const route = vertexModel(model, this.provider);
    if (targetFormat && targetFormat !== route.format) invalid("model", "The selected Vertex model requires a different request format.");
    const account = readVertexCredentials(credentials);
    const transformedBody = route.format === FORMATS.VERTEX
      ? vertexRequest(route.id, body, stream, sourceFormat) : partnerRequest(route, stream, body);
    const policy = vertexPolicy(credentials, proxyOptions);
    if (route.format === FORMATS.OPENAI && !account.projectId) {
      // Discovery is confined to the express-mode endpoint. An inferred
      // project is local to this attempt, never persisted on the connection.
      checkAttemptWindow(attemptBudget, signal);
      account.projectId = await resolveVertexProject(account.apiKey, policy, signal);
      signal?.throwIfAborted();
      if (!account.projectId) throw new Error("Vertex: could not resolve project_id from API key. Add it in provider settings.");
    }
    const url = vertexUrl(route, stream, account);
    if (account.document) {
      checkAttemptWindow(attemptBudget, signal);
      account.accessToken = await acquireVertexBearer(account.document, log, policy, signal);
    }
    const headers = vertexHeaders(account.apiKey, account.accessToken, stream);
    const payload = JSON.stringify(transformedBody);
    // An OAuth exchange or discovery can outlive a pause, import or grant
    // replacement. Recheck the same account immediately before generation.
    checkAttemptWindow(attemptBudget, signal);
    if (checkAdmission) {
      const admitted = await checkAdmission();
      checkAttemptWindow(attemptBudget, signal);
      if (!admitted) throw Object.assign(new Error("The selected connection changed before dispatch"), { code: "STALE_CONNECTION_WRITE" });
    }
    const timeoutMs = stream ? STREAM_HEADERS_TIMEOUT_MS : FETCH_CONNECT_TIMEOUT_MS;
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(new UpstreamHeadersTimeout(timeoutMs)), timeoutMs);
    let response;
    try {
      response = await fetchWithAccountPolicy(url, {
        method: "POST", headers, body: payload, upstreamHeadersTimeoutMs: timeoutMs,
        signal: signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal,
      }, policy);
    } catch (error) {
      signal?.throwIfAborted();
      // Preserve uncertain POST delivery, capacity and relay failures so the
      // router cannot mistake them for permission to retry a paid request.
      if (isAccountRoutingFailure(error)) throw error;
      deadline.signal.throwIfAborted();
      throw new Error("Vertex: upstream request failed. Check the configured proxy or network.");
    } finally {
      clearTimeout(timer);
    }
    const credentialHeader = account.apiKey ? "x-goog-api-key" : "Authorization";
    return { response, url, headers: { ...headers, [credentialHeader]: "[REDACTED]" }, transformedBody };
  }
}

export default VertexExecutor;
