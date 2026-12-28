import { KILOCODE_CONFIG, KIMCHI_CONFIG } from "@/lib/oauth/constants/oauth";
import { OLLAMA_USAGE_CONFIG } from "open-sse/config/ollamaUsageConfig.js";
import { buildClineHeaders } from "@/shared/utils/clineAuth";
import { discardProbe } from "@/lib/network/probeResponse.js";
import { AI_PROVIDERS } from "@/shared/constants/providers.js";
import { PROVIDERS, PROVIDER_OAUTH, resolveOllamaLocalHost, resolveXiaomiTokenplanBaseUrl } from "open-sse/config/providers.js";
import { assertValidAwsRegion } from "open-sse/config/awsRegions.js";
import { KITSUNE_API_USER_AGENT, KIMCHI_USER_AGENT, QODER_CLI_USER_AGENT, PUBLIC_API_ORIGINS } from "open-sse/config/clientVersions.js";
import { CLOUD_CODE_API, LOAD_CODE_ASSIST_HEADERS, ANTIGRAVITY_LOAD_CODE_ASSIST_HEADERS,
  LOAD_CODE_ASSIST_METADATA, GEMINI_CLI_CLIENT_METADATA, buildKimiHeaders } from "open-sse/config/appConstants.js";
import { GOOGLE_RPC_HTTP, GOOGLE_RPC_STATUSES } from "open-sse/config/errorConfig.js";
import { QODER_CLIENT_TYPE, QODER_IDE_VERSION, QODER_JOB_TOKEN_EXCHANGE_URL, QODER_USERINFO_URL } from "open-sse/shared/qoder/constants.js";
import { assessGoogleEligibility, googleRpcError } from "open-sse/services/googleEligibility.js";
import { readAntigravityPolicyDenial } from "open-sse/utils/antigravityPolicy.js";
import { classifyProviderAccess } from "open-sse/services/providerAccess.js";
import { validateOpenCodeKey } from "open-sse/services/opencodeValidation.js";
import { classifyClaudeRequestDenial, claudeAccessDetails } from "open-sse/services/claudeAccountPolicy.js";
import { getCodexAccountId } from "open-sse/services/usage/codex.js";
import { validToken } from "open-sse/services/tokenRefresh/grant.js";
import { normalizeProviderNodeBaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import { catalogRows, fetchProbe, httpFailure, inconclusive, readMetadata } from "./probeTransport.js";

const success = () => ({ valid: true, error: null });
const invalidData = () => inconclusive("The provider did not return a valid verification response.");
const bearer = token => ({ Authorization: `Bearer ${token}` });
const json = { "Content-Type": "application/json" };
const hasIdentity = value => [value?.id, value?.userId, value?.user_id, value?.principalId, value?.login,
  value?.username, value?.email].some(id => (typeof id === "string" && id.trim()) || Number.isSafeInteger(id));
const GROK_SPENDING_WARNING = "Connected, but Grok Build credits are exhausted (spending limit). Add credits or upgrade SuperGrok.";
const decimal = value => (typeof value === "number" || (typeof value === "string" && value.trim())) && Number.isFinite(Number(value));

const OAUTH_PROFILES = {
  github: { url: "https://api.github.com/user", headers: { "User-Agent": KITSUNE_API_USER_AGENT, Accept: "application/vnd.github+json" } },
  qoder: { url: QODER_USERINFO_URL, headers: { "User-Agent": QODER_CLI_USER_AGENT } },
  kilocode: { url: `${KILOCODE_CONFIG.apiBaseUrl}/api/profile` },
  "grok-cli": { url: PROVIDERS["grok-cli"].userUrl, headers: PROVIDERS["grok-cli"].headers,
    softFailMessage: { 402: GROK_SPENDING_WARNING } },
};

// A status alone does not prove authentication. In particular, an arbitrary
// HTTP 400 need not have reached authentication at all.
export function classifyOAuthProbeResult(res, config, body) {
  if (!res) return { valid: false, error: "No response", soft: false };
  if (res.status === 402 && config?.softFailMessage?.[402] && body?.code === "personal-team-blocked:spending-limit") {
    return { valid: true, error: GROK_SPENDING_WARNING, soft: true };
  }
  if (res.status !== 200) return { valid: false, error: httpFailure(res.status, true).error, soft: false };
  const valid = !body?.error && body?.success !== false && (hasIdentity(body) || hasIdentity(body?.data) || hasIdentity(body?.user));
  return { valid, error: valid ? null : invalidData().error, soft: false };
}

async function probeCloudCodeAssistAccess(connection, context) {
  const { provider, accessToken, projectId } = connection;
  const antigravity = provider === "antigravity";
  const response = await fetchProbe(CLOUD_CODE_API[provider].loadCodeAssist, {
    method: "POST",
    headers: { ...(antigravity ? ANTIGRAVITY_LOAD_CODE_ASSIST_HEADERS : LOAD_CODE_ASSIST_HEADERS), ...bearer(accessToken) },
    body: JSON.stringify({ metadata: antigravity ? LOAD_CODE_ASSIST_METADATA : GEMINI_CLI_CLIENT_METADATA }),
  }, context);
  const { status } = response;
  if (status !== 200 && status !== 403) {
    discardProbe(response);
    return httpFailure(status, true);
  }
  const body = await readMetadata(response, context.signal);
  const denial = readAntigravityPolicyDenial(body, provider, status);
  if (denial) return { valid: false, error: denial.message, code: denial.code, statusCode: 403,
    ...(denial.requestScoped ? { inconclusive: true } : { providerAccessFailure: denial.policyReason }) };
  if (status === 403) return httpFailure(status, true);
  const rpc = googleRpcError(body);
  if (rpc) {
    const symbolic = GOOGLE_RPC_HTTP.get(rpc.status);
    const numeric = Number.isInteger(rpc.code) && rpc.code >= 400 && rpc.code < 600
      ? rpc.code : GOOGLE_RPC_HTTP.get(GOOGLE_RPC_STATUSES[rpc.code]);
    // Contradictory evidence is not authority to exchange a rotating token.
    if (symbolic && numeric && symbolic !== numeric) return invalidData();
    return httpFailure(symbolic ?? numeric ?? 502, true);
  }
  const decision = assessGoogleEligibility({ provider, status, subscriptionInfo: body, projectId });
  if (decision.eligible && !/^(?:unknown|(?:tier_)?unspecified)$/i.test(decision.tierId)) return success();
  if (decision.httpStatus === 403) return inconclusive("Google Code Assist requires account authorization or verification.", 403);
  return inconclusive("Could not verify the Google Code Assist tier and project.", 503);
}

function codexProbe(connection) {
  const id = getCodexAccountId(connection.providerSpecificData);
  const config = PROVIDERS.codex;
  return {
    url: config.usage.url,
    headers: { ...config.headers, ...(id && { "ChatGPT-Account-ID": id }) },
    accepts(body) {
      if (id && [body?.account_id, body?.chatgpt_account_id, body?.workspace_id].some(value => value != null && value !== id)) return false;
      const limit = body?.rate_limit;
      const windows = [limit?.primary_window, limit?.secondary_window].filter(window => window != null);
      return windows.length > 0 && windows.every(window => {
        const used = window?.used_percent;
        return Number.isFinite(used) && used >= 0 && used <= 100
          && (window.limit_window_seconds == null || [18000, 604800].includes(window.limit_window_seconds));
      });
    },
  };
}

// Use only identity, entitlement, usage, and model metadata endpoints. No
// generation or fallback chat requests, including when a catalog is absent.
function accountProbe(connection, oauth) {
  const { provider, providerSpecificData: data = {} } = connection;
  const config = PROVIDERS[provider];
  const token = oauth ? connection.accessToken : connection.apiKey;
  switch (provider) {
    case "codex": return oauth ? codexProbe(connection) : null;
    case "codebuddy-cn":
    case "codebuddy-intl":
      if (!oauth) {
        // WorkBuddy keys grant access to configuration, not the OAuth user's
        // personal credit packages. Do not synthesize any user or tenant ID.
        return { url: `${PROVIDER_OAUTH[provider].baseUrl}/v3/config`,
          headers: { ...config.headers, "X-API-Key": token },
          accepts: body => body?.code === 0 && !!body.data && typeof body.data === "object" };
      }
      return { url: config.usage.url, headers: { ...config.headers, ...json }, body: "{}",
        accepts: body => body?.code === 0 && !body.data?.Response?.Error && Array.isArray(body.data?.Response?.Data?.Accounts) };
    case "kiro": {
      const headers = { "User-Agent": config.headers["User-Agent"], "X-Amz-User-Agent": config.headers["X-Amz-User-Agent"] };
      if (!oauth || data.authMethod === "external_idp") {
        const params = new URLSearchParams({ origin: "AI_EDITOR" });
        if (oauth && data.profileArn) params.set("profileArn", data.profileArn);
        const region = assertValidAwsRegion((oauth && data.profileArn?.split(":")[3]) || data.region || "us-east-1");
        return { url: `https://q.${region}.amazonaws.com/ListAvailableModels?${params}`,
          headers: { ...headers, TokenType: oauth ? "EXTERNAL_IDP" : "API_KEY" },
          accepts: body => Array.isArray(body.models) && body.models.some(model => typeof model?.modelId === "string" && model.modelId.trim()) };
      }
      const params = new URLSearchParams({ isEmailRequired: "false", origin: "AI_EDITOR", resourceType: "AGENTIC_REQUEST" });
      return { url: `${config.usage.cwHost}${config.usage.limitsPath}?${params}`, headers,
        accepts: body => Array.isArray(body?.usageBreakdownList) };
    }
    case "kimi":
    case "kimi-coding":
      return { url: "https://api.kimi.com/coding/v1/usages", headers: oauth ? buildKimiHeaders(data.deviceId) : {},
        auth: oauth ? bearer(token) : { "x-api-key": token },
        accepts: body => !!body?.usage && typeof body.usage === "object" && !Array.isArray(body.usage) };
    case "gitlab": {
      const base = normalizeProviderNodeBaseUrl(data.baseUrl ?? "https://gitlab.com");
      if (!base) return { invalidUrl: true };
      return { url: `${base}/api/v4/user`, custom: base !== "https://gitlab.com",
        auth: data.authKind === "personal_access_token" ? { "Private-Token": token } : bearer(token) };
    }
    case "cline": return { url: "https://api.cline.bot/api/v1/users/me", auth: buildClineHeaders(token, { Accept: "application/json" }) };
    case "iflow": return { url: `https://iflow.cn/api/oauth/getUserInfo?accessToken=${encodeURIComponent(token)}`, auth: {},
      accepts: body => body?.success === true && validToken(body.data?.apiKey) && !!(body.data.email || body.data.phone) };
    case "kimchi": return { url: KIMCHI_CONFIG.userInfoUrl, headers: { "User-Agent": KIMCHI_USER_AGENT } };
    case "qoder":
      if (oauth) return OAUTH_PROFILES.qoder;
      return { url: QODER_JOB_TOKEN_EXCHANGE_URL, auth: {}, headers: { ...json, "User-Agent": QODER_CLI_USER_AGENT,
        "Cosy-Version": QODER_IDE_VERSION, "Cosy-ClientType": QODER_CLIENT_TYPE },
        body: JSON.stringify({ personal_token: token.startsWith("pt-") ? token : `pt-${token}` }),
        accepts: body => validToken(body?.token) };
    case "perplexity-web": {
      const value = token.replace(/^__Secure-next-auth\.session-token=/, "");
      if (!value || /[;\s]/.test(value)) return null;
      return { url: "https://www.perplexity.ai/api/auth/session", auth: { Cookie: `__Secure-next-auth.session-token=${value}` },
        accepts: body => hasIdentity(body?.user) };
    }
    // Both Perplexity products use the versioned model list. Sonar's legacy
    // unversioned route returns 404, which says nothing about the key.
    case "perplexity": return { url: "https://api.perplexity.ai/v1/models", catalog: true };
    case "openrouter": return { url: "https://openrouter.ai/api/v1/auth/key", accepts: body => typeof body?.data?.label === "string" && !!body.data.label.trim() };
    case "xquik": return { url: AI_PROVIDERS.xquik.searchConfig.validateUrl, auth: { "x-api-key": token },
      accepts: body => decimal(body.credits) || decimal(body.balance) };
    case "cloudflare-ai":
      if (!/^[a-z0-9_-]{1,128}$/i.test(data.accountId || "")) return { invalidUrl: true };
      return { url: `https://api.cloudflare.com/client/v4/accounts/${data.accountId}/ai/models/search`,
        accepts: body => body?.success === true && Array.isArray(body.result) };
    case "azure": {
      const base = normalizeProviderNodeBaseUrl(data.azureEndpoint);
      if (!base) return { invalidUrl: true };
      const params = new URLSearchParams({ "api-version": data.apiVersion || "2024-10-01-preview" });
      return { url: `${base}/openai/models?${params}`, custom: true, auth: { "api-key": token }, catalog: true };
    }
    case "vercel-ai-gateway": return { url: config.usage.url, accepts: body => decimal(body.balance) && decimal(body.total_used) };
    case "ollama": return { url: OLLAMA_USAGE_CONFIG.balanceUrl,
      accepts: body => decimal(body.included?.allowance_usd) || decimal(body.included?.balance_usd)
        || decimal(body.included?.weekly?.remaining_percent) || decimal(body.included?.session?.remaining_percent)
        || decimal(body.purchased?.balance_usd) };
    case "ollama-local": {
      const base = normalizeProviderNodeBaseUrl(resolveOllamaLocalHost(connection));
      if (!base) return { invalidUrl: true };
      return { url: `${base}/api/tags`, custom: true, catalog: true, auth: token ? bearer(token) : {} };
    }
    case "selfhosted-embedding":
    case "selfhosted-tts":
    case "selfhosted-stt": {
      const entry = AI_PROVIDERS[provider];
      // Only standard OpenAI audio paths imply a sibling model catalog.
      // Never send a transcription/synthesis request just to test a key.
      const stt = provider === "selfhosted-stt";
      const tts = provider === "selfhosted-tts";
      const base = normalizeProviderNodeBaseUrl(data.baseUrl || entry.sttConfig?.baseUrl || entry.ttsConfig?.baseUrl,
        tts ? "/audio/speech" : stt ? "" : "/embeddings");
      if (!base) return { invalidUrl: true };
      if (stt && !base.endsWith("/audio/transcriptions")) return null;
      const root = stt ? base.slice(0, -"/audio/transcriptions".length) : tts && !base.endsWith("/v1") ? `${base}/v1` : base;
      return { url: `${root}/models`, catalog: true, custom: true };
    }
    case "xiaomi-tokenplan": return { url: `${resolveXiaomiTokenplanBaseUrl(connection)}/models`, catalog: true };
    // A public catalog cannot verify a saved key.
    case "grok-web": return null;
  }
  if (oauth && Object.hasOwn(OAUTH_PROFILES, provider)) return OAUTH_PROFILES[provider];
  if (!config || (oauth && provider !== "claude")) return null;
  const fetcher = config.modelsFetcher;
  const suffix = /\/(?:chat\/completions|messages|chatbot)$/;
  const url = fetcher?.url || config.validateUrl || (suffix.test(config.baseUrl) ? config.baseUrl.replace(suffix, "/models") : null);
  if (!url) return null;
  const profile = oauth ? fetcher?.authProfiles?.oauth : null;
  const authHeader = profile?.authHeader || fetcher?.authHeader || config.authHeader || config.auth?.header || config.auth?.apiKey?.header;
  const auth = !authHeader || authHeader.toLowerCase() === "authorization" ? bearer(token) : { [authHeader]: token };
  const headers = { ...fetcher?.headers, ...profile?.headers };
  if (!oauth && new URL(url).origin === PUBLIC_API_ORIGINS[provider]) headers["User-Agent"] = KITSUNE_API_USER_AGENT;
  return { url, headers, auth, catalog: true };
}

export async function checkAccount(connection, context, oauth) {
  const { provider, accessToken, apiKey } = connection;
  if (provider === "opencode-go" || provider === "opencode-zen") {
    if (oauth) return inconclusive("OpenCode verification requires an API key.", 400);
    const result = await validateOpenCodeKey(provider, apiKey,
      (url, init) => fetchProbe(url, init, { ...context, signal: init.signal }), { signal: context.signal });
    // The read actually ran, but cannot release inference backoff or establish
    // availability. Keep this write veto separate from a skipped check.
    if (result.valid && (result.code || connection.backoffLevel > 0)) return { ...result, skipHealth: true };
    return result;
  }
  if (oauth && (provider === "gemini-cli" || provider === "antigravity")) {
    return probeCloudCodeAssistAccess(connection, context);
  }
  const spec = accountProbe(connection, oauth);
  if (!spec) return { ...inconclusive("Read-only credential verification is not supported for this provider.", 400), code: "probe_unsupported" };
  if (spec.invalidUrl) return inconclusive(PROVIDER_NODE_URL_ERROR, 400);
  const headers = { Accept: "application/json", ...spec.headers, ...(spec.auth ?? bearer(oauth ? accessToken : apiKey)) };
  const response = await fetchProbe(spec.url, { headers, ...(spec.body && { method: "POST", body: spec.body }) }, context, spec.custom);
  const status = response.status;
  if (![200, 401, 403].includes(status) && !(status === 402 && spec.softFailMessage)) {
    discardProbe(response);
    return httpFailure(status, oauth);
  }
  const body = await readMetadata(response, context.signal, spec.catalog);
  if (oauth && provider === "claude") {
    const reason = classifyClaudeRequestDenial(status, body);
    if (reason) return { valid: false, error: claudeAccessDetails(reason).message, statusCode: status, claudeAccessFailure: reason };
  }
  const denied = classifyProviderAccess(provider, status, body);
  if (denied) return { valid: false, error: denied.message, code: denied.code, statusCode: denied.status,
    ...(denied.requestScoped ? { inconclusive: true } : { providerAccessFailure: denied.providerAccessFailure }) };
  if (!spec.catalog && !spec.accepts) {
    const result = classifyOAuthProbeResult(response, spec, body);
    if (result.valid) return { valid: true, error: result.error };
    return status === 200 ? invalidData() : httpFailure(status, oauth);
  }
  if (status !== 200) return httpFailure(status, oauth);
  if (!body || body.error || body.type === "error" || body.success === false || Number(body.code) >= 400 || Number(body.status) >= 400) return invalidData();
  if (spec.catalog) return catalogRows(body) ? { ...success(), verification: "catalog" } : invalidData();
  return spec.accepts(body) ? success() : invalidData();
}
