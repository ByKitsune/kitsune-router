import { NextResponse } from "next/server";
import { ANTHROPIC_API_VERSION } from "open-sse/providers/shared.js";
import { requiresMaxCompletionTokens } from "open-sse/translator/formats/maxTokens.js";
import { normalizeProviderNodeBaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import { applyCommandCodeProviderSession } from "open-sse/shared/commandCodeHeaders.js";
import { discardProbe, readProbeJson } from "@/lib/network/probeResponse.js";
import { readRequestJson, RequestBodyError } from "@/shared/utils/requestJson.js";
import { catalogModelAvailable, catalogModelId, catalogRows, fetchProbe, httpFailure, probeFailure, readMetadata, validProbeKey } from "../../providers/[id]/test/probeTransport.js";
import { checkReply } from "../../models/test/output.js";
import { nodeEndpoint } from "../nodeInput.js";

const TIMEOUT_MS = 10000;
const MAX_INFERENCE_BYTES = 1024 * 1024;
const NO_CATALOG = new Set([404, 405, 501]);
const FIELDS = new Set(["baseUrl", "apiKey", "type", "apiType", "modelId"]);

function invalid(error) {
  return NextResponse.json({ valid: false, error }, { status: 400 });
}

function rejected(response, method) {
  discardProbe(response);
  const { error, inconclusive } = httpFailure(response.status);
  const message = method === "models" && NO_CATALOG.has(response.status)
    ? "No model catalog available. Enter a model ID to check the inference endpoint."
    : method !== "models" && response.status === 404 ? "Model or inference endpoint not found (HTTP 404). Check the full model ID and base URL." : error;
  return NextResponse.json({ valid: false, error: message, inconclusive, method, statusCode: response.status });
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
  const { error, note } = checkReply(data, method === "embeddings" ? "embedding" : method);
  if (error || note) return { valid: false, method, inconclusive: true, error: error || "The provider returned reasoning but no answer." };
  return { valid: true, method, ...(method === "embeddings" && { dimensions: data.data[0].embedding.length }) };
}

// Drafts have no account transport. Use the saved-probe custom-target policy:
// pinned DNS, private addresses only for trusted local peers, no redirects or
// unpinned proxy fallback. A single deadline covers both requests and bodies.
export async function POST(request) {
  let body;
  try {
    body = await readRequestJson(request, 1024 * 1024);
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 499 });
    if (error instanceof RequestBodyError) return NextResponse.json({ valid: false, error: error.message }, { status: error.status });
    throw error;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return invalid("JSON body must be an object");
  if (Object.keys(body).some(key => !FIELDS.has(key))) return invalid("Unsupported validation field");
  const { type = "openai-compatible", apiType = type === "openai-compatible" ? "chat" : undefined, apiKey, modelId } = body;
  const endpoint = nodeEndpoint(type, apiType);
  if (!endpoint) return invalid("Invalid provider node type or API type");
  const baseUrl = normalizeProviderNodeBaseUrl(body.baseUrl, endpoint);
  if (!baseUrl) return invalid(PROVIDER_NODE_URL_ERROR);
  if (!validProbeKey(apiKey)) {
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
        const rows = catalogRows(await readMetadata(response, signal, true));
        if (!rows) return NextResponse.json({ valid: false, inconclusive: true, error: "Invalid provider catalog response." });
        if (!modelId) return NextResponse.json({ valid: true });
        const id = modelId.trim();
        const listed = rows.some(row => catalogModelId(row) === id && catalogModelAvailable(row));
        // A list can be paged or permission-filtered. Absence is not a revoked
        // key, and a successful GET never authorizes an additional paid POST.
        return NextResponse.json(listed ? { valid: true, modelListed: true } : {
          valid: false, modelListed: false, inconclusive: true,
          error: "This catalog did not list the selected model as available. Check the full model ID.",
        });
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
    // A completed check with an unreachable destination is a validation
    // result, not a failure of the dashboard. Keep policy refusals distinct.
    if (failure.statusCode === 504 || (failure.statusCode === 502 && (failure.code || error?.cause?.code || error?.message === "fetch failed"))) {
      return NextResponse.json(failure);
    }
    return NextResponse.json(failure, { status: failure.statusCode });
  } finally {
    clearTimeout(timer);
  }
}
