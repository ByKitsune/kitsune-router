import { getRecordedModels } from "@/lib/db/repos/requestDetailsRepo.js";

// Same authenticated dashboard boundary as the detail history. Never query a
// provider for an autocomplete, or read the stored request JSON on this path.
export async function GET(request) {
  const params = new URL(request.url).searchParams;
  const provider = params.get("provider") || "";
  const contains = params.get("contains") || "";
  if (provider.length > 200 || contains.length > 200 || /[\u0000-\u001f\u007f]/.test(provider + contains)) {
    return Response.json({ error: "Invalid model filter" }, { status: 400 });
  }
  try {
    const models = await getRecordedModels(provider, contains);
    return Response.json({ models }, { headers: { "Cache-Control": "private, no-store" } });
  } catch {
    return Response.json({ error: "Failed to fetch recorded models" }, { status: 500 });
  }
}
