import { NextResponse } from "next/server";
import { hasValidCliToken, isAuthenticated } from "@/dashboardGuard";
import { getProviderConnectionById, getCustomModels, getModelAliases, getProviderNodes } from "@/lib/localDb";
import { getDisabledByProvider } from "@/lib/db/index.js";
import { canProbeModelKind, getProviderCustomModelRows, providerModelKinds, providerModelPrefix, validModelKeyPart } from "@/shared/utils/providerCustomModels.js";
import { createDisabledModelMatcher, disabledModelProviderKeys } from "@/shared/utils/disabledModels.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { probeSignal, timedOut } from "@/lib/network/probeResponse.js";
import { readRequestJson, RequestBodyError } from "@/shared/utils/requestJson.js";
import { isConnectionPaused, supportsQuotaCaps } from "@/shared/utils/quotaCaps.js";
import { connectionModelSelection, enabledModelId, isConnectionModelEnabled, routableAccount } from "@/shared/utils/enabledModels.js";
import { getProviderModels, PROVIDER_ID_TO_ALIAS, filterAdvertisedModels, isAdvertisedModel } from "open-sse/config/providerModels.js";
import { modelKind } from "open-sse/providers/models/schema.js";
import { requiresOfficialAgent, officialAgentResponse } from "open-sse/services/antigravityAccess.js";
import { isOpenAICompatibleProvider, isAnthropicCompatibleProvider, isCustomEmbeddingProvider } from "@/shared/constants/providerNodeTypes.js";
import { pingModelByKind } from "@/app/api/models/test/ping";
import { catalogModelAvailable, catalogModelId, compatibleCatalog, probeFailure } from "../test/probeTransport.js";
import { probeSummary, runProbeBatch } from "../test/probeBatch.js";

const MAX_COMPATIBLE_PROBES = 128;
const TARGET_FIELDS = ["baseUrl", "apiType", "prefix", "forceStream", "region", "workspaceId", "chatgptAccountId", "accountId",
  "azureEndpoint", "deployment", "apiVersion", "location", "proxyPoolId", "connectionProxyPoolId", "connectionProxyEnabled",
  "connectionProxyUrl", "connectionNoProxy", "strictProxy", "vercelRelayUrl"];
const validId = id => validModelKeyPart(id) && id === id.trim() && !id.startsWith("/") && !id.endsWith("/");
const capped = connection => supportsQuotaCaps(connection.provider) && connection.quotaCaps != null;
const failure = (error, status) => NextResponse.json({ error }, { status });
const metadata = model => ({ modelId: model.id, name: model.name || model.id, kind: model.kind });
const skipped = (model, error) => ({ ...metadata(model), ok: false, skipped: true, status: 409, latencyMs: 0, error });

// A warmup may renew an OAuth token. An operator replacement, import, changed
// endpoint or route is not the same test target, even when its ID survives.
function sameTarget(current, initial) {
  return current && routableAccount(current) && !isConnectionPaused(current) && !capped(current)
    && current.provider === initial.provider && current.authType === initial.authType
    && current.credentialEpoch === initial.credentialEpoch && current.apiKey === initial.apiKey
    && current._writeFence?.importRevision === initial._writeFence?.importRevision
    && TARGET_FIELDS.every(key => current.providerSpecificData?.[key] === initial.providerSpecificData?.[key]);
}

async function declarations(provider, displayAlias) {
  const [customModels, modelAliases] = await Promise.all([getCustomModels(), getModelAliases()]);
  return getProviderCustomModelRows({ customModels, modelAliases, providerAlias: provider, displayAlias, type: null });
}

// Never take a service kind from an upstream catalog. A saved, typed
// embedding declaration must not become a chat request, or vice versa.
async function configuredModels(connection, prefix, disabled, requested) {
  const { provider } = connection;
  const allowed = providerModelKinds(provider);
  const selected = connectionModelSelection(connection);
  const ids = selected && new Set(selected.map(value => enabledModelId(value, provider, prefix)));
  const defaultKind = isCustomEmbeddingProvider(provider) ? "embedding" : "llm";
  const models = [];
  const declared = new Set();
  for (const row of await declarations(provider, prefix)) {
    declared.add(row.id);
    if (row.caps?.unlisted || !allowed.includes(row.type) || (ids && !ids.has(row.id)) || !validId(row.id) || disabled(row.id)) continue;
    if (!requested || (requested === row.id && row.type === "llm")) models.push({ id: row.id, kind: row.type });
  }
  // Legacy selections may predate the typed model table. Do not promote an
  // unlisted or unsupported declaration via its old selection string.
  if (ids) {
    for (const id of ids) {
      if (!declared.has(id) && validId(id) && !disabled(id) && (!requested || id === requested)) models.push({ id, kind: defaultKind });
    }
  } else if (requested && requested === connection.defaultModel && !declared.has(requested) && !disabled(requested)) {
    models.push({ id: requested, kind: defaultKind });
  }
  return models;
}

