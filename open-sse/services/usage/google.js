import { CLIENT_METADATA, GEMINI_CLI_CLIENT_METADATA } from "../../config/appConstants.js";
import { GEMINI_AUTH_USER_AGENT, GEMINI_CLI_API_CLIENT } from "../../config/clientVersions.js";
import { UPSTREAM_ACCOUNT_POLICY_DENIED } from "../../config/errorConfig.js";
import { ANTIGRAVITY_CLI_USER_AGENT, ANTIGRAVITY_CLI_VERSION } from "../../providers/shared.js";
import { PROVIDER_MODELS } from "../../providers/index.js";
import { requiresOfficialAgent } from "../antigravityAccess.js";
import {
  googleDescriptorVisible, googleField, googleLoadedProject, isGoogleAccountPolicyReason, normalizeCloudCodeProjectId,
} from "../googleEligibility.js";
import {
  googleMetadataScope, googleRestriction, postGoogleMetadata, restrictGoogleCredential, shareGoogleLookup,
} from "../googleMetadata.js";
import { addGoogleQuota, normalizeGoogleQuota, parseAntigravityQuotaSummary } from "./antigravity.js";
import { U } from "./shared.js";

const antigravityModelIds = new Set((PROVIDER_MODELS.ag || []).map(({ id }) => id));

function usageHeaders(provider, accessToken) {
  return {
    Authorization: `Bearer ${accessToken}`,
    "Content-Type": "application/json",
    ...(provider === "antigravity" ? {
      "User-Agent": ANTIGRAVITY_CLI_USER_AGENT,
      "X-Client-Name": "antigravity",
      "X-Client-Version": ANTIGRAVITY_CLI_VERSION,
    } : {
      "User-Agent": GEMINI_AUTH_USER_AGENT,
      "X-Goog-Api-Client": GEMINI_CLI_API_CLIENT,
    }),
  };
}

function label(value, token) {
  return typeof value === "string" && value.length <= 128 && !/[\u0000-\u001f\u007f]|:\/\//.test(value)
    && !value.includes(token) ? value.trim() : null;
}

function planName(data, token) {
  const paid = googleField(data, "paidTier", "paid_tier");
  const current = googleField(data, "currentTier", "current_tier");
  const active = paid && paid.id !== "free-tier" ? paid : current;
  return label(active?.name, token) || label(active?.id, token) || "Unknown";
}

function parseGeminiBuckets(buckets, token) {
  const quotas = {};
  for (const bucket of buckets) {
    const id = googleField(bucket, "modelId", "model_id");
    if (typeof id !== "string" || id.includes(token) || !/^[\w.-][\w.()/:+-]{0,255}$/.test(id)
      || Object.hasOwn(Object.prototype, id) || !googleDescriptorVisible(bucket)) continue;
    addGoogleQuota(quotas, id, normalizeGoogleQuota(bucket));
  }
  return quotas;
}

function parseAntigravityModels(models, token) {
  const quotas = {};
  for (const [id, info] of Object.entries(models)) {
    if (!antigravityModelIds.has(id) || !googleDescriptorVisible(info)) continue;
    const displayName = label(googleField(info, "displayName", "display_name"), token) || id;
    const quota = normalizeGoogleQuota(googleField(info, "quotaInfo", "quota_info"), displayName);
    if (quota) quotas[id] = quota;
  }
  return quotas;
}

function quotaError(name, failure) {
  if (failure?.accountPolicyDenied === true && isGoogleAccountPolicyReason(failure.policyReason)) return {
    code: UPSTREAM_ACCOUNT_POLICY_DENIED, accountPolicyDenied: true, policyReason: failure.policyReason, httpStatus: 403,
    message: `${name} requires account authorization or verification. Check the account with the provider.`,
  };
  if (failure?.httpStatus === 401) return { httpStatus: 401, message: `${name} quota API authentication expired (401).` };
  if (failure?.httpStatus === 403) return { message: `${name} quota API access forbidden (403).` };
  return { message: `${name} quota unavailable.`, ...(failure?.resetsAtMs ? { resetsAtMs: failure.resetsAtMs } : {}) };
}

