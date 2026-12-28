import { NextResponse } from "next/server";
import { applyReviewedCapabilities, getReviewedModelMetadata } from "open-sse/providers/metadata/reviewed.js";
import { getModelAliases, setModelAlias, getCustomModels, getProviderConnections, getProviderNodes } from "@/models";
import { getDisabledModels } from "@/lib/disabledModelsDb";
import { createDisabledModelMatcher, disabledModelIdsByProvider } from "@/shared/utils/disabledModels.js";
import { getProviderAlias, isCustomEmbeddingProvider } from "@/shared/constants/providers";
import { getModelKind, getModelsByProviderId, isAdvertisedModel, PROVIDER_MODELS } from "@/shared/constants/models";
import { declaredModelCaps, providerModelKinds, providerModelPrefix, validModelKeyPart } from "@/shared/utils/providerCustomModels.js";
import { hasAccountModelAllowlist } from "@/shared/utils/enabledModels.js";
import { isConnectionPaused } from "@/shared/utils/quotaCaps.js";
import { memberId } from "../v1/models/comboLimits.js";
import { declarationForKind, indexDeclaration } from "../v1/models/modelDeclarations.js";
import { activeProviderConnections, addEnabledModels } from "../v1/models/providerScope.js";
import { canonicalizeProviderId } from "open-sse/providers/identity.js";
import { capabilitiesFromServiceKind, getCapabilitiesForModel, withDeclaredCapabilities } from "open-sse/providers/capabilities.js";
import { getCapabilityVerification } from "open-sse/providers/metadata/modelsDevCapabilityResolution.js";

const chatKind = kind => kind === "llm" || kind === "imageToText";

// The dashboard is a reference inventory, not a list of available credentials.
// Include saved account selections without probing providers or suppressing
// registry references for users who have not connected an account yet.
export async function GET() {
  try {
    const [modelAliases, disabled, custom, nodes, connections] = await Promise.all([
      getModelAliases(), getDisabledModels(), getCustomModels(), getProviderNodes(), getProviderConnections(),
    ]);
    const accounts = activeProviderConnections(connections.filter(row => !isConnectionPaused(row)));
    const owners = new Map();
    const scopes = new Map();
    for (const node of nodes) {
      const prefix = providerModelPrefix(node.id, node.prefix, nodes);
      owners.set(prefix, node.id);
      scopes.set(node.id, { providerId: node.id, outputAlias: prefix, apiType: node.apiType });
    }
    const owner = token => owners.get(token) || canonicalizeProviderId(token);
    const scopeFor = providerId => {
      let scope = scopes.get(providerId);
      if (!scope) {
        scope = { providerId, outputAlias: getProviderAlias(providerId) };
        scopes.set(providerId, scope);
      }
      return scope;
    };
    const aliases = new Map();
    for (const [alias, target] of Object.entries(modelAliases)) {
      const route = memberId(target);
      const slash = route.indexOf("/");
      if (slash > 0) aliases.set(owner(route.slice(0, slash)) + route.slice(slash), alias);
    }
    for (const row of custom) {
      if (!validModelKeyPart(row?.id) || !validModelKeyPart(row.providerAlias)) continue;
      const scope = scopeFor(owner(row.providerAlias));
      indexDeclaration(scope.custom ??= new Map(), row, scope);
    }

    const models = [];
    const now = Date.now();
    function add(scope, provider, id, registered, kind = "llm") {
      const { providerId, outputAlias } = scope;
      if (scope.seen?.has(id)) return;
      const declaration = declarationForKind(scope.custom?.get(id), kind);
      const candidate = declaration ? { id, isCustom: true } : registered || { id };
      if (!isAdvertisedModel(providerId, candidate, now, kind)) return;
      scope.disabled ??= createDisabledModelMatcher(providerId, disabledModelIdsByProvider(disabled, providerId, outputAlias));
      if (scope.disabled(id)) return;
      (scope.seen ??= new Set()).add(id);
      const base = applyReviewedCapabilities({
        ...getCapabilitiesForModel(providerId, id),
        ...(registered && declaredModelCaps(registered)), ...registered?.capabilities, ...registered?.caps,
        ...capabilitiesFromServiceKind(kind),
      }, providerId, id);
      const caps = withDeclaredCapabilities(base, declaration?.caps, providerId, id);
      const metadata = getReviewedModelMetadata(providerId, id);
      models.push({
        provider, model: id, name: declaration?.name && declaration.name !== id ? declaration.name : registered?.name || id,
        fullModel: `${provider}/${id}`, routedModel: `${outputAlias}/${id}`,
        alias: aliases.get(`${providerId}/${id}`) || id, caps,
        metadata: {
          ...metadata,
          capabilityVerification: getCapabilityVerification(providerId, id, caps, metadata, declaration?.caps),
        },
      });
    }

    for (const [provider, rows] of Object.entries(PROVIDER_MODELS)) {
      const scope = scopeFor(canonicalizeProviderId(provider));
      for (const row of rows) {
        const kind = getModelKind(row, "llm");
        if (chatKind(kind)) add(scope, provider, row.id, row, kind);
      }
    }
    for (const scope of scopes.values()) {
      if (!scope.custom || isCustomEmbeddingProvider(scope.providerId)) continue;
      for (const [id, kinds] of scope.custom) {
        const row = kinds.get("llm") || kinds.get("imageToText");
        if (row) add(scope, owners.get(scope.outputAlias) || row.providerAlias, id, null, row.kind);
      }
    }
    for (const [providerId, group] of accounts) {
      if (!group?.selections || !providerModelKinds(providerId).includes("llm")) continue;
      const scope = scopeFor(providerId);
      const ids = new Set();
      const strict = hasAccountModelAllowlist(providerId);
      // Even a hidden registry entry still owns its literal namespace.
      let registered;
      addEnabledModels(ids, group.selections, id => {
        if (!strict && scope.custom?.has(id)) return true;
        registered ??= new Set(getModelsByProviderId(providerId).map(row => row.id));
        return registered.has(id);
      }, scope);
      for (const id of ids) {
        if (scope.seen?.has(id) || scope.custom?.has(id) || !validModelKeyPart(id)) continue;
        const kind = getModelKind({ providerAlias: providerId, id }, "llm");
        if (chatKind(kind)) add(scope, providerId, id, null, kind);
      }
    }
    return NextResponse.json({ models });
  } catch (error) {
    console.log("Error fetching models:", error);
    return NextResponse.json({ error: "Failed to fetch models" }, { status: 500 });
  }
}

// PUT /api/models - Update model alias
export async function PUT(request) {
  try {
    const body = await request.json();
    const { model, alias } = body;

    if (!model || !alias) {
      return NextResponse.json({ error: "Model and alias required" }, { status: 400 });
    }

    const modelAliases = await getModelAliases();

    // Check if alias already exists for different model
    const existingModel = modelAliases[alias] && modelAliases[alias] !== model;

    if (existingModel) {
      return NextResponse.json({ error: "Alias already in use" }, { status: 400 });
    }

    // Update alias
    await setModelAlias(alias, model);

    return NextResponse.json({ success: true, model, alias });
  } catch (error) {
    console.log("Error updating alias:", error);
    return NextResponse.json({ error: "Failed to update alias" }, { status: 500 });
  }
}
