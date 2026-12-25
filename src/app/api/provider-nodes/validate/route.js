import { NextResponse } from "next/server";
import { ANTHROPIC_API_VERSION } from "open-sse/providers/shared.js";
import { requiresMaxCompletionTokens } from "open-sse/translator/formats/maxTokens.js";
import { normalizeProviderNodeBaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import { applyCommandCodeProviderSession } from "open-sse/shared/commandCodeHeaders.js";
import { discardProbe, readProbeJson } from "@/lib/network/probeResponse.js";
import { catalogRows, fetchProbe, httpFailure, probeFailure, readMetadata } from "../../providers/[id]/test/probeTransport.js";
import { nodeEndpoint, readNodeBody } from "../nodeInput.js";

const TIMEOUT_MS = 10000;
const MAX_INFERENCE_BYTES = 1024 * 1024;
const NO_CATALOG = new Set([404, 405, 501]);
const FIELDS = new Set(["baseUrl", "apiKey", "type", "apiType", "modelId"]);
const NETWORK_ERRORS = new Map([
  ["ECONNREFUSED", "Connection refused. Check the provider host and port."],
  ["ENOTFOUND", "DNS lookup failed. Check the provider hostname."],
  ["CERT_HAS_EXPIRED", "The provider's TLS certificate has expired."],
  ["ERR_TLS_CERT_ALTNAME_INVALID", "The TLS certificate does not match the provider hostname."],
  ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "The provider's TLS certificate could not be verified."],
  ["SELF_SIGNED_CERT_IN_CHAIN", "The provider's TLS certificate could not be verified."],
  ["ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION", "The provider rejected the TLS protocol version. Check the HTTPS endpoint."],
  ["ERR_SSL_WRONG_VERSION_NUMBER", "TLS negotiation failed. Check the provider URL scheme and port."],
]);

function invalid(error) {
  return NextResponse.json({ valid: false, error }, { status: 400 });
}

function rejected(response, method) {
  discardProbe(response);
  const { error, inconclusive } = httpFailure(response.status);
  const message = method === "models" && NO_CATALOG.has(response.status)
    ? "No model catalog available. Enter a model ID to check the inference endpoint." : error;
  return NextResponse.json({ valid: false, error: message, inconclusive, method });
}

function inferencePayload(method, model) {
  if (method === "embeddings") return { model, input: "ping" };
  if (method === "responses") return { model, input: "ping", max_output_tokens: 16 };
  // Some compatible servers reject a one-token limit before checking the
  // credential. Only an explicit probe model can reach this small budget.
  const cap = method === "chat" && requiresMaxCompletionTokens(model) ? "max_completion_tokens" : "max_tokens";
  return { model, messages: [{ role: "user", content: "ping" }], [cap]: 10 };
}

function inferenceResult(method, data) {
  if (data && !data.error && data.success !== false && data.status !== "failed"
    && !(Number(data.code) >= 400 || Number(data.status) >= 400)) {
    if (method === "embeddings") {
      const vector = data?.data?.[0]?.embedding;
      if (Array.isArray(vector) && vector.length && vector.every(Number.isFinite)) {
        return { valid: true, method, dimensions: vector.length };
      }
    } else {
      const output = method === "responses" ? data.output : method === "messages" ? data.content : data.choices;
      if (Array.isArray(output) && (method !== "chat" || (output[0]?.message && typeof output[0].message === "object"))) {
        return { valid: true, method };
      }
    }
  }
  return { valid: false, method, inconclusive: true, error: "Invalid provider inference response." };
}

// Drafts have no account transport. Use the saved-probe custom-target policy:
// pinned DNS, private addresses only for trusted local peers, no redirects or
// unpinned proxy fallback. A single deadline covers both requests and bodies.
export async function POST(request) {
  const { body, error } = await readNodeBody(request);
  if (request.signal.aborted) return new Response(null, { status: 499 });
  if (error) return invalid(error);
  if (Object.keys(body).some(key => !FIELDS.has(key))) return invalid("Unsupported validation field");
  const { type = "openai-compatible", apiType = type === "openai-compatible" ? "chat" : undefined, apiKey, modelId } = body;
  const endpoint = nodeEndpoint(type, apiType);
  if (!endpoint) return invalid("Invalid provider node type or API type");
  const baseUrl = normalizeProviderNodeBaseUrl(body.baseUrl, endpoint);
  if (!baseUrl) return invalid(PROVIDER_NODE_URL_ERROR);
  if (typeof apiKey !== "string" || !apiKey || apiKey !== apiKey.trim() || /[^\x20-\x7e]/.test(apiKey)) {
    return invalid("A valid API key is required");
  }
  if (modelId !== undefined && (typeof modelId !== "string" || !modelId.trim() || /\p{Cc}/u.test(modelId))) {
    return invalid("Invalid model ID");
  }
  const embedding = type === "custom-embedding";
  if (embedding && !modelId) return invalid("Model ID required for embedding validation");
  const anthropic = type === "anthropic-compatible";
  const headers = { Authorization: `Bearer ${apiKey}`, Accept: "application/json" };
  if (anthropic) {
    headers["x-api-key"] = apiKey;
    headers["anthropic-version"] = ANTHROPIC_API_VERSION;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  const signal = AbortSignal.any([request.signal, controller.signal]);
  const context = { request, signal };
  try {
    if (!embedding) {
      const response = await fetchProbe(`${baseUrl}/models`, { headers }, context, true);
      if (response.status === 200) {
        const data = await readMetadata(response, signal, true);
        return NextResponse.json(catalogRows(data) ? { valid: true }
          : { valid: false, inconclusive: true, error: "Invalid provider catalog response." });
      }
      // Never turn an access denial, overload, redirect or transient failure
      // into a potentially billable generation.
      if (!modelId || !NO_CATALOG.has(response.status)) return rejected(response, "models");
      discardProbe(response);
    }

    const method = embedding ? "embeddings" : anthropic ? "messages" : apiType;
    const url = baseUrl + endpoint;
    const postHeaders = { ...headers, "Content-Type": "application/json" };
    applyCommandCodeProviderSession(postHeaders, url);
    const response = await fetchProbe(url, {
      method: "POST", headers: postHeaders, body: JSON.stringify(inferencePayload(method, modelId.trim())),
    }, context, true);
    if (response.status !== 200) return rejected(response, method);
    const data = await readProbeJson(response, signal, MAX_INFERENCE_BYTES);
    return NextResponse.json(inferenceResult(method, data));
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    const failure = probeFailure(error, signal);
    const detail = NETWORK_ERRORS.get(error?.cause?.code ?? error?.code);
    if (detail && failure.statusCode === 502) failure.error = detail;
    // A completed check with an unreachable destination is a validation
    // result, not a failure of the dashboard. Keep policy refusals distinct.
    if (failure.statusCode === 504 || (failure.statusCode === 502 && (detail || error?.cause?.code || error?.message === "fetch failed"))) {
      return NextResponse.json(failure);
    }
    return NextResponse.json(failure, { status: failure.statusCode });
  } finally {
    clearTimeout(timer);
  }
}
