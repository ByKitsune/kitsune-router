import { supportsQuotaCaps } from "@/shared/utils/quotaCaps.js";
import { NextResponse } from "next/server";
import { getProviderConnectionById } from "@/lib/localDb";
import { getProviderModels, PROVIDER_ID_TO_ALIAS, filterAdvertisedModels } from "open-sse/config/providerModels.js";
import { isOpenAICompatibleProvider, isAnthropicCompatibleProvider } from "@/shared/constants/providers";
import { UPDATER_CONFIG } from "@/shared/constants/config";
import { pingModelByKind } from "@/app/api/models/test/ping";

/**
 * POST /api/providers/[id]/test-models
 * id = connectionId — used only to resolve provider + model list.
 * Actual requests go through the internal endpoint that matches each model kind.
 */
export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const connection = await getProviderConnectionById(id);
    if (!connection) {
      return NextResponse.json({ error: "Connection not found" }, { status: 404 });
    }

    const providerId = connection.provider;
    // The model pinger targets a provider pool, not a specific credential.
    // Do not redirect a capped account's diagnostic to another account.
    if (supportsQuotaCaps(providerId) && connection.quotaCaps != null) {
      return NextResponse.json({ error: "Model probes are disabled for connections with quota caps." }, { status: 409 });
    }
    const isCompatible = isOpenAICompatibleProvider(providerId) || isAnthropicCompatibleProvider(providerId);
    const alias = PROVIDER_ID_TO_ALIAS[providerId] || providerId;

    let models = filterAdvertisedModels(providerId, getProviderModels(alias));

    const baseUrl = `http://127.0.0.1:${process.env.PORT || UPDATER_CONFIG.appPort}`;

    // Compatible providers: fetch live model list
    if (isCompatible && models.length === 0) {
      try {
        const modelsRes = await fetch(`${baseUrl}/api/providers/${id}/models`);
        if (modelsRes.ok) {
          const data = await modelsRes.json();
          models = (data.models || []).map((m) => ({ id: m.id || m.name, name: m.name || m.id }));
        }
      } catch { /* fallback to empty */ }
    }

    if (models.length === 0) {
      return NextResponse.json({ error: "No models configured for this provider" }, { status: 400 });
    }

    // One timeout must not erase all previous probe results (#6135).
    // Never return the raw error: transport errors may contain credentials.
    async function probe(model) {
      const meta = { modelId: model.id, name: model.name || model.id };
      const start = Date.now();
      try {
        const result = await pingModelByKind(`${alias}/${model.id}`, model.kind || model.type || "llm", baseUrl,
          { signal: request.signal });
        return { ...meta, ...result };
      } catch (error) {
        const timeout = ["TimeoutError", "AbortError"].includes(error?.name);
        return { ...meta, ok: false, latencyMs: Date.now() - start, status: timeout ? 504 : 502,
          error: timeout ? "Model probe timed out" : "Model probe failed" };
      }
    }
    if (request.signal?.aborted) return new Response(null, { status: 499 });
    // Preserve first-model warmup so refresh operations cannot race. Keep
    // ordering stable and avoid issuing all calls at once for large catalogs.
    const results = [await probe(models[0])];
    let next = 1;
    async function consume() {
      while (next < models.length && !request.signal?.aborted) {
        const i = next++;
        results[i] = await probe(models[i]);
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, models.length - 1) }, consume));
    if (request.signal?.aborted) return new Response(null, { status: 499 });

    return NextResponse.json({ provider: providerId, connectionId: id, results });
  } catch (error) {
    console.log("Error testing models:", error);
    return NextResponse.json({ error: "Test failed" }, { status: 500 });
  }
}
