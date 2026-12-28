import { buildModelsList } from "../route.js";
import { findAdvertisedModel } from "../providerScope.js";
import { getCachedPublicModels } from "@/lib/modelsResponseCache.js";
import { waitForProbe } from "@/lib/network/probeResponse.js";
import { API_CORS_HEADERS } from "@/shared/utils/cors.js";
import { errorResponse } from "open-sse/utils/error.js";

// URL slug → service kind(s). `web` covers both webSearch and webFetch.
const KIND_SLUG_MAP = {
  "image": ["image"],
  "tts": ["tts"],
  "stt": ["stt"],
  "embedding": ["embedding"],
  "video": ["video"],
  "music": ["music"],
  "image-to-text": ["imageToText"],
  "web": ["webSearch", "webFetch"],
};

const ALL_KINDS = ["llm", "image", "tts", "stt", "embedding", "imageToText", "webSearch", "webFetch", "video", "music"];

export async function OPTIONS() {
  return new Response(null, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, OPTIONS",
      "Access-Control-Allow-Headers": API_CORS_HEADERS["Access-Control-Allow-Headers"],
    },
  });
}

function json(data, options = {}) {
  return Response.json(data, {
    ...options,
    headers: {
      "Access-Control-Allow-Origin": "*",
      ...options?.headers,
    },
  });
}

/**
 * GET /v1/models/{kind} - OpenAI-compatible models list filtered by capability.
 * GET /v1/models/{provider}/{model} - OpenAI-compatible single model lookup.
 * Supported kinds: image, tts, stt, embedding, image-to-text, web.
 */
export async function GET(request, { params }) {
  try {
    const { model } = await params;
    request?.signal?.throwIfAborted();
    const path = Array.isArray(model) ? model : [model];
    // Next has already decoded each path component. A literal percent in
    // a native ID is data, not a second URL-encoded routing directive.
    const identifier = path.join("/");
    const kindFilter = path.length === 1 && Object.hasOwn(KIND_SLUG_MAP, path[0]) ? KIND_SLUG_MAP[path[0]] : null;

    const read = load => request?.signal ? waitForProbe(load, request.signal) : load();
    if (kindFilter) {
      const data = await read(() => buildModelsList(kindFilter));
      return json({ object: "list", data });
    }

    // A warm chat entry already includes the selected account's metadata.
    // On a miss, only the requested provider or combo may need live I/O.
    const attempt = {};
    const matchedModel = identifier && (findAdvertisedModel(await getCachedPublicModels(), identifier)
      || findAdvertisedModel(await read(() => buildModelsList(ALL_KINDS, Date.now(), identifier, attempt)), identifier)
      || attempt.matched);

    if (!matchedModel && attempt.incomplete) {
      return errorResponse(503, "The model catalog could not be verified. Try again shortly.", { code: "model_discovery_unavailable" });
    }
    if (!matchedModel) {
      return errorResponse(404, "The requested model is not advertised. Select a model from /v1/models or check your custom declaration.", { code: "model_not_found" });
    }

    return json(matchedModel);
  } catch (error) {
    if (request?.signal?.aborted) return new Response(null, { status: 499 });
    const status = error?.code === "MODEL_DISCOVERY_CHANGED" ? 503 : 500;
    return errorResponse(status, "Model discovery is temporarily unavailable. Try again shortly.", { code: "model_discovery_unavailable" });
  }
}
