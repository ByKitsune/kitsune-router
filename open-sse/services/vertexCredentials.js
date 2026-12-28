import { VERTEX_CONFIG, VERTEX_ORIGINS } from "../config/vertexConfig.js";
import { validToken } from "./tokenRefresh/grant.js";
import { discardAccountResponse } from "../utils/accountTransport.js";
import { readMediaBody } from "../utils/mediaBody.js";

function validProject(value) {
  return typeof value === "string" && value.length <= 30 && VERTEX_CONFIG.projectPattern.test(value);
}

function optionalProject(value) {
  if (value == null || value === "") return null;
  if (!validProject(value)) throw new Error("Vertex: invalid project_id. Supply a Google Cloud project ID or number.");
  return value;
}

function boundedString(value) {
  return typeof value === "string" && value.length <= VERTEX_CONFIG.credentialMaxBytes
    && Buffer.byteLength(value) <= VERTEX_CONFIG.credentialMaxBytes;
}

export function validVertexBearer(value) {
  return typeof value === "string" && value.length <= VERTEX_CONFIG.headerMaxBytes && /^[a-zA-Z0-9._~+/-]+=*$/.test(value);
}

export function validVertexServiceAccount(account) {
  return (account?.type == null || account.type === "service_account") && validProject(account?.project_id)
    && validToken(account.client_email) && account.client_email.length <= 320 && /^[^@]+@[^@]+$/.test(account.client_email)
    && boundedString(account.private_key) && !!account.private_key.trim()
    && (account.private_key_id == null || (validToken(account.private_key_id) && account.private_key_id.length <= 256));
}

// The dashboard and the executor accept the same two Google credential JSON
// types. Unrecognized or incomplete documents are never API-key fallbacks.
export function parseVertexCredentialJson(apiKey) {
  if (!boundedString(apiKey) || !apiKey.trimStart().startsWith("{")) return null;
  let parsed;
  try { parsed = JSON.parse(apiKey); } catch { return null; }
  if (parsed.type === "service_account" && validVertexServiceAccount(parsed)) {
    // A second JSON/environment escaping layer may leave *literal* PEM
    // separators. Normalize those only, never filter/rebuild the key bytes.
    parsed.private_key = parsed.private_key.replace(/\\r(?:\\n)?|\\n|\r\n?/g, "\n");
    return parsed;
  }
  if (parsed.type === "authorized_user" && validToken(parsed.client_id) && validToken(parsed.client_secret)
    && validToken(parsed.refresh_token) && (parsed.quota_project_id == null || parsed.quota_project_id === "" || validProject(parsed.quota_project_id))) {
    return parsed;
  }
  return null;
}

export function readVertexCredentials(credentials) {
  const { apiKey, accessToken, providerSpecificData: data } = credentials ?? {};
  if (data != null && (typeof data !== "object" || Array.isArray(data))) throw new Error("Vertex: invalid account metadata.");
  const region = data?.region == null || data.region === "" ? null : data.region;
  const location = data?.location == null || data.location === "" ? region : data.location;
  if (region !== null && region !== location) {
    throw new Error("Vertex: conflicting location and region. Supply a single Google Cloud location.");
  }
  if (location !== null && (typeof location !== "string" || location.length > 63 || !Object.hasOwn(VERTEX_ORIGINS, location))) {
    throw new Error("Vertex: invalid location. Select a supported Google Cloud location.");
  }
  // Built-in Vertex accounts do not support custom upstream authorities. A
  // legacy saved root (with or without /v1) cannot select another origin.
  const base = data?.baseUrl;
  if (base != null && base !== "") {
    const origin = VERTEX_ORIGINS[location ?? VERTEX_CONFIG.defaultLocation];
    if (typeof base !== "string" || base.length > 128 || ![origin, VERTEX_CONFIG.origin].includes(base.replace(/(?:\/v1)?\/?$/, ""))) {
      throw new Error("Vertex: invalid Google Cloud endpoint. Configure a location, not a custom URL.");
    }
  }
  const project = optionalProject(data?.projectId);
  const alias = optionalProject(data?.project_id);
  if (project && alias && project !== alias) throw new Error("Vertex: conflicting account project IDs.");
  const configuredProject = project ?? alias ?? optionalProject(credentials?.projectId);
  if (accessToken != null && accessToken !== "" && !validVertexBearer(accessToken)) {
    throw new Error("Vertex: invalid Google Cloud access token.");
  }
  const document = parseVertexCredentialJson(apiKey);
  if (document || accessToken) {
    if (!document && apiKey != null && apiKey !== "" && !validRawKey(apiKey)) throw invalidCredentials();
    // quota_project_id is only a fallback for an ADC without a configured resource project.
    const projectId = document?.type === "service_account" ? document.project_id : configuredProject || document?.quota_project_id;
    if (!projectId) throw new Error("Vertex OAuth/ADC requires a project_id. Set providerSpecificData.projectId or supply quota_project_id in ADC JSON.");
    return { projectId, location, document, accessToken };
  }
  if (!validRawKey(apiKey)) throw invalidCredentials();
  return { projectId: configuredProject, location, apiKey };
}

function validRawKey(value) {
  // Reject serialized credentials, paths with whitespace, and non-header bytes
  // before URL construction, discovery or proxy selection. Keys are case-sensitive.
  return typeof value === "string" && value.length <= VERTEX_CONFIG.headerMaxBytes
    && /^[a-zA-Z0-9._~+/%&?#=-]+$/.test(value);
}

function invalidCredentials() {
  return new Error("Vertex: supply an API key or valid service account/authorized user JSON. Check credential fields and project_id.");
}

// A complete-looking JSON prefix must never turn a partial response into a
// cached grant or a project selection. Content-Length describes encoded bytes.
export async function readVertexMetadata(response, signal) {
  const type = response.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
  if (response.headers.has("content-range") || type !== "application/json") {
    discardAccountResponse(response);
    return null;
  }
  const bytes = await readMediaBody(response, {
    signal, maxBytes: VERTEX_CONFIG.metadataMaxBytes, timeoutMs: VERTEX_CONFIG.metadataTimeoutMs,
  });
  signal.throwIfAborted();
  const length = response.headers.get("content-length");
  const encoding = response.headers.get("content-encoding");
  if (length !== null && (!encoding || encoding.toLowerCase() === "identity")
    && (!/^\d+$/.test(length) || Number(length) !== bytes.length)) return null;
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
}
