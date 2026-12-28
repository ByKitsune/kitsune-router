import { NextResponse } from "next/server";
import { readRequestJson, RequestBodyError } from "@/shared/utils/requestJson.js";
import { getProviderNodeById } from "@/models";
import {
  AI_PROVIDERS, APIKEY_PROVIDERS, FREE_TIER_PROVIDERS, WEB_COOKIE_PROVIDERS,
  isOpenAICompatibleProvider, isAnthropicCompatibleProvider, isCustomEmbeddingProvider,
} from "@/shared/constants/providers";
import { resolveQoderCredentials, resolveQoderModels } from "open-sse/services/qoderModels.js";
import { validateVertexConnection } from "open-sse/services/vertexProject.js";
import { normalizeProviderId, normalizeProviderSpecificData } from "@/lib/providerNormalization";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { probeSignal } from "@/lib/network/probeResponse.js";
import { inconclusive, probeFailure, validProbeKey } from "../[id]/test/probeTransport.js";
import { testApiKeyConnection } from "../[id]/test/testUtils.js";

function reply(result, status = 200) {
  // No raw upstream payload, exception, credential, or internal access decision.
  const { valid, error, statusCode, code, inconclusive, skipped, verification } = result;
  return NextResponse.json({ valid, error, statusCode, code, inconclusive, skipped, verification }, {
    status, headers: { "Cache-Control": "no-store" },
  });
}

// POST /api/providers/validate checks a draft credential, never a saved grant.
// Ordinary keys share the saved connection's metadata-only check. A missing
// catalog or unsupported check is not permission to spend on a fallback prompt.
export async function POST(request) {
  let signal;
  try {
    const body = await readRequestJson(request, 1024 * 1024);
    if (typeof body?.provider !== "string" || (body.providerSpecificData != null &&
      (typeof body.providerSpecificData !== "object" || Array.isArray(body.providerSpecificData)))) {
      return reply({ valid: false, error: "Provider and API key required" }, 400);
    }
    const provider = normalizeProviderId(body.provider);
    const { apiKey } = body;
    const node = isOpenAICompatibleProvider(provider) || isAnthropicCompatibleProvider(provider) || isCustomEmbeddingProvider(provider);
    const entry = Object.hasOwn(AI_PROVIDERS, provider) && AI_PROVIDERS[provider];
    if (entry?.noAuth) return reply({ valid: true, error: null, skipped: true });
    if (!node && !Object.hasOwn(APIKEY_PROVIDERS, provider) && !Object.hasOwn(FREE_TIER_PROVIDERS, provider)
      && !Object.hasOwn(WEB_COOKIE_PROVIDERS, provider) && !entry?.authModes?.includes("apikey")) {
      return reply({ valid: false, error: "Provider validation not supported" }, 400);
    }
    const vertex = provider === "vertex" || provider === "vertex-partner";
    const keyless = provider === "ollama-local" && (apiKey == null || apiKey === "");
    // Vertex alone accepts a nested JSON credential; its own parser bounds it.
    if (!keyless && (vertex ? typeof apiKey !== "string" || !apiKey.trim() : !validProbeKey(apiKey))) {
      return reply({ valid: false, error: "Provider and API key required" }, 400);
    }
    signal = probeSignal(request.signal, 10_000);
    const route = { ...body.providerSpecificData };
    if (Object.hasOwn(body, "proxyPoolId")) route.proxyPoolId = body.proxyPoolId;
    const proxy = await resolveConnectionProxyConfig(route);
    signal.throwIfAborted();
    if (proxy?.source === "error" || (proxy?.connectionProxyEnabled && !proxy.connectionProxyUrl)) {
      return reply({ ...inconclusive("The configured proxy is unavailable; direct egress is disabled.", 503), code: "probe_proxy" });
    }
    let providerSpecificData = route;
    if (node) {
      const saved = await getProviderNodeById(provider);
      signal.throwIfAborted();
      if (!saved) return reply({ valid: false, error: "Provider node not found" }, 404);
      // An unsaved key may change; this node's destination comes only from storage.
      providerSpecificData = { baseUrl: saved.baseUrl, apiType: saved.apiType };
    } else if (provider === "ollama-local") {
      providerSpecificData = normalizeProviderSpecificData(provider, body, route) || {};
    }
    let result;
    if (vertex) {
      const valid = await validateVertexConnection(provider, apiKey, providerSpecificData, proxy, signal);
      result = valid ? { valid, error: null } : inconclusive("Vertex credential verification failed. Check the credential, project, location and proxy.");
    } else if (provider === "qoder") {
      const resolved = await resolveQoderCredentials({ apiKey, providerSpecificData }, proxy, signal);
      signal.throwIfAborted();
      const catalog = await resolveQoderModels(resolved, { forceRefresh: true, proxyOptions: proxy, signal });
      result = catalog?.models?.length ? { valid: true, error: null, verification: "catalog" } : inconclusive("Could not verify the Qoder model catalog.");
    } else {
      result = await testApiKeyConnection({ provider, apiKey, providerSpecificData }, proxy, { request, signal });
      if (result.valid && !result.skipped && !result.verification) result.verification = "metadata";
    }
    signal.throwIfAborted();
    return reply(result);
  } catch (error) {
    if (request.signal.aborted) return reply({ valid: false, error: "Client Closed Request" }, 499);
    if (error instanceof RequestBodyError) return reply({ valid: false, error: error.message }, error.status);
    return reply(probeFailure(error, signal));
  }
}