async function readUsage(scope, token, storedProject, signal) {
  const { provider } = scope;
  const ag = provider === "antigravity";
  const config = U(provider);
  const headers = usageHeaders(provider, token);
  const send = (url, body) => postGoogleMetadata(scope, url, headers, body, signal);
  let project = storedProject;
  let plan = "Unknown";
  if (ag || !project) {
    const lookup = await send(ag ? config.loadProjectApiUrl : config.loadCodeAssistUrl, ag
      ? { metadata: { ...CLIENT_METADATA, clientVersion: ANTIGRAVITY_CLI_VERSION }, mode: 1 }
      : { metadata: GEMINI_CLI_CLIENT_METADATA });
    if (lookup.failure) return lookup;
    const bound = googleLoadedProject(provider, lookup.data);
    if (!bound || (storedProject && bound !== storedProject)) return {
      message: ag ? "Antigravity project could not be verified. Check the account with the provider."
        : "Gemini CLI project ID not available. Reconnect Gemini CLI, or configure a Google Cloud project with Gemini Code Assist access before checking quota.",
    };
    project = bound;
    plan = planName(lookup.data, token);
  }

  const result = await send(ag ? config.quotaApiUrl : config.quotaUrl, { project });
  if (result.failure) return result;
  if (!ag) {
    if (!Array.isArray(result.data.buckets)) return null;
    return { plan, quotas: parseGeminiBuckets(result.data.buckets, token) };
  }
  const models = result.data.models;
  if (!models || typeof models !== "object" || Array.isArray(models)) return null;
  const quotas = parseAntigravityModels(models, token);
  // An optional summary can be absent. Never turn a partial response into
  // new windows, log a raw exception, or suppress a typed policy decision.
  if (config.quotaSummaryApiUrl) {
    try {
      const summary = await send(config.quotaSummaryApiUrl, { project });
      if (summary.failure?.accountPolicyDenied) return summary;
      if (summary.failure) console.warn("[Antigravity Usage] Quota summary unavailable:", summary.status ?? "invalid_response");
      else Object.assign(quotas, parseAntigravityQuotaSummary(summary.data));
    } catch {
      signal.throwIfAborted();
      console.warn("[Antigravity Usage] Quota summary unavailable:", "transport");
    }
  }
  return { plan, quotas };
}

async function googleUsage(provider, token, data, proxyOptions, { signal, connectionId, projectId, deferRestriction } = {}) {
  signal?.throwIfAborted();
  if (requiresOfficialAgent(provider)) return { message: "Check usage in the official agent.", code: "official_agent_required" };
  const name = provider === "antigravity" ? "Antigravity" : "Gemini CLI";
  const scope = googleMetadataScope(connectionId, token, provider, proxyOptions, { usage: true });
  if (!scope) return { message: `${name} access token not available.` };
  const original = googleField(data, "projectId", "project_id");
  const project = normalizeCloudCodeProjectId(projectId ?? original);
  if ((projectId != null && !project) || (original != null && (!project || normalizeCloudCodeProjectId(original) !== project))) {
    return { message: `${name} project ID is invalid.` };
  }
  try {
    const result = await shareGoogleLookup(scope, `usage:${project ?? ""}`, signal,
      shared => readUsage(scope, token, project, shared), { isolateResult: true });
    signal?.throwIfAborted();
    // The automatic refresh path first revalidates its registration fence and
    // commits the decision. It must not publish a stale in-memory denial here.
    if (result?.failure?.accountPolicyDenied && !deferRestriction) restrictGoogleCredential(scope, result.failure);
    if (!result || result.failure) return quotaError(name, googleRestriction(scope) ?? result?.failure);
    return result;
  } catch {
    signal?.throwIfAborted();
    return quotaError(name);
  }
}

export function getGeminiUsage(accessToken, providerSpecificData, proxyOptions = null, options) {
  return googleUsage("gemini-cli", accessToken, providerSpecificData, proxyOptions, options);
}

export function getAntigravityUsage(accessToken, providerSpecificData, proxyOptions = null, options) {
  return googleUsage("antigravity", accessToken, providerSpecificData, proxyOptions, options);
}
