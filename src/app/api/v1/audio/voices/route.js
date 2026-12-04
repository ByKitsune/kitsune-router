import { AI_PROVIDERS } from "@/shared/constants/providers";
import { listGenericTtsVoices, listStoredTtsVoices } from "@/sse/services/ttsVoices.js";
import { API_CORS_HEADERS } from "@/shared/utils/cors.js";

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
    const { searchParams } = new URL(request.url);
    const provider = searchParams.get("provider");
    const lang = searchParams.get("lang");

    if (!Object.hasOwn(VOICE_LOADERS, provider)) {
      return Response.json(
        { error: { message: `provider must be one of: ${Object.keys(VOICE_LOADERS).join(", ")}`, type: "invalid_request_error" } },
        { status: 400, headers: { "Access-Control-Allow-Origin": "*" } },
      );
    }

    const { data, status, error } = await VOICE_LOADERS[provider](provider, { lang, signal: request.signal });
    if (error) {
      return Response.json(
        { error: { message: error, type: "server_error" } },
        { status, headers: { "Access-Control-Allow-Origin": "*" } },
      );
    }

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
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  } catch {
    return Response.json(
      { error: { message: "Failed to fetch voices", type: "server_error" } },
      { status: 502, headers: { "Access-Control-Allow-Origin": "*" } },
    );
  }
}
