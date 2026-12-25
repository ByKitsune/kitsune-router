import { AI_PROVIDERS } from "@/shared/constants/providers";
import { listGenericTtsVoices, listStoredTtsVoices } from "@/sse/services/ttsVoices.js";
import { API_CORS_HEADERS } from "@/shared/utils/cors.js";
import { getSettings, isApiKeyRequired } from "@/lib/localDb";
import { extractApiKey, isValidApiKey } from "@/sse/services/auth.js";
import { errorResponse } from "open-sse/utils/error.js";

const VOICE_LOADERS = {
  elevenlabs: listStoredTtsVoices,
  deepgram: listStoredTtsVoices,
  inworld: listStoredTtsVoices,
  "edge-tts": listGenericTtsVoices,
  "local-device": listGenericTtsVoices,
};

export async function OPTIONS() {
  return new Response(null, {
    headers: { ...API_CORS_HEADERS, "Access-Control-Allow-Methods": "GET, OPTIONS" },
  });
}

// GET /v1/audio/voices?provider={p}[&lang=xx]
// Returns OpenAI-style list with each voice's full model id ready for /v1/audio/speech
export async function GET(request) {
  try {
    request.signal?.throwIfAborted();
    const settings = await getSettings();
    request.signal?.throwIfAborted();
    if (isApiKeyRequired(settings)) {
      const key = extractApiKey(request);
      const valid = key && await isValidApiKey(key);
      request.signal?.throwIfAborted();
      if (!valid) return errorResponse(401, key ? "Invalid API key" : "Missing API key");
    }
    const { searchParams } = new URL(request.url);
    const provider = searchParams.get("provider");
    const lang = searchParams.get("lang");

    if (!Object.hasOwn(VOICE_LOADERS, provider)) {
      return errorResponse(400, `provider must be one of: ${Object.keys(VOICE_LOADERS).join(", ")}`, { param: "provider" });
    }

    const { data, status, error } = await VOICE_LOADERS[provider](provider, { lang, signal: request.signal });
    request.signal?.throwIfAborted();
    if (error) return errorResponse(status, error);

    // Voice service shape: { voices } when lang filter, else { byLang, languages }.
    const rawVoices = lang
      ? (data.voices || [])
      : Object.values(data.byLang || {}).flatMap((l) => l.voices || []);

    // Use provider alias for /v1/audio/speech model param (matches skill convention e.g. el/, dg/, edge-tts/)
    const alias = AI_PROVIDERS[provider]?.alias || provider;
    const data_out = rawVoices.map((v) => ({
      id: v.id,
      name: v.name,
      lang: v.lang || "",
      gender: v.gender || "",
      model: `${alias}/${v.id}`,
    }));

    return Response.json({ object: "list", data: data_out }, {
      headers: { "Access-Control-Allow-Origin": "*", "Cache-Control": "private, no-store" },
    });
  } catch {
    if (request.signal?.aborted) return errorResponse(499, "Client closed request");
    return errorResponse(502, "Failed to fetch voices");
  }
}
