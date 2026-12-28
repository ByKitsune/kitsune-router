import { createHash } from "node:crypto";
import { VERTEX_CONFIG, VERTEX_ORIGINS } from "../config/vertexConfig.js";
import { HTTP_STATUS } from "../config/runtimeConfig.js";
import { getEnvProxyUrl } from "../utils/proxyFetch.js";
import { discardAccountResponse, fetchWithAccountPolicy, getAccountRoutingPolicy, isAccountRoutingFailure } from "../utils/accountTransport.js";
import { refreshPolicy } from "./tokenRefresh/grant.js";
import { setBounded } from "../utils/boundedCache.js";
import { createRefreshOperation, getRefreshProxyKey, waitForRefresh } from "./tokenRefresh/dedup.js";
import { refreshGoogleToken, refreshVertexToken } from "./tokenRefresh.js";
import { readVertexCredentials, readVertexMetadata, validVertexBearer } from "./vertexCredentials.js";

// Only policy-bound digests and validated project IDs outlive the probe.
const projects = new Map();
const pending = new Map();

// Keep validation, token acquisition, project discovery and inference on the
// selected account route. An untyped enabled/strict switch must not become a
// direct connection, even if another layer already projected it to false.
export function vertexPolicy(credentials, proxyOptions) {
  for (const source of [credentials?.providerSpecificData, proxyOptions]) {
    if (source == null) continue;
    const enabled = source.connectionProxyEnabled ?? source.enabled;
    const pool = source.proxyPoolId ?? source.connectionProxyPoolId;
    if (typeof source !== "object" || Array.isArray(source) || source.source === "error"
      || (enabled != null && typeof enabled !== "boolean") || (source.strictProxy != null && typeof source.strictProxy !== "boolean")
      || (pool != null && typeof pool !== "string") || (source.vercelRelayUrl != null && typeof source.vercelRelayUrl !== "string")) {
      throw new Error("[ProxyFetch] Invalid Vertex proxy policy; direct egress is disabled");
    }
  }
  const policy = refreshPolicy(credentials, proxyOptions);
  if (!policy || (Object.isFrozen(policy) && policy.url === undefined && policy.noProxy === undefined && policy.enabled === undefined)) return policy;
  return getAccountRoutingPolicy(null, policy);
}

export function vertexEndpoint(projectId, location, apiVersion = VERTEX_CONFIG.apiVersion) {
  const base = `${VERTEX_ORIGINS[location]}/${apiVersion}`;
  if (projectId) return `${base}/projects/${encodeURIComponent(projectId)}/locations/${location}`;
  if (location !== VERTEX_CONFIG.defaultLocation) throw new Error("Vertex: a regional location requires a project_id.");
  return base;
}

export async function acquireVertexBearer(document, log, proxyOptions, signal) {
  const grant = document.type === "service_account"
    ? await refreshVertexToken(document, log, proxyOptions, signal)
    : await refreshGoogleToken(document.refresh_token, document.client_id, document.client_secret, log, proxyOptions, signal);
  signal?.throwIfAborted();
  const token = grant?.accessToken;
  if (!validVertexBearer(token) || token === document.refresh_token || token === document.client_secret) {
    throw new Error("Vertex: failed to obtain an access token from the supplied Google credentials.");
  }
  return token;
}

// A generic 404, an unrelated quoted project path, or a conflicting Google
// error must not authorize a second POST. Require the specific probe resource.
const missingModel = new RegExp(
  `^(?:Publisher )?Model ([\x60'"]?)projects/([^/]{1,30})/locations/([^/]{1,63})/${VERTEX_CONFIG.publisherPath}/${VERTEX_CONFIG.projectProbeModel}\\1 was not found(?:[ .]|$)`
);

