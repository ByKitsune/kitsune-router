import { NextResponse } from "next/server";
import { getCustomModels, addCustomModel, deleteCustomModel } from "@/models";
import { CAPACITY_META } from "@/shared/constants/models";
import { importCustomModels } from "@/lib/db/repos/aliasRepo.js";
import { isAnthropicCompatibleProvider, isOpenAICompatibleProvider } from "@/shared/constants/providers.js";
import { declaredModelCaps, MODEL_IMPORT_BATCH, MODEL_LIMIT_FIELDS, providerModelKinds, validModelKeyPart } from "@/shared/utils/providerCustomModels.js";
import { invalidateDeclaredModelCaps } from "open-sse/providers/declaredCaps.js";

export const dynamic = "force-dynamic";

const RESETTABLE = [...Object.keys(CAPACITY_META), ...MODEL_LIMIT_FIELDS.map(field => field.key), "unlisted", "upstreamApi"];
const invalid = () => NextResponse.json({ error: "Invalid custom model declaration" }, { status: 400 });
const conflict = () => NextResponse.json({ error: "Provider configuration changed. Reload before saving." }, { status: 409 });

function modelFields(metadata) {
  const { id, name, caps } = metadata;
  const type = metadata.kind || metadata.type || "llm";
  if (metadata.kind && metadata.type && metadata.kind !== metadata.type && metadata.type !== "model") return null;
  if (!validModelKeyPart(id) || !validModelKeyPart(type) || (name != null && typeof name !== "string")) return null;
  const clean = declaredModelCaps(metadata);
  if (caps?.unlisted === true) clean.unlisted = true;
  return { id, type, name: name || id, ...(Object.keys(clean).length ? { caps: clean } : {}) };
}

// GET /api/models/custom - List all custom models
export async function GET() {
  try {
    const snapshot = {};
    const models = await getCustomModels(snapshot);
    return NextResponse.json({ models, ...snapshot });
  } catch (error) {
    console.log("Error fetching custom models:", error);
    return NextResponse.json({ error: "Failed to fetch custom models" }, { status: 500 });
  }
}

// POST /api/models/custom - Add custom model
export async function POST(request) {
  try {
    const metadata = await request.json().catch(() => null);
    if (!validModelKeyPart(metadata?.providerAlias)) return invalid();
    const { providerAlias, importRevision, connectionId, caps } = metadata;
    if (importRevision !== undefined && typeof importRevision !== "string") return invalid();
    if (Object.hasOwn(metadata, "models")) {
      if (!(isOpenAICompatibleProvider(providerAlias) || isAnthropicCompatibleProvider(providerAlias))
        || !validModelKeyPart(connectionId) || !importRevision || !Array.isArray(metadata.models)
        || !metadata.models.length || metadata.models.length > MODEL_IMPORT_BATCH) return invalid();
      const kinds = providerModelKinds(providerAlias);
      const models = [];
      for (const entry of metadata.models) {
        const row = entry && modelFields(entry);
        if (!row || !kinds.includes(row.type)) return invalid();
        models.push(row);
      }
      if (request.signal?.aborted) return new Response(null, { status: 499 });
      const added = await importCustomModels({ providerAlias, connectionId, models, importRevision });
      if (added === null) return conflict();
      if (added) invalidateDeclaredModelCaps();
      return NextResponse.json({ success: true, added });
    }
    const row = modelFields(metadata);
    if (!row) return invalid();
    // Operator-only control. Never inherit a transport choice from a live
    // provider catalog, a batch import or an arbitrary inference body.
    if (caps?.upstreamApi !== undefined) {
      if (!isOpenAICompatibleProvider(providerAlias) || row.type !== "llm" ||
          ![null, "match", "chat", "responses"].includes(caps.upstreamApi)) return invalid();
      if (caps.upstreamApi !== null) (row.caps ??= {}).upstreamApi = caps.upstreamApi;
    }
    // Omitted keys preserve the prior declaration. Clearing a field in the
    // editor is an explicit reset, not a request to re-save a catalog estimate.
    const resetCaps = RESETTABLE.filter(key => caps?.[key] === null || (key === "unlisted" && caps?.[key] === false));
    if (request.signal?.aborted) return new Response(null, { status: 499 });
    const added = await addCustomModel({ ...row, name: metadata.name, providerAlias, importRevision, resetCaps });
    if (added === null) return conflict();
    invalidateDeclaredModelCaps();
    return NextResponse.json({ success: true, added });
  } catch {
    return NextResponse.json({ error: "Failed to add custom model" }, { status: 500 });
  }
}

// DELETE /api/models/custom?providerAlias=xxx&id=yyy&type=zzz
export async function DELETE(request) {
  try {
    const { searchParams } = new URL(request.url);
    const providerAlias = searchParams.get("providerAlias");
    const id = searchParams.get("id");
    const type = searchParams.get("type") || "llm";
    if (![providerAlias, id, type].every(validModelKeyPart)) return invalid();
    const importRevision = searchParams.get("importRevision") ?? undefined;
    const deleted = await deleteCustomModel({ providerAlias, id, type, importRevision });
    if (deleted === null) return conflict();
    invalidateDeclaredModelCaps();
    return NextResponse.json({ success: true });
  } catch (error) {
    console.log("Error deleting custom model:", error);
    return NextResponse.json({ error: "Failed to delete custom model" }, { status: 500 });
  }
}
