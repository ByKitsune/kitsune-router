import { listStoredTtsVoices } from "@/sse/services/ttsVoices.js";

export async function GET(request) {
  const lang = new URL(request.url).searchParams.get("lang");
  const result = await listStoredTtsVoices("elevenlabs", { lang, signal: request.signal });
  if (result.error) return Response.json({ error: result.error }, { status: result.status });
  return Response.json(result.data);
}
