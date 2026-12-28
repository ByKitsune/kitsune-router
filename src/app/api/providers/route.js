import { NextResponse } from "next/server";
import {
  getProviderConnections,
  createProviderConnection,
  getProviderNodeById,
  getProviderNodes,
  getProxyPoolById,
} from "@/models";
import { APIKEY_PROVIDERS } from "@/shared/constants/config";
import { AI_PROVIDERS, FREE_TIER_PROVIDERS, WEB_COOKIE_PROVIDERS, isOpenAICompatibleProvider, isAnthropicCompatibleProvider, isCustomEmbeddingProvider } from "@/shared/constants/providers";
import { normalizeProviderId, normalizeProviderSpecificData } from "@/lib/providerNormalization";
import { hasValidCliToken, isAuthenticated } from "@/dashboardGuard";
import { sanitizeProviderResponse } from "@/shared/utils/sanitizeProviderResponse";
import { publicNode } from "../provider-nodes/nodeInput.js";

export const dynamic = "force-dynamic";

async function requireAuth(request) {
  if (await hasValidCliToken(request) || await isAuthenticated(request)) return true;
  return false;
}

function normalizeProxyConfig(body = {}) {
  const enabled = body?.connectionProxyEnabled === true;
  const url = typeof body?.connectionProxyUrl === "string" ? body.connectionProxyUrl.trim() : "";
  const noProxy = typeof body?.connectionNoProxy === "string" ? body.connectionNoProxy.trim() : "";

  if (enabled && !url) {
    return { error: "Connection proxy URL is required when connection proxy is enabled" };
  }

  return {
    connectionProxyEnabled: enabled,
    connectionProxyUrl: url,
    connectionNoProxy: noProxy,
  };
}

async function normalizeProxyPoolId(proxyPoolId) {
  if (proxyPoolId === undefined || proxyPoolId === null || proxyPoolId === "" || proxyPoolId === "__none__") {
    return { proxyPoolId: null };
  }

  const normalizedId = String(proxyPoolId).trim();
  if (!normalizedId) {
    return { proxyPoolId: null };
  }

  const proxyPool = await getProxyPoolById(normalizedId);
  if (!proxyPool) {
    return { error: "Proxy pool not found" };
  }

  return { proxyPoolId: normalizedId };
}

