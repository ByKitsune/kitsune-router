import { NextResponse } from "next/server";
import { assertPublicUrl, assertNotCloudMetadata, fetchPublic, fetchTrustedLocal } from "@/shared/utils/ssrfGuard.js";
import { readJsonResponse } from "@/shared/utils/readJsonResponse.js";
import { isLocalRequest } from "@/dashboardGuard";
import { normalizeProviderNodeBaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import { applyCommandCodeProviderSession } from "open-sse/shared/commandCodeHeaders.js";

const TIMEOUT_MS = 10000;
const MAX_EMBEDDING_RESPONSE_BYTES = 1024 * 1024;

// Parse error details for user-friendly messages
const getErrorMessage = (error) => {
  if (error.cause?.code === "ECONNREFUSED") return "Connection refused - provider node offline or unreachable";
  if (error.cause?.code === "ENOTFOUND") return "DNS lookup failed - invalid domain or network issue";
  if (error.cause?.code === "ETIMEDOUT") return "Connection timeout - provider node too slow";
  if (error.message.includes("timeout")) return "Request timeout (>10s) - provider node not responding";
  if (error.cause?.code === "CERT_HAS_EXPIRED") return "SSL certificate expired";
  if (error.cause?.code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE") return "SSL certificate verification failed";
  if (error.cause?.code) return `Network error: ${error.cause.code}`;
  return "Network connection failed - check URL and network connectivity";
};

// Get status-specific error message for /models endpoint
const getModelsErrorMessage = (status) => {
  if (status === 401 || status === 403) return "API key unauthorized";
  if (status === 404) return "/models endpoint not found - try chat validation with model ID";
  if (status >= 500) return "Server error - try again later";
  return `Unexpected response (${status})`;
};

// Get status-specific error message for /chat/completions endpoint
const getChatErrorMessage = (status) => {
  if (status === 401 || status === 403) return "API key unauthorized";
  if (status === 400) return "Invalid model or bad request";
  if (status === 404) return "Chat endpoint not found";
  if (status >= 500) return "Server error - try again later";
  return `Chat request failed (${status})`;
};

// POST /api/provider-nodes/validate - Validate API key against base URL
export async function POST(request) {
  let timer;
  try {
    const body = await request.json();
    const { baseUrl: rawBaseUrl, apiKey, type, modelId } = body;

    if (typeof rawBaseUrl !== "string" || !rawBaseUrl || typeof apiKey !== "string" || !apiKey) {
      return NextResponse.json({ error: "Base URL and API key required" }, { status: 400 });
    }

    const suffix = type === "anthropic-compatible" ? "/messages" : type === "custom-embedding" ? "/embeddings" : "";
    const baseUrl = normalizeProviderNodeBaseUrl(rawBaseUrl, suffix);
    if (!baseUrl) {
      return NextResponse.json({ error: PROVIDER_NODE_URL_ERROR }, { status: 400 });
    }

    // SSRF guard: remote callers are restricted to public URLs.
    // Local callers can target loopback (e.g. self-hosted nodes on localhost),
    // but MUST NEVER target cloud metadata (169.254.169.254) or link-local addresses.
    const local = isLocalRequest(request);
    if (!local) {
      try {
        assertPublicUrl(baseUrl);
      } catch {
        return NextResponse.json({ error: "URL not allowed" }, { status: 400 });
      }
    } else {
      try {
        assertNotCloudMetadata(baseUrl);
      } catch {
        return NextResponse.json({ error: "URL not allowed: metadata access is forbidden" }, { status: 400 });
      }
    }

    const controller = new AbortController();
    timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    const signal = AbortSignal.any([request.signal, controller.signal]);
    const fetchNode = (url, init) => {
      const session = init.method === "POST" && applyCommandCodeProviderSession(init.headers, url);
      // The identity belongs only to this exact route, even on same-origin redirects.
      return (local ? fetchTrustedLocal : fetchPublic)(url, { ...init, signal }, session ? { maxRedirects: 0 } : undefined);
    };

    // Custom Embedding Validation - test POST /embeddings directly
    if (type === "custom-embedding") {
      if (!modelId?.trim()) {
        return NextResponse.json({ valid: false, error: "Model ID required for embedding validation" });
      }
      const embedRes = await fetchNode(`${baseUrl}/embeddings`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model: modelId.trim(), input: "ping" })
      });
      if (embedRes.ok) {
        const data = await readJsonResponse(embedRes, MAX_EMBEDDING_RESPONSE_BYTES);
        const dims = Array.isArray(data?.data?.[0]?.embedding) ? data.data[0].embedding.length : null;
        return NextResponse.json({ valid: true, method: "embeddings", dimensions: dims });
      }
      if (embedRes.status === 401 || embedRes.status === 403) {
        await embedRes.body?.cancel();
        return NextResponse.json({ valid: false, error: "API key unauthorized" });
      }
      await embedRes.body?.cancel();
      return NextResponse.json({
        valid: false,
        error: `Embeddings request failed (${embedRes.status})`,
        method: "embeddings"
      });
    }

    // Anthropic Compatible Validation
    if (type === "anthropic-compatible") {
      const modelsUrl = `${baseUrl}/models`;
      const res = await fetchNode(modelsUrl, {
        method: "GET",
        headers: {
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
          "Authorization": `Bearer ${apiKey}`
        }
      });

      await res.body?.cancel();
      if (res.ok) return NextResponse.json({ valid: true });

      // Auth errors - no point trying chat fallback
      if (res.status === 401 || res.status === 403) {
        return NextResponse.json({ valid: false, error: "API key unauthorized" });
      }

      // Fallback: try chat/completions if modelId provided
      if (modelId) {
        const chatRes = await fetchNode(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${apiKey}`,
            "Content-Type": "application/json",
            "x-api-key": apiKey,
            "anthropic-version": "2023-06-01"
          },
          body: JSON.stringify({
            model: modelId,
            messages: [{ role: "user", content: "ping" }],
            max_tokens: 1
          })
        });
        await chatRes.body?.cancel();
        if (chatRes.ok) {
          return NextResponse.json({ valid: true, method: "chat" });
        }
        return NextResponse.json({
          valid: false,
          error: getChatErrorMessage(chatRes.status),
          method: "chat"
        });
      }

      return NextResponse.json({ valid: false, error: getModelsErrorMessage(res.status) });
    }

    // OpenAI Compatible Validation (Default)
    const modelsUrl = `${baseUrl}/models`;
    const res = await fetchNode(modelsUrl, {
      headers: { "Authorization": `Bearer ${apiKey}` },
    });

    await res.body?.cancel();
    if (res.ok) return NextResponse.json({ valid: true });

    // Auth errors - no point trying chat fallback
    if (res.status === 401 || res.status === 403) {
      return NextResponse.json({ valid: false, error: "API key unauthorized" });
    }

    // Fallback: try chat/completions if modelId provided
    if (modelId) {
      const chatRes = await fetchNode(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${apiKey}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: modelId,
          messages: [{ role: "user", content: "ping" }],
          max_tokens: 1
        })
      });
      await chatRes.body?.cancel();
      if (chatRes.ok) {
        return NextResponse.json({ valid: true, method: "chat" });
      }
      return NextResponse.json({
        valid: false,
        error: getChatErrorMessage(chatRes.status),
        method: "chat"
      });
    }

    return NextResponse.json({ valid: false, error: getModelsErrorMessage(res.status) });
  } catch (error) {
    if (error.message?.startsWith("Blocked URL:")) {
      return NextResponse.json({ error: "URL not allowed" }, { status: 400 });
    }
    const errorMessage = getErrorMessage(error);
    console.error("Error validating provider node:", {
      name: error.name,
      code: error.cause?.code,
      userMessage: errorMessage
    });
    return NextResponse.json({ 
      valid: false,
      error: errorMessage 
    }, { status: 500 });
  } finally {
    clearTimeout(timer);
  }
}
