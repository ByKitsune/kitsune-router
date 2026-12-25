import { BaseExecutor } from "./base.js";
import { PROVIDERS } from "../config/providers.js";
import { VERTEX_CONFIG } from "../config/vertexConfig.js";
import { VERTEX_GEMINI_4 } from "../config/vertexGemini4.js";
import { FETCH_CONNECT_TIMEOUT_MS, STREAM_HEADERS_TIMEOUT_MS } from "../config/runtimeConfig.js";
import { UpstreamHeadersTimeout } from "../config/accountTransport.js";
import { checkAttemptWindow } from "../services/attemptBudget.js";
import { parseVertexSaJson, refreshVertexToken } from "../services/tokenRefresh.js";
import { refreshPolicy } from "../services/tokenRefresh/grant.js";
import { readVertexCredentials, validVertexBearer } from "../services/vertexCredentials.js";
import { acquireVertexBearer, resolveVertexProject, vertexEndpoint } from "../services/vertexProject.js";
import { fetchWithAccountPolicy, getAccountRoutingPolicy, isAccountRoutingFailure } from "../utils/accountTransport.js";
import { validateGoogleThoughtSignatures } from "../translator/concerns/thoughtSignature.js";
import { parseSuffix } from "../translator/concerns/thinkingUnified.js";
import { FORMATS } from "../translator/formats.js";
import { GEMINI_ROLE } from "../translator/schema/index.js";
import { normalizeGoogleRequestAliases, orderFunctionResponsesLast } from "../translator/formats/gemini.js";

function vertexModel(model, partner) {
  // Translation owns the effort. Strip only a recognized router suffix; an
  // arbitrary parenthesized string must not turn an invalid path into a model.
  if (typeof model === "string" && model.length <= 512 && !/\s/.test(model)) {
    const { cleanModel, override } = parseSuffix(model);
    const id = override ? cleanModel : model;
    if (VERTEX_CONFIG.modelPattern.test(id)) return id;
    if (partner) {
      const parts = id.split("/");
      if (parts.length === 2 && parts.every(part => VERTEX_CONFIG.modelPattern.test(part))) return id;
    }
  }
  throw Object.assign(new Error("Vertex: invalid model identifier. Supply a model ID, not a URL or resource path."), {
    code: "unsupported_parameter", param: "model",
  });
}

function vertexUrl(model, stream, partner, { apiKey, projectId, location }) {
  if (partner && !projectId) throw new Error("Vertex partner models require a project_id.");
  // The reviewed Gemini 4 and Custom Tools cards do not support the legacy
  // OAuth regional default. Explicit account locations always take precedence.
  const global = partner || apiKey || Object.hasOwn(VERTEX_GEMINI_4, model) || model === "gemini-3.1-pro-preview-customtools";
  const endpoint = vertexEndpoint(projectId, location ?? (global ? VERTEX_CONFIG.defaultLocation : VERTEX_CONFIG.oauthDefaultLocation));
  if (partner) return `${endpoint}/${VERTEX_CONFIG.partnerPath}`;
  const action = stream ? `${VERTEX_CONFIG.streamAction}?alt=sse` : VERTEX_CONFIG.generateAction;
  return `${endpoint}/${VERTEX_CONFIG.publisherPath}/${encodeURIComponent(model)}:${action}`;
}

function vertexHeaders(apiKey, accessToken, stream) {
  const headers = { "Content-Type": "application/json" };
  if (apiKey) headers["x-goog-api-key"] = apiKey;
  else if (validVertexBearer(accessToken)) headers.Authorization = `Bearer ${accessToken}`;
  else throw new Error("Vertex: a valid access token is required.");
  if (stream) headers.Accept = "text/event-stream";
  return headers;
}

function vertexPolicy(credentials, proxyOptions) {
  const policy = refreshPolicy(credentials, proxyOptions);
  return policy && !Object.isFrozen(policy) ? getAccountRoutingPolicy(null, policy) : policy;
}

// Only strip gateway/credential carriers at the request root. Identically
// named fields under labels, schemas, tool arguments and results are data.
const credentialFields = ["providerSpecificData", "apiKey", "api_key", "key", "accessToken", "access_token", "refreshToken", "refresh_token", "_toolNameMap"];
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

function partnerRequest(model, stream, body) {
  const result = omitRequestFields(body, credentialFields);
  if (result.model === model && result.stream === stream) return result;
  if (result === body) return { ...body, model, stream };
  result.model = model;
  result.stream = stream;
  return result;
}

function vertexRequest(model, body) {
  const normalized = normalizeGoogleRequestAliases(body, FORMATS.VERTEX);
  const request = normalized.request ?? normalized;
  let contents = validateGoogleThoughtSignatures(request.contents, model, normalized.request ? "request.contents" : "contents");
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

/** Native GenerateContent and OpenAI-compatible Model Garden/MaaS use distinct wires. */
export class VertexExecutor extends BaseExecutor {
  constructor(providerId = "vertex") {
    super(providerId, PROVIDERS[providerId] || {});
  }

  buildUrl(model, stream, urlIndex = 0, credentials = null) {
    const partner = this.provider === "vertex-partner";
    return vertexUrl(vertexModel(model, partner), stream, partner, readVertexCredentials(credentials));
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

  async execute({ model, body, stream, credentials, signal, log, proxyOptions = null, attemptBudget }) {
    checkAttemptWindow(attemptBudget, signal);
    const partner = this.provider === "vertex-partner";
    const modelId = vertexModel(model, partner);
    const transformedBody = partner ? partnerRequest(modelId, stream, body) : vertexRequest(modelId, body);
    const account = readVertexCredentials(credentials);
    const policy = vertexPolicy(credentials, proxyOptions);
    if (partner && !account.projectId) {
      // Discovery is confined to the express-mode endpoint. An inferred
      // project is local to this attempt, never persisted on the connection.
      checkAttemptWindow(attemptBudget, signal);
      account.projectId = await resolveVertexProject(account.apiKey, policy, signal);
      signal?.throwIfAborted();
      if (!account.projectId) throw new Error("Vertex: could not resolve project_id from API key. Add it in provider settings.");
    }
    const url = vertexUrl(modelId, stream, partner, account);
    if (account.document) {
      checkAttemptWindow(attemptBudget, signal);
      account.accessToken = await acquireVertexBearer(account.document, log, policy, signal);
    }
    const headers = vertexHeaders(account.apiKey, account.accessToken, stream);
    const payload = JSON.stringify(transformedBody);
    checkAttemptWindow(attemptBudget, signal);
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