// GET /api/providers - List all connections
export async function GET(request) {
  if (!(await requireAuth(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const connections = await getProviderConnections();

    // Build nodeNameMap for compatible providers (id → name)
    let nodeNameMap = {};
    try {
      const nodes = await getProviderNodes();
      for (const node of nodes) {
        if (node.id && node.name) nodeNameMap[node.id] = node.name;
      }
    } catch { }

    // Hide sensitive fields, enrich name for compatible providers
    const safeConnections = connections.map(c => {
      const isCompatible = isOpenAICompatibleProvider(c.provider) || isAnthropicCompatibleProvider(c.provider);
      const name = isCompatible
        ? (c.name || nodeNameMap[c.provider] || c.providerSpecificData?.nodeName || c.provider)
        : c.name;
      return sanitizeProviderResponse({
        ...c,
        name,
      });
    });

    return NextResponse.json({ connections: safeConnections });
  } catch (error) {
    console.log("Error fetching providers:", error);
    return NextResponse.json({ error: "Failed to fetch providers" }, { status: 500 });
  }
}

// POST /api/providers - Create new connection (API Key only, OAuth via separate flow)
export async function POST(request) {
  if (!(await requireAuth(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.hasOwn(body, "pausedUntil")) {
      return NextResponse.json({ error: "Use an existing connection to schedule or clear a pause" }, { status: 400 });
    }
    if (Object.hasOwn(body, "quotaCaps")) {
      return NextResponse.json({ error: "Set quota caps on an existing Claude or Codex OAuth account" }, { status: 400 });
    }
    if (typeof body.provider !== "string" || (body.id !== undefined && (typeof body.id !== "string" || !body.id.trim()))
      || (body.isActive !== undefined && typeof body.isActive !== "boolean")
      || (body.connectionProxyEnabled !== undefined && typeof body.connectionProxyEnabled !== "boolean")
      || (body.providerSpecificData != null && (typeof body.providerSpecificData !== "object" || Array.isArray(body.providerSpecificData)))
      || (body.testStatus !== undefined && !["active", "unknown"].includes(body.testStatus))) {
      return NextResponse.json({ error: "Invalid connection" }, { status: 400 });
    }
    const provider = normalizeProviderId(body.provider);
    const { apiKey, name, displayName, priority, globalPriority, defaultModel, testStatus } = body;
    const proxyConfig = normalizeProxyConfig(body);
    if (proxyConfig.error) {
      return NextResponse.json({ error: proxyConfig.error }, { status: 400 });
    }

    // Validation
    const isWebCookieProvider = !!WEB_COOKIE_PROVIDERS[provider];
    // Dual-auth providers (e.g. codebuddy-cn, xai) live under category "oauth" but also
    // accept an API key via authModes — they aren't in APIKEY_PROVIDERS, so allow them here.
    const supportsApiKeyMode = !!AI_PROVIDERS[provider]?.authModes?.includes("apikey");
    const isValidProvider = APIKEY_PROVIDERS[provider] ||
      FREE_TIER_PROVIDERS[provider] ||
      supportsApiKeyMode ||
      isWebCookieProvider ||
      isOpenAICompatibleProvider(provider) ||
      isAnthropicCompatibleProvider(provider) ||
      isCustomEmbeddingProvider(provider);

    if (!provider || !isValidProvider) {
      return NextResponse.json({ error: "Invalid provider" }, { status: 400 });
    }
    if ((apiKey != null && typeof apiKey !== "string") || (!apiKey?.trim() && provider !== "ollama-local")) {
      return NextResponse.json({ error: `${isWebCookieProvider ? "Cookie value" : "API Key"} is required` }, { status: 400 });
    }
    const connectionName = name || displayName || AI_PROVIDERS[provider]?.name;
    if (typeof connectionName !== "string" || !connectionName.trim()) {
      return NextResponse.json({ error: "Name is required" }, { status: 400 });
    }

    const type = isOpenAICompatibleProvider(provider) ? "openai-compatible"
      : isAnthropicCompatibleProvider(provider) ? "anthropic-compatible"
      : isCustomEmbeddingProvider(provider) ? "custom-embedding" : null;
    let nodeFence, providerSpecificData;
    if (type) {
      const snapshot = {};
      const expected = await getProviderNodeById(provider, snapshot);
      if (!expected) return NextResponse.json({ error: "Provider node not found" }, { status: 404 });
      const node = publicNode(expected);
      if (node.type !== type || !node.baseUrl) {
        return NextResponse.json({ error: "Correct the provider node type and base URL before adding a key." }, { status: 409 });
      }
      nodeFence = { expected, importRevision: snapshot.importRevision };
      // Only the node controls the destination. An explicit model selection
      // is account metadata, not an endpoint or a proxy override.
      const selected = body.providerSpecificData?.enabledModels;
      if (selected !== undefined && (!Array.isArray(selected) || selected.some(id =>
        typeof id !== "string" || !id.trim() || /^\s*\/|\/\s*$|\p{Cc}/u.test(id)))) {
        return NextResponse.json({ error: "Invalid enabled model selection" }, { status: 400 });
      }
      providerSpecificData = {
        baseUrl: node.baseUrl, nodeName: node.name,
        ...(typeof node.prefix === "string" && node.prefix && { prefix: node.prefix }),
        ...(node.apiType && { apiType: node.apiType }),
        ...(selected !== undefined && { enabledModels: selected }),
      };
    } else {
      providerSpecificData = normalizeProviderSpecificData(provider, body, body.providerSpecificData);
    }
    const proxyPoolResult = await normalizeProxyPoolId(body.proxyPoolId);
    if (proxyPoolResult.error) {
      return NextResponse.json({ error: proxyPoolResult.error }, { status: 400 });
    }

    // An explicitly targeted key replacement is not a proxy reset. A
    // missing field inherits the current row under the SQLite writer lock.
    const mergedProviderSpecificData = { ...providerSpecificData };
    for (const field of ["connectionProxyEnabled", "connectionProxyUrl", "connectionNoProxy"]) {
      if (Object.hasOwn(body, field)) mergedProviderSpecificData[field] = proxyConfig[field];
    }
    if (Object.hasOwn(body, "proxyPoolId")) mergedProviderSpecificData.proxyPoolId = proxyPoolResult.proxyPoolId;

    const newConnection = await createProviderConnection({
      provider,
      authType: isWebCookieProvider ? "cookie" : "apikey",
      name: connectionName,
      apiKey: apiKey || "",
      priority,
      globalPriority,
      defaultModel,
      providerSpecificData: mergedProviderSpecificData,
      isActive: body.isActive,
      testStatus: testStatus || "unknown",
      // POST with an id is an explicit edit of that connection; without one, a
      // name collision is refused rather than silently overwriting a key. #4311
      allowOverwrite: body.id !== undefined || body.allowOverwrite === true || body.overwrite === true,
    }, { expectedId: body.id, nodeFence, signal: request.signal });

    const result = sanitizeProviderResponse(newConnection);

    return NextResponse.json({ connection: result }, { status: 201 });
  } catch (error) {
    if (request.signal?.aborted) return new Response(null, { status: 499 });
    if (error?.code === "PROVIDER_NAME_CONFLICT") {
      return NextResponse.json(
        { error: error.message, code: error.code, existingId: error.existingId, existingName: error.existingName },
        { status: 409 }
      );
    }
    if (error?.code === "STALE_CONNECTION_WRITE" || error?.code === "PROVIDER_ACCESS_RESTRICTED") {
      return NextResponse.json({ error: error.message, code: error.code }, { status: 409 });
    }
    if (error instanceof SyntaxError) return NextResponse.json({ error: "Invalid connection" }, { status: 400 });
    return NextResponse.json({ error: "Failed to create provider" }, { status: 500 });
  }
}