// An empty request retains the bulk operation. A nonempty selector must
// identify exactly one chat model; bad input must never expand to Test All.
export async function POST(request, { params }) {
  if (!(await hasValidCliToken(request) || await isAuthenticated(request))) return failure("Unauthorized", 401);
  const { signal } = request;
  try {
    signal.throwIfAborted();
    const body = request.body ? await readRequestJson(request, 64 * 1024) : {};
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => key !== "modelId")
      || (Object.hasOwn(body, "modelId") && !validId(body.modelId))) return failure("Invalid model test selection.", 400);
    const requested = body.modelId;
    const { id } = await params;
    const connection = await getProviderConnectionById(id);
    signal.throwIfAborted();
    if (!connection) return failure("Connection not found", 404);
    const provider = connection.provider;
    if (requiresOfficialAgent(provider)) return officialAgentResponse();
    if (!routableAccount(connection) || isConnectionPaused(connection)) return failure("Connection unavailable for model probes.", 409);
    if (capped(connection)) return failure("Model probes are disabled for connections with quota caps.", 409);
    if (requested && !providerModelKinds(provider).includes("llm")) return failure("Chat is not supported for this provider.", 400);
    const compatible = isOpenAICompatibleProvider(provider) || isAnthropicCompatibleProvider(provider) || isCustomEmbeddingProvider(provider);
    let prefix = PROVIDER_ID_TO_ALIAS[provider] || provider;
    if (compatible) {
      const nodes = await getProviderNodes();
      const node = nodes.find(row => row.id === provider);
      if (!node) return failure("Provider node not found", 404);
      prefix = providerModelPrefix(provider, node.prefix, nodes);
    }
    const [key, ...other] = disabledModelProviderKeys(provider, prefix);
    const readDisabled = async () => createDisabledModelMatcher(provider, await getDisabledByProvider(key, other));
    const disabled = await readDisabled();
    signal.throwIfAborted();
    if (disabled("*") || (requested && (disabled(requested) || !isConnectionModelEnabled(connection, provider, requested)))) {
      return failure("Model probes are disabled for this selection.", 409);
    }
    let models;
    if (compatible) {
      models = await configuredModels(connection, prefix, disabled, requested);
      if (!models.length) return failure("Select models for this connection before testing.", 400);
      if (models.length > MAX_COMPATIBLE_PROBES) return failure(`Select at most ${MAX_COMPATIBLE_PROBES} models before testing this provider.`, 413);
      const deadline = probeSignal(signal);
      const proxy = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
      if (!sameTarget(await getProviderConnectionById(id), connection)) return failure("Connection changed during the model test.", 409);
      deadline.throwIfAborted();
      const result = await compatibleCatalog(connection, { proxy, request, signal: deadline });
      if (!result.valid) return failure(result.error, result.statusCode);
      const candidates = new Set(models.map(model => model.id));
      const listed = new Set();
      for (const row of result.rows) {
        const name = catalogModelId(row);
        if (candidates.has(name) && catalogModelAvailable(row)) listed.add(name);
      }
      for (const model of models) {
        if (!listed.has(model.id)) model.skip = "The catalog did not confirm this model. No inference was sent.";
      }
    } else {
      models = [];
      const seen = new Set();
      for (const model of filterAdvertisedModels(provider, getProviderModels(prefix))) {
        const kind = modelKind(model);
        if ((requested && (model.id !== requested || kind !== "llm")) || disabled(model.id)
          || !isConnectionModelEnabled(connection, provider, model.id)) continue;
        const identity = `${kind}|${model.id}`;
        if (seen.has(identity)) continue;
        seen.add(identity);
        models.push({ id: model.id, name: model.name, kind });
      }
      if (requested && !models.length) {
        const custom = (await declarations(provider, prefix)).find(row => row.id === requested && row.type === "llm" && !row.caps?.unlisted);
        if (custom && isAdvertisedModel(provider, { id: requested, isCustom: true }, undefined, "llm")) models.push({ id: requested, kind: "llm" });
      }
    }
    if (!models.length) return failure("No matching models configured for this provider.", 400);
    const results = await runProbeBatch(models, signal, async model => {
      if (model.skip) return skipped(model, model.skip);
      if (!canProbeModelKind(model.kind)) return skipped(model, "This service has no supported model test.");
      const result = await pingModelByKind(`${prefix}/${model.id}`, model.kind, undefined, {
        signal, requiredConnectionId: id,
        async confirmSelection() {
          const [current, nowDisabled] = await Promise.all([getProviderConnectionById(id), readDisabled()]);
          signal.throwIfAborted();
          return sameTarget(current, connection) && isConnectionModelEnabled(current, provider, model.id) && !nowDisabled(model.id);
        },
      });
      const uncertain = result.status === 429 || result.status === 499 || result.status >= 500;
      return { ...metadata(model), ...result, ...(uncertain && { inconclusive: true }) };
    }, (model, error) => {
      const status = signal.aborted ? 499 : timedOut(error) ? 504 : 502;
      return { ...metadata(model), ok: false, inconclusive: true, latencyMs: 0, status,
        error: status === 499 ? "Model probe cancelled" : status === 504 ? "Model probe timed out" : "Model probe failed" };
    }, true);
    return NextResponse.json({ provider, connectionId: id, results, summary: probeSummary(results) }, {
      status: signal.aborted ? 499 : 200, headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (signal.aborted) return new Response(null, { status: 499 });
    if (error instanceof RequestBodyError) return failure(error.message, error.status);
    const result = probeFailure(error);
    return failure(result.error, result.statusCode);
  }
}
