import { NextResponse } from "next/server";
import { hasValidCliToken, isAuthenticated } from "@/dashboardGuard";
import { getProviderConnectionById, getCustomModels, getModelAliases } from "@/lib/localDb";
import { getDisabledByProvider } from "@/lib/db/index.js";
import { getProviderCustomModelRows } from "@/shared/utils/providerCustomModels.js";
import { createDisabledModelMatcher, disabledModelProviderKeys } from "@/shared/utils/disabledModels.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { probeSignal, timedOut } from "@/lib/network/probeResponse.js";
import { isConnectionPaused, supportsQuotaCaps } from "@/shared/utils/quotaCaps.js";
import { connectionModelSelection, enabledModelId, isConnectionModelEnabled, routableAccount } from "@/shared/utils/enabledModels.js";
import { getProviderModels, PROVIDER_ID_TO_ALIAS, filterAdvertisedModels } from "open-sse/config/providerModels.js";
import { requiresOfficialAgent, officialAgentResponse } from "open-sse/services/antigravityAccess.js";
import { isOpenAICompatibleProvider, isAnthropicCompatibleProvider } from "@/shared/constants/providers";
import { pingModelByKind } from "@/app/api/models/test/ping";
import { compatibleCatalog, probeFailure } from "../test/probeTransport.js";
import { runProbeBatch } from "../test/probeBatch.js";

const MAX_COMPATIBLE_PROBES = 128;

// A compatible catalog can confirm a configured model, not opt the operator
// into paying for new IDs, additional services or hidden declarations.
async function configuredModels(connection, disabled) {
  const selected = connectionModelSelection(connection);
  let ids;
  if (selected) {
    ids = selected.map(value => enabledModelId(value, connection.provider, connection.providerSpecificData.prefix));
  } else {
    const [customModels, modelAliases] = await Promise.all([getCustomModels(), getModelAliases()]);
    ids = getProviderCustomModelRows({ customModels, modelAliases, providerAlias: connection.provider, type: "llm" })
      .filter(model => !model.caps?.unlisted).map(model => model.id);
  }
  return new Set(ids.filter(id => typeof id === "string" && id.trim() && !disabled(id)));
}

function compatibleModels(rows, configured) {
  const models = [];
  for (const entry of rows) {
    const id = typeof entry === "string" ? entry : entry.id || entry.name;
    if (configured.delete(id)) models.push({ id, kind: "llm" });
  }
  return models;
}

const metadata = model => ({ modelId: model.id, name: model.name || model.id });

// Only an explicit bulk model test performs inference. Connection checks use
// read-only metadata. Each model remains bound to the requested active account.
export async function POST(request, { params }) {
  if (!(await hasValidCliToken(request) || await isAuthenticated(request))) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const { signal } = request;
  try {
    signal.throwIfAborted();
    const { id } = await params;
    const connection = await getProviderConnectionById(id);
    signal.throwIfAborted();
    if (!connection) return NextResponse.json({ error: "Connection not found" }, { status: 404 });
    const provider = connection.provider;
    if (requiresOfficialAgent(provider)) return officialAgentResponse();
    if (!routableAccount(connection) || isConnectionPaused(connection)) {
      return NextResponse.json({ error: "Connection unavailable for model probes." }, { status: 409 });
    }
    if (supportsQuotaCaps(provider) && connection.quotaCaps != null) {
      return NextResponse.json({ error: "Model probes are disabled for connections with quota caps." }, { status: 409 });
    }
    const alias = PROVIDER_ID_TO_ALIAS[provider] || provider;
    const [key, ...other] = disabledModelProviderKeys(provider, alias, connection.providerSpecificData?.prefix);
    const disabled = createDisabledModelMatcher(provider, await getDisabledByProvider(key, other));
    signal.throwIfAborted();
    if (disabled("*")) return NextResponse.json({ error: "All models are disabled for this provider." }, { status: 409 });
    let models;
    if (isOpenAICompatibleProvider(provider) || isAnthropicCompatibleProvider(provider)) {
      const configured = await configuredModels(connection, disabled);
      if (!configured.size) return NextResponse.json({ error: "Select models for this connection before testing." }, { status: 400 });
      if (configured.size > MAX_COMPATIBLE_PROBES) return NextResponse.json({ error: `Select at most ${MAX_COMPATIBLE_PROBES} models before testing this provider.` }, { status: 413 });
      const deadline = probeSignal(signal);
      const proxy = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
      deadline.throwIfAborted();
      const result = await compatibleCatalog(connection, { proxy, request, signal: deadline });
      if (!result.valid) return NextResponse.json({ error: result.error }, { status: result.statusCode });
      models = compatibleModels(result.rows, configured);
    } else {
      models = filterAdvertisedModels(provider, getProviderModels(alias))
        .filter(model => !disabled(model.id) && isConnectionModelEnabled(connection, provider, model.id));
    }
    if (!models.length) return NextResponse.json({ error: "No models configured for this provider" }, { status: 400 });
    const results = await runProbeBatch(models, signal, async model => {
      // A model warmup may legitimately rotate an OAuth token; a replacement
      // registration or a database import is not the same diagnostic target.
      const current = await getProviderConnectionById(id);
      signal.throwIfAborted();
      if (!current || !routableAccount(current) || isConnectionPaused(current) || current.provider !== provider
        || (supportsQuotaCaps(provider) && current.quotaCaps != null)
        || current.credentialEpoch !== connection.credentialEpoch || current.apiKey !== connection.apiKey
        || current._writeFence?.importRevision !== connection._writeFence?.importRevision
        || current.providerSpecificData?.baseUrl !== connection.providerSpecificData?.baseUrl
        || !isConnectionModelEnabled(current, provider, model.id)) {
        return { ...metadata(model), ok: false, latencyMs: 0, status: 409, error: "Connection changed during the model test." };
      }
      const result = await pingModelByKind(`${alias}/${model.id}`, model.kind || model.type || "llm", undefined,
        { signal, requiredConnectionId: id });
      return { ...metadata(model), ...result };
    }, (model, error) => {
      const status = signal.aborted ? 499 : timedOut(error) ? 504 : 502;
      return { ...metadata(model), ok: false, latencyMs: 0, status,
        error: status === 499 ? "Model probe cancelled" : status === 504 ? "Model probe timed out" : "Model probe failed" };
    }, true);
    return NextResponse.json({ provider, connectionId: id, results }, { status: signal.aborted ? 499 : 200 });
  } catch (error) {
    if (signal.aborted) return new Response(null, { status: 499 });
    const failure = probeFailure(error);
    return NextResponse.json({ error: failure.error }, { status: failure.statusCode });
  }
}