async function probeProject(apiKey, proxyOptions, signal, projectId = null, location = VERTEX_CONFIG.defaultLocation) {
  const url = `${vertexEndpoint(projectId, location)}/${VERTEX_CONFIG.publisherPath}/${VERTEX_CONFIG.projectProbeModel}:${VERTEX_CONFIG.generateAction}`;
  const response = await fetchWithAccountPolicy(url, {
    method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey }, body: "{}", signal,
  }, proxyOptions);
  if (response.status !== HTTP_STATUS.NOT_FOUND) {
    discardAccountResponse(response);
    return null;
  }
  const json = await readVertexMetadata(response, signal);
  const entry = Array.isArray(json) ? json.length === 1 && json[0] : json;
  const error = entry?.error;
  if (typeof error?.message !== "string" || (error.code !== undefined && error.code !== HTTP_STATUS.NOT_FOUND)
    || (error.status !== undefined && error.status !== "NOT_FOUND")) return null;
  const match = missingModel.exec(error.message);
  if (!match || error.message.indexOf("projects/") !== error.message.lastIndexOf("projects/")) return null;
  const [, , project, region] = match;
  if (!VERTEX_CONFIG.projectPattern.test(project) || project === apiKey || !Object.hasOwn(VERTEX_ORIGINS, region)) return null;
  if (projectId) {
    // Google may canonicalize a named project to its numeric project number.
    const canonicalized = !/^\d+$/.test(projectId) && /^\d+$/.test(project);
    if (region !== location || (project !== projectId && !canonicalized)) return null;
  }
  return project;
}

async function discoverProject(apiKey, proxyOptions, signal) {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new Error("Vertex: project discovery timed out.")), VERTEX_CONFIG.metadataTimeoutMs);
  try {
    return await probeProject(apiKey, proxyOptions, AbortSignal.any([signal, deadline.signal]));
  } catch (error) {
    signal.throwIfAborted();
    deadline.signal.throwIfAborted();
    if (isAccountRoutingFailure(error)) throw error;
    throw new Error("Vertex: project discovery failed. Configure project_id or check the proxy.");
  } finally {
    clearTimeout(timer);
  }
}

export function resolveVertexProject(apiKey, proxyOptions, signal) {
  signal?.throwIfAborted();
  const key = createHash("sha256").update(JSON.stringify([
    apiKey, getRefreshProxyKey(proxyOptions), getEnvProxyUrl(VERTEX_CONFIG.origin) || "",
  ])).digest("hex");
  const cached = projects.get(key);
  if (cached?.expiresAt > Date.now()) return cached.projectId;
  const current = pending.get(key);
  if (current && !current.controller.signal.aborted) return waitForRefresh(current, signal);
  if (pending.size >= VERTEX_CONFIG.projectCacheMaxEntries) throw new Error("Vertex: project discovery capacity exhausted.");
  const operation = createRefreshOperation(async sharedSignal => {
    const projectId = await discoverProject(apiKey, proxyOptions, sharedSignal);
    sharedSignal.throwIfAborted();
    if (projectId) setBounded(projects, key, {
      projectId, expiresAt: Date.now() + VERTEX_CONFIG.projectCacheTtlMs,
    }, VERTEX_CONFIG.projectCacheMaxEntries);
    return projectId;
  });
  pending.set(key, operation);
  const remove = () => { if (pending.get(key) === operation) pending.delete(key); };
  operation.promise.then(remove, remove);
  return waitForRefresh(operation, signal);
}

// Unsaved connections must prove their own credential on the selected route.
// No provider body, exception or credential material goes back to the dashboard.
export async function validateVertexConnection(provider, apiKey, providerSpecificData, proxyOptions, signal) {
  try {
    signal.throwIfAborted();
    const credentials = { apiKey, providerSpecificData };
    const account = readVertexCredentials(credentials);
    const policy = vertexPolicy(credentials, proxyOptions);
    if (account.document) {
      await acquireVertexBearer(account.document, null, policy, signal);
      return true;
    }
    const discover = provider === "vertex-partner" && !account.projectId;
    const project = await probeProject(account.apiKey, policy, signal, account.projectId,
      discover ? VERTEX_CONFIG.defaultLocation : account.location ?? VERTEX_CONFIG.defaultLocation);
    signal.throwIfAborted();
    return !!project;
  } catch {
    return false;
  }
}
