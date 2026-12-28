import { requiresOfficialAgent, officialAgentResponse } from "open-sse/services/antigravityAccess.js";
import {
  catalogAllowed, catalogDenial, catalogProvider, claudeCatalogDecision, inspectCatalogPage, inspectCatalogResponse, rejectCatalogAccess,
} from "open-sse/services/catalogAccess.js";
import { providerAccessDetails } from "open-sse/services/providerAccess.js";
import { selectCatalogAccount } from "@/sse/services/catalogAccount.js";
import { NextResponse } from "next/server";
import { invalidateModelsResponse } from "@/lib/modelsResponseCache.js";
import { getProviderConnectionById } from "@/models";
import { isOpenAICompatibleProvider, isAnthropicCompatibleProvider } from "@/shared/constants/providers";
import { hasValidCliToken, isAuthenticated } from "@/dashboardGuard";

async function requireAuth(request) {
  if (await hasValidCliToken(request) || await isAuthenticated(request)) return true;
  return false;
}
import { GEMINI_CONFIG } from "@/lib/oauth/constants/oauth";
import { refreshGoogleToken, refreshCodexToken, updateProviderCredentials } from "@/sse/services/tokenRefresh";
import { resolveOllamaLocalHost } from "open-sse/config/providers.js";
import { getModelsByProviderId, filterAdvertisedModels } from "open-sse/config/providerModels.js";
import { resolveKiroModels } from "open-sse/services/kiroModels.js";
import { resolveKimchiModels } from "open-sse/services/kimchiModels.js";
import { resolveClineModels, resolveClinepassModels } from "open-sse/services/clinepassModels.js";
import { resolveQoderModels } from "open-sse/services/qoderModels.js";
import { resolveGrokCliModels } from "open-sse/services/grokCliModels.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { proxyAwareFetch } from "open-sse/utils/proxyFetch.js";
import { normalizeProviderNodeBaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import { readCatalogPage, waitForCatalogHeaders } from "@/shared/utils/catalogRequest.js";
import { resolveCursorModels } from "open-sse/services/cursorModels.js";
import { resolveGoogleOAuthModels } from "open-sse/services/googleOAuthModels.js";
import { resolveCodexModels } from "open-sse/services/codexModels.js";
import { deriveModelsUrl, fetchProviderLiveModels, invalidateApiKeyCatalog, normalizeLiveModel, withListedContext } from "@/shared/utils/providerLiveModels";
import {
  VSCODE_VERSION,
  COPILOT_CHAT_VERSION,
  COPILOT_USER_AGENT,
  COPILOT_API_VERSION,
  KITSUNE_API_USER_AGENT,
  PUBLIC_API_ORIGINS,
} from "open-sse/config/clientVersions.js";

const SAVED_CATALOG_TIMEOUT_MS = 10000;

const parseOpenAIStyleModels = data => Array.isArray(data) ? data : data?.data ?? data?.models ?? data?.results;

function validCatalogRow(row) {
  if (typeof row === "string") return Boolean(row.trim());
  const id = row?.id ?? row?.name;
  return typeof id === "string" && Boolean(id.trim());
}

function listedModel(row) {
  if (typeof row === "string") return { id: row, name: row };
  return row.id == null ? { ...row, id: row.name } : row;
}

function catalogRefusal({ status, code, message }) {
  return NextResponse.json({ error: message, code }, { status, headers: { "x-should-retry": "false", "Cache-Control": "no-store" } });
}

function unavailable(connection) {
  const provider = catalogProvider(connection.provider);
  if (requiresOfficialAgent(provider)) return officialAgentResponse();
  const saved = providerAccessDetails(connection.providerAccessFailure, provider)
    || (provider === "claude" && claudeCatalogDecision(connection.claudeAccessFailure));
  if (saved) return catalogRefusal(saved);
  if (connection.testStatus === "needs_reauth") return catalogRefusal(providerAccessDetails("credential_reauthentication", provider));
  if (connection.testStatus === "restricted") return catalogRefusal({
    status: 403, code: "upstream_account_restricted", message: "The upstream account is restricted.",
  });
  return catalogRefusal({ status: 409, code: "catalog_account_unavailable", message: "The selected connection changed or is unavailable." });
}

async function fetchSavedCatalog(url, options, proxyOptions, callerSignal, publisher) {
  const deadline = new AbortController();
  const signal = callerSignal ? AbortSignal.any([callerSignal, deadline.signal]) : deadline.signal;
  const timer = setTimeout(() => deadline.abort(), SAVED_CATALOG_TIMEOUT_MS);
  let response;
  try {
    signal.throwIfAborted();
    response = await waitForCatalogHeaders(proxyAwareFetch(url, {
      ...options, redirect: "error", cache: "no-store", signal,
    }, proxyOptions), signal);
    // Only a fixed publisher endpoint can establish durable account policy.
    if (publisher) await inspectCatalogResponse(publisher, response, signal);
    if (!response.ok) {
      if (!publisher) void response.body?.cancel().catch(() => {});
      const status = response.status >= 400 ? response.status : 502;
      return { error: `Failed to fetch models: ${status}`, status };
    }
    const data = await readCatalogPage(response, signal, undefined, undefined,
      publisher ? page => inspectCatalogPage(publisher, page) : undefined);
    signal.throwIfAborted();
    const rows = parseOpenAIStyleModels(data);
    if (!Array.isArray(rows) || !rows.every(validCatalogRow)) {
      return { error: "Invalid provider catalog response", status: 502 };
    }
    return { data, rows };
  } catch (error) {
    callerSignal?.throwIfAborted();
    if (deadline.signal.aborted) return { error: "Provider catalog request timed out", status: 504 };
    if (!response || catalogDenial(error)) throw error;
    return { error: "Invalid provider catalog response", status: 502 };
  } finally {
    clearTimeout(timer);
  }
}

const createOpenAIModelsConfig = (url) => ({
  url,
  method: "GET",
  headers: { "Content-Type": "application/json" },
  authHeader: "Authorization",
  authPrefix: "Bearer ",
  parseResponse: parseOpenAIStyleModels
});

const createNativeApiModelsConfig = (provider, useCache = false) => ({
  customResolver: async (connection, proxyOptions, signal, account) => {
    const proof = connection.apiKey || (provider === "kimi" && connection.accessToken);
    if (!proof) return { error: "No valid API key found", status: 401 };
    let models;
    try {
      models = await fetchProviderLiveModels(provider, proof, {
        ...account.options, connection, useCache, proxyOptions, signal, allowEmptyCatalog: true, throwHttpErrors: true,
      });
    } catch (error) {
      signal?.throwIfAborted();
      if (catalogDenial(error)) throw error;
      if (Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599) {
        return { error: `Failed to fetch native model catalog (${error.status})`, status: error.status };
      }
      throw error;
    }
    if (!models) return { error: "Failed to fetch native model catalog", status: 502 };
    return { models };
  },
});

const getStaticProviderModels = (providerId) =>
  getModelsByProviderId(providerId).map((model) => ({
    ...model,
    id: model.id,
    name: model.name || model.id,
  }));

const googleModelsResolver = provider => async (connection, proxyOptions, signal, account) => {
  if (!connection.accessToken) return provider === "antigravity"
    ? { models: getStaticProviderModels(provider), warning: "Live Google model catalog unavailable; using configured model suggestions." }
    : { error: "No valid token found", status: 401 };
  const onUnauthorized = provider === "gemini-cli" && connection.refreshToken && account.canRefresh ? async refreshSignal => {
    const refreshed = await refreshGoogleToken(connection.refreshToken, GEMINI_CONFIG.clientId, GEMINI_CONFIG.clientSecret, proxyOptions, refreshSignal);
    return account.commit(refreshed, refreshSignal, updateProviderCredentials);
  } : undefined;
  const result = await resolveGoogleOAuthModels(provider, connection, { ...account.options, proxyOptions, signal, forceRefresh: true, onUnauthorized });
  if (result?.accountPolicyDenied) rejectCatalogAccess(providerAccessDetails(result.policyReason, provider));
  if (result?.models?.length || result?.complete === true) return result;
  return { models: getStaticProviderModels(provider), warning: "Live Google model catalog unavailable; using configured model suggestions." };
};

function clineCatalog(resolve) {
  return {
    customResolver: async (connection, proxyOptions, signal, account) => {
      if (!connection.apiKey && !connection.accessToken) return { error: "No valid token found", status: 401 };
      const result = await resolve(connection, { ...account.options, proxyOptions, signal });
      return result || { error: "Failed to fetch the Cline model catalog", status: 502 };
    },
  };
}

// Provider models endpoints configuration
const PROVIDER_MODELS_CONFIG = {
  kimi: createNativeApiModelsConfig("kimi"),
  cline: clineCatalog(resolveClineModels),
  clinepass: clineCatalog(resolveClinepassModels),
  claude: {
    customResolver: async (connection, proxyOptions, signal, account) => {
      // Match execution's credential priority and the publisher's separate
      // API-key/OAuth models.list profiles. Never use an OAuth proof as an API key.
      const token = connection.apiKey || connection.accessToken;
      if (!token) return { error: "No valid token found", status: 401 };
      const models = await fetchProviderLiveModels("claude", token, {
        ...account.options, connection,
        authProfile: connection.apiKey ? undefined : "oauth",
        useCache: false,
        proxyOptions,
        signal,
      });
      // A failed or incomplete live catalog must not look like a successful
      // credential check or silently advertise a partially fetched model list.
      if (!models) return { error: "Failed to fetch complete Claude model catalog", status: 502 };
      return { models };
    },
  },
  gemini: createNativeApiModelsConfig("gemini"),
  codex: {
    customResolver: async (connection, proxyOptions, signal, account) => {
      if (!connection.accessToken) return { error: "No valid token found", status: 401 };
      const onUnauthorized = connection.refreshToken && account.canRefresh ? async refreshSignal => {
        const refreshed = await refreshCodexToken(connection.refreshToken, proxyOptions, refreshSignal);
        return account.commit(refreshed, refreshSignal, updateProviderCredentials);
      } : undefined;
      const result = await resolveCodexModels(connection, { ...account.options, proxyOptions, signal, forceRefresh: true, onUnauthorized });
      return result || { models: [], warning: "Live Codex model catalog unavailable." };
    },
  },
  antigravity: {
    customResolver: googleModelsResolver("antigravity")
  },
  github: {
    url: "https://api.githubcopilot.com/models",
    method: "GET",
    headers: {
      "Content-Type": "application/json",
      "Copilot-Integration-Id": "vscode-chat",
      "editor-version": `vscode/${VSCODE_VERSION}`,
      "editor-plugin-version": `copilot-chat/${COPILOT_CHAT_VERSION}`,
      "user-agent": COPILOT_USER_AGENT,
      "x-github-api-version": COPILOT_API_VERSION
    },
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    parseResponse: (data) => {
      if (!Array.isArray(data?.data)) return null;
      // Filter out embeddings, non-chat models, and disabled models
      return data.data
        .filter(m => m.capabilities?.type === "chat")
        .filter(m => m.policy?.state !== "disabled") // Only return explicitly enabled models
        .map(m => ({
          id: m.id,
          name: m.name || m.id,
          version: m.version,
          capabilities: m.capabilities,
          isDefault: m.model_picker_enabled === true
        }));
    }
  },
  openai: createOpenAIModelsConfig("https://api.openai.com/v1/models"),
  openrouter: createOpenAIModelsConfig("https://openrouter.ai/api/v1/models"),
  anthropic: createNativeApiModelsConfig("anthropic"),

  alicode: {
    url: "https://coding.dashscope.aliyuncs.com/v1/models",
    method: "GET",
    headers: { "Content-Type": "application/json" },
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    parseResponse: (data) => data.data
  },
  "alicode-intl": {
    url: "https://coding-intl.dashscope.aliyuncs.com/v1/models",
    method: "GET",
    headers: { "Content-Type": "application/json" },
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    parseResponse: (data) => data.data
  },
  "alims-intl": {
    url: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models",
    method: "GET",
    headers: { "Content-Type": "application/json" },
    authHeader: "Authorization",
    authPrefix: "Bearer ",
    parseResponse: (data) => data.data
  },
  "volcengine-ark": createOpenAIModelsConfig("https://ark.cn-beijing.volces.com/api/coding/v3/models"),
  byteplus: createOpenAIModelsConfig("https://ark.ap-southeast.bytepluses.com/api/coding/v3/models"),

  // OpenAI-compatible API key providers
  deepseek: createOpenAIModelsConfig("https://api.deepseek.com/models"),
  groq: createOpenAIModelsConfig("https://api.groq.com/openai/v1/models"),
  xai: createOpenAIModelsConfig("https://api.x.ai/v1/models"),
  mistral: createNativeApiModelsConfig("mistral"),
  perplexity: createOpenAIModelsConfig("https://api.perplexity.ai/v1/models"),
  "perplexity-agent": createOpenAIModelsConfig("https://api.perplexity.ai/v1/models"),
  together: createOpenAIModelsConfig("https://api.together.xyz/v1/models"),
  fireworks: createOpenAIModelsConfig("https://api.fireworks.ai/inference/v1/models"),
  cerebras: createOpenAIModelsConfig("https://api.cerebras.ai/v1/models"),
  cohere: createOpenAIModelsConfig("https://api.cohere.ai/v1/models"),
  nebius: createOpenAIModelsConfig("https://api.studio.nebius.ai/v1/models"),
  siliconflow: createOpenAIModelsConfig("https://api.siliconflow.com/v1/models"),
  hyperbolic: createOpenAIModelsConfig("https://api.hyperbolic.xyz/v1/models"),
  paraloncloud: createOpenAIModelsConfig("https://paraloncloud.com/v1/models"),
  ollama: createOpenAIModelsConfig("https://ollama.com/api/tags"),
  // ollama-local: url resolved dynamically below via providerSpecificData.baseUrl
  nanobanana: createOpenAIModelsConfig("https://api.nanobananaapi.ai/v1/models"),
  chutes: createOpenAIModelsConfig("https://llm.chutes.ai/v1/models"),
  nvidia: createOpenAIModelsConfig("https://integrate.api.nvidia.com/v1/models"),
  // AssemblyAI's transcript list contains private jobs, not a model catalog.
  assemblyai: { customResolver: () => ({ models: getStaticProviderModels("assemblyai") }) },
  "vercel-ai-gateway": createOpenAIModelsConfig("https://ai-gateway.vercel.sh/v1/models"),
  kimchi: {
    customResolver: async (connection, proxyOptions, signal, account) => {
      const result = await resolveKimchiModels(connection, {
        ...account.options, forceRefresh: true, log: console, proxyOptions, signal,
      });
      if (result) return { models: result.models };
      return {
        models: getStaticProviderModels("kimchi"),
        warning: "Kimchi returned no live models; falling back to static catalog.",
      };
    }
  },
  cursor: {
    customResolver: async (connection, proxyOptions, signal) => {
      const result = await resolveCursorModels({
        id: connection.id,
        accessToken: connection.accessToken,
        providerSpecificData: connection.providerSpecificData || {},
      }, { forceRefresh: true, log: console, proxyOptions, signal });
      if (result?.models?.length) return { models: result.models };
      return {
        models: getStaticProviderModels("cursor"),
        warning: "Cursor returned no live models; falling back to static catalog.",
      };
    },
  },

  // Custom resolvers (non-OpenAI-shaped APIs / token-refresh flows)
  kiro: {
    customResolver: async (connection, proxyOptions, signal, account, refresh) => {
      let warning;
      try {
        // Kiro updates its local proof after a successful retry. Keep the
        // selected registration and its health-write fence immutable.
        const result = await resolveKiroModels({ ...connection }, {
          ...account.options, log: console, proxyOptions, signal, forceRefresh: refresh, allowRefresh: account.canRefresh,
          onCredentialsRefreshed: async refreshed => !!await account.commit(refreshed, signal, updateProviderCredentials),
        });
        if (result?.models?.length) {
          return {
            models: result.models.map((m) => ({
              id: m.id,
              name: m.name,
              upstreamModelId: m.upstreamModelId,
              contextLength: m.contextLength,
              maxInputTokens: m.maxInputTokens,
              maxOutputTokens: m.maxOutputTokens,
              rateMultiplier: m.rateMultiplier,
              capabilities: m.capabilities,
              description: m.description
            }))
          };
        }
        warning = "Kiro returned no models; falling back to static catalog.";
      } catch (error) {
        signal?.throwIfAborted();
        if (catalogDenial(error) || error.message?.includes("strictProxy=true")) throw error;
        warning = "Failed to fetch Kiro models.";
      }
      return { models: [], warning };
    }
  },
  qoder: {
    customResolver: async (connection, proxyOptions, signal) => {
      const credentials = {
        id: connection.id,
        accessToken: connection.accessToken,
        apiKey: connection.apiKey,
        refreshToken: connection.refreshToken,
        email: connection.email,
        displayName: connection.displayName,
        providerSpecificData: connection.providerSpecificData || {},
      };
      let warning;
      try {
        const result = await resolveQoderModels(credentials, { forceRefresh: true, proxyOptions, signal });
        if (result?.models?.length) {
          return {
            models: filterAdvertisedModels("qoder", result.models).map((m) => ({
              // Use the canonical "qoder/<key>" id so the dashboard
              // surfaces the same identifier the chat router expects.
              id: `qoder/${m.id}`,
              name: m.name,
              deprecated: m.deprecated,
              contextLength: m.contextLength,
              maxInputTokens: m.maxInputTokens,
              isVL: m.isVL,
              isReasoning: m.isReasoning,
              maxOutputTokens: m.maxOutputTokens,
              description: m.description,
            })),
          };
        }
        warning = "Qoder returned no models; falling back to static catalog.";
      } catch (error) {
        signal?.throwIfAborted();
        if (error.message?.includes("strictProxy=true")) throw error;
        warning = "Failed to fetch Qoder models.";
      }
      return { models: [], warning };
    },
  },
  zed: {
    // Zed serves a rotating hosted catalog; resolve it live through the LLM
    // token exchange so combos can pick current models (9router #4244).
    customResolver: async (connection, proxyOptions, signal, account) => {
      if (!connection.accessToken) {
        return { error: "No valid token found", status: 401 };
      }
      try {
        const { resolveZedModels } = await import("open-sse/shared/zedAuth.js");
        if (!await account.isCurrent(signal)) return { error: "Connection unavailable", status: 409 };
        const entry = await resolveZedModels({
          accessToken: connection.accessToken,
          apiKey: connection.apiKey,
          userId: connection.providerSpecificData?.userId,
          providerSpecificData: connection.providerSpecificData || {},
        }, { forceRefresh: true, proxyOptions });
        if (entry?.models?.length) return { models: entry.models };
        return { error: "Zed returned no models", status: 502 };
      } catch (error) {
        if (error.message?.includes("strictProxy=true")) throw error;
        signal?.throwIfAborted();
        return { error: "Failed to fetch Zed models.", status: 500 };
      }
    },
  },
  "gemini-cli": {
    customResolver: googleModelsResolver("gemini-cli")
  },
  "grok-cli": {
    customResolver: async (connection, proxyOptions, signal, account) => {
      const result = await resolveGrokCliModels({
        ...connection,
        connectionId: connection.id,
      }, {
        ...account.options, log: console, proxyOptions, signal, allowRefresh: account.canRefresh,
        onCredentialsRefreshed: async refreshed => !!await account.commit(refreshed, signal, updateProviderCredentials),
      });
      if (result.models.length || result.complete === true) return result;
      return {
        models: getStaticProviderModels("grok-cli"),
        warning: result.warning || "Grok CLI returned no live models; using static catalog.",
      };
    },
  },
  "ollama-local": {
    customResolver: async (connection, proxyOptions, signal) => {
      const url = `${resolveOllamaLocalHost(connection)}/api/tags`;
      const result = await fetchSavedCatalog(url, {
        method: "GET", headers: { "Content-Type": "application/json" },
      }, proxyOptions, signal);
      return result.error ? result : { models: result.rows };
    }
  }
};

/**
 * GET /api/providers/[id]/models - Get models list from provider
 */
export async function GET(request, { params }) {
  const refresh = request.nextUrl?.searchParams?.get("refresh") === "1";
  if (!(await requireAuth(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  let account;
  try {
    request.signal?.throwIfAborted();
    const { id } = await params;
    const connection = await getProviderConnectionById(id);
    request.signal?.throwIfAborted();
    if (!connection) {
      return NextResponse.json({ error: "Connection not found" }, { status: 404 });
    }
    const provider = catalogProvider(connection.provider);
    if (!catalogAllowed(connection, provider)) return unavailable(connection);
    account = selectCatalogAccount(connection, { read: getProviderConnectionById });
    const proxyOptions = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
    if (!await account.isCurrent(request.signal)) return unavailable(connection);

    const anthropicCompatible = isAnthropicCompatibleProvider(provider);
    if (anthropicCompatible || isOpenAICompatibleProvider(provider)) {
      const baseUrl = normalizeProviderNodeBaseUrl(connection.providerSpecificData?.baseUrl, anthropicCompatible ? "/messages" : "");
      if (!baseUrl) {
        return NextResponse.json({ error: PROVIDER_NODE_URL_ERROR }, { status: 400 });
      }
      const result = await fetchSavedCatalog(`${baseUrl}/models`, {
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${connection.apiKey}`,
          ...(anthropicCompatible ? { "x-api-key": connection.apiKey, "anthropic-version": "2023-06-01" } : {}),
        },
      }, proxyOptions, request.signal);
      if (!await account.isCurrent(request.signal)) return unavailable(connection);
      if (result.error) return NextResponse.json({ error: result.error }, { status: result.status });
      request.signal?.throwIfAborted();
      const models = result.rows.map(row => {
        const model = listedModel(row);
        return withListedContext(connection.provider, { ...model, name: model.name || model.label || model.id });
      });

      return NextResponse.json({
        provider: connection.provider,
        connectionId: connection.id,
        models
      });
    }

    // Registry-backed discovery, including TokenRouter, must distinguish a
    // successful empty list from HTTP/auth failures and unsupported providers.
    const config = Object.hasOwn(PROVIDER_MODELS_CONFIG, provider) ? PROVIDER_MODELS_CONFIG[provider]
      : deriveModelsUrl(provider) ? createNativeApiModelsConfig(provider, !refresh) : null;
    if (!config) {
      return NextResponse.json(
        { error: `Provider ${connection.provider} does not support models listing` },
        { status: 400 }
      );
    }

    // Config-driven custom resolver path (OAuth refresh, non-OpenAI shape, etc.)
    if (typeof config.customResolver === "function") {
      const result = await config.customResolver(connection, proxyOptions, request.signal, account, refresh);
      if (!await account.isCurrent(request.signal)) return unavailable(connection);
      if (result.error) {
        return NextResponse.json({ error: result.error }, { status: result.status || 500 });
      }
      if (refresh && !result.warning) {
        await invalidateModelsResponse();
        if (!await account.isCurrent(request.signal)) return unavailable(connection);
      }
      return NextResponse.json({
        provider: connection.provider,
        connectionId: connection.id,
        models: filterAdvertisedModels(provider, result.models),
        ...(result.warning ? { warning: result.warning } : {})
      });
    }

    const token = provider === "github"
      ? connection.providerSpecificData?.copilotToken || connection.accessToken || connection.apiKey
      : connection.apiKey || connection.accessToken;
    if (!token) {
      return NextResponse.json({ error: "No valid token found" }, { status: 401 });
    }

    const headers = { ...config.headers };
    if (config.authHeader) {
      headers[config.authHeader] = (config.authPrefix || "") + token;
    }
    if (connection.apiKey && token === connection.apiKey && new URL(config.url).origin === PUBLIC_API_ORIGINS[provider]) {
      headers["User-Agent"] = KITSUNE_API_USER_AGENT;
    }

    // Make request
    const fetchOptions = {
      method: config.method,
      headers
    };

    if (config.body && config.method === "POST") {
      fetchOptions.body = JSON.stringify(config.body);
    }

    const result = await fetchSavedCatalog(config.url, fetchOptions, proxyOptions, request.signal, provider);
    if (!await account.isCurrent(request.signal)) return unavailable(connection);
    if (result.error) return NextResponse.json({ error: result.error }, { status: result.status });
    request.signal?.throwIfAborted();
    const rows = config.parseResponse(result.data);
    if (!Array.isArray(rows)) {
      return NextResponse.json({ error: "Invalid provider catalog response" }, { status: 502 });
    }
    const models = rows.map(row => normalizeLiveModel(provider, listedModel(row))).filter(Boolean);

    if (refresh && connection.apiKey && token === connection.apiKey) {
      // Legacy adapters parse their own wire format. Let public discovery
      // rebuild with its own parser instead of publishing raw dashboard rows.
      invalidateApiKeyCatalog(provider, connection.apiKey);
      await invalidateModelsResponse();
      if (!await account.isCurrent(request.signal)) return unavailable(connection);
    }
    return NextResponse.json({
      provider: connection.provider,
      connectionId: connection.id,
      models: filterAdvertisedModels(provider, models)
    });
  } catch (error) {
    if (account && requiresOfficialAgent(account.provider)) return officialAgentResponse();
    const decision = catalogDenial(error);
    if (decision && account) {
      if (request.signal?.aborted) return new Response(null, { status: 499 });
      try {
        await account.record(decision, request.signal);
      } catch {
        if (request.signal?.aborted) return new Response(null, { status: 499 });
        return catalogRefusal({ status: 503, code: "catalog_account_unavailable", message: "Unable to verify the selected connection." });
      }
      if (requiresOfficialAgent(account.provider)) return officialAgentResponse();
      return catalogRefusal(decision);
    }
    const proxyRejected = error.message?.includes("strictProxy=true");
    const message = proxyRejected ? "Configured account proxy unavailable (strictProxy=true)" : "Failed to fetch models";
    console.log("Error fetching provider models:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
