import { getCustomModels, getProviderConnections } from "@/lib/db/index.js";
import { getDisabledModels } from "@/lib/disabledModelsDb";
import { getCurrentModelsResponse } from "@/lib/modelsResponseCache.js";
import { getModelKind, getModelsByProviderId, isAdvertisedModel, PROVIDER_ID_TO_ALIAS } from "@/shared/constants/models";
import { getProviderAlias } from "@/shared/constants/providers";
import { API_CORS_HEADERS } from "@/shared/utils/cors.js";
import { createDisabledModelMatcher, disabledModelIdsByProvider } from "@/shared/utils/disabledModels.js";
import { canonicalizeProviderId } from "open-sse/providers/identity.js";
import { getReviewedModelMetadata } from "open-sse/providers/metadata/reviewed.js";
import { withDeclaredCapabilities } from "open-sse/providers/capabilities.js";
import { activeProviderConnections, addEnabledModels } from "../../v1/models/providerScope.js";
import { admitsGeminiRoute, admitsNativeAction, COUNT_TOKENS, GEMINI_JSON_METHODS } from "./nativeActions.js";

export const GEMINI_ALLOWED_HEADERS = `${API_CORS_HEADERS["Access-Control-Allow-Headers"]}, X-Goog-Api-Key, X-Goog-Api-Client`;

const GENERATION_METHODS = Object.freeze(["generateContent", "streamGenerateContent"]);
const NATIVE_GENERATION_METHODS = Object.freeze([...GENERATION_METHODS, COUNT_TOKENS]);

function addModel(catalog, provider, row, custom, supportedGenerationMethods) {
  const name = `models/${provider}/${row.id}`;
  if (Object.hasOwn(catalog, name)) return;
  const displayName = row.name || row.id;
  const reviewed = getReviewedModelMetadata(provider, row.id)?.capabilities || {};
  const { maxInput, maxOutput } = withDeclaredCapabilities({
    maxInput: Object.hasOwn(reviewed, "maxInput") ? reviewed.maxInput : row.maxInput ?? row.maxInputTokens,
    maxOutput: Object.hasOwn(reviewed, "maxOutput") ? reviewed.maxOutput : row.maxOutput ?? row.maxOutputTokens,
  }, custom?.caps, provider, row.id);
  catalog[name] = {
    name,
    displayName,
    description: typeof row.description === "string" && row.description ? row.description : `${provider === "gemini" ? "Gemini" : provider} model: ${displayName}`,
    supportedGenerationMethods,
    ...(Number.isSafeInteger(maxInput) && maxInput > 0 ? { inputTokenLimit: maxInput } : {}),
    ...(Number.isSafeInteger(maxOutput) && maxOutput > 0 ? { outputTokenLimit: maxOutput } : {}),
  };
  if (provider === "gemini") {
    const native = `models/${row.id}`;
    if (!Object.hasOwn(catalog, native)) catalog[native] = { ...catalog[name], name: native };
  }
}

const hidden = row => row?.caps?.unlisted === true || row?.unlisted === true;

// Discovery is passive. A compatible chat route is not proof of a native
// tokenizer or embedding account, even if a sibling account can use one.
async function loadCatalog(now) {
  const active = activeProviderConnections(await getProviderConnections());
  const disabled = await getDisabledModels();
  const declarations = new Map();
  for (const row of await getCustomModels()) {
    if (!row?.id) continue;
    const key = `${canonicalizeProviderId(row.providerAlias)}/${getModelKind(row, "llm")}/${row.id}`;
    if (!hidden(declarations.get(key))) declarations.set(key, row);
  }
  const catalog = Object.create(null);
  for (const [providerId, group] of active) {
    const models = getModelsByProviderId(providerId);
    if (!models.length) continue;
    const provider = PROVIDER_ID_TO_ALIAS[providerId] || providerId;
    const outputAlias = group?.primary.providerSpecificData?.prefix || getProviderAlias(providerId);
    // A primary account's private prefix cannot veto a sibling's native
    // methods. The exact account checks its own prefix below.
    const isDisabled = createDisabledModelMatcher(providerId, disabledModelIdsByProvider(disabled, providerId, provider,
      provider === "gemini" ? null : outputAlias));
    if (isDisabled("*")) continue;
    let allowed;
    if (group && !group.unrestricted) {
      allowed = new Set();
      const registered = new Set();
      for (const row of models) registered.add(row.id);
      addEnabledModels(allowed, group.selections, id => registered.has(id), { providerId, outputAlias });
    }
    for (const row of models) {
      const kind = getModelKind(row, "llm");
      if (kind !== "llm" && !(provider === "gemini" && (kind === "image" || kind === "tts" || kind === "embedding"))) continue;
      if ((allowed && !allowed.has(row.id)) || isDisabled(row.id) || !isAdvertisedModel(provider, row, now, kind)) continue;
      const custom = declarations.size && declarations.get(`${providerId}/${kind}/${row.id}`);
      const labeled = declarations.size && outputAlias !== providerId && declarations.get(`${outputAlias}/${kind}/${row.id}`);
      if (hidden(custom) || hidden(labeled)) continue;
      let methods = GENERATION_METHODS;
      if (provider === "gemini") {
        const supported = check => {
          const admits = account => check(account, row.id, kind, disabled);
          return group?.unrestricted?.some(admits) || group?.selections?.some(admits);
        };
        if (supported(admitsNativeAction)) methods = kind === "embedding" ? GEMINI_JSON_METHODS : NATIVE_GENERATION_METHODS;
        else if (kind === "embedding" || kind === "tts" || !supported(admitsGeminiRoute)) continue;
      }
      addModel(catalog, provider, row, custom || labeled, methods);
    }
  }
  return catalog;
}

export async function geminiModelsResponse(id = null) {
  const headers = { "Access-Control-Allow-Origin": "*" };
  try {
    const catalog = await getCurrentModelsResponse("v1beta-models", loadCatalog);
    if (id === null) return Response.json({ models: Object.values(catalog) }, { headers });
    // SDK callers can supply the full resource name returned by models.list.
    // Strip it once, retaining the exact advertised owner and model ID.
    const model = catalog[`models/${id.replace(/^models\//i, "")}`];
    if (model) return Response.json(model, { headers });
    return Response.json({ error: { code: 404, message: "Model not found", status: "NOT_FOUND" } }, { status: 404, headers });
  } catch {
    return Response.json({ error: { code: 503, message: "Model discovery is temporarily unavailable", status: "UNAVAILABLE" } }, { status: 503, headers });
  }
}
