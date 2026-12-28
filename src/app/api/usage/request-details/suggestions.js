const headers = { "Cache-Control": "private, no-store" };

// Same dashboard authorization as the history itself. Only literal, bounded
// ID searches; neither autocomplete contacts a provider or reads its keys.
export async function recordedSuggestions(request, field, load) {
  const params = new URL(request.url).searchParams;
  for (const [name, value] of params) {
    if ((name !== "provider" && name !== "contains") || params.getAll(name).length !== 1
        || value.length > 200 || /[\u0000-\u001f\u007f]/.test(value)) {
      return Response.json({ error: "Invalid request detail filter" }, { status: 400, headers });
    }
  }
  try {
    const values = await load(params.get("provider") || "", params.get("contains") || "");
    return Response.json({ [field]: values }, { headers });
  } catch {
    return Response.json({ error: `Failed to fetch recorded ${field}` }, { status: 500, headers });
  }
}
