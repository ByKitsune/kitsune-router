import { listGenericTtsVoices } from "@/sse/services/ttsVoices.js";

/** Dashboard catalog endpoint. ElevenLabs may use an explicitly supplied credential. */
export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const provider = searchParams.get("provider") || "edge-tts";
  const lang = searchParams.get("lang");
  const apiKey = searchParams.get("apiKey");
  const result = await listGenericTtsVoices(provider, { lang, apiKey, signal: request.signal });
  if (result.error) return Response.json({ error: result.error }, { status: result.status });
  return Response.json(result.data);
}
