import { NextResponse } from "next/server";
import { CliConfigError, configError, hasCliBinary, readSettingsRequest } from "@/lib/cliTools/configFiles.js";
import { defaultGatewayKey, selectedKey, usableKey } from "@/lib/cliTools/gatewayKey.js";
import { readOpenCodeConfig, updateOpenCodeConfig } from "@/shared/utils/opencodeConfig";
import { applyOpenCodeSelection, explorerDefaults, kitsuneModelId, openCodeBaseUrl, openCodeFields, openCodeModelSelection, openCodeStatus } from "@/shared/utils/opencodeProvider";
import { normalizeProviderNodeBaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";

const noStore = { headers: { "Cache-Control": "no-store" } };

// GET - Check opencode CLI and read current settings
export async function GET() {
  try {
    const { config, configPath } = await readOpenCodeConfig();
    const isInstalled = config !== null || hasCliBinary("opencode");

    if (!isInstalled) {
      return NextResponse.json({
        installed: false,
        config: null,
        message: "OpenCode CLI is not installed",
      }, noStore);
    }

    const status = openCodeStatus(config);
    status.hasKitsuneRouter = Boolean(status.opencode.baseURL);
    return NextResponse.json({ installed: true, configPath, ...status }, noStore);
  } catch (error) {
    return configError(error, "Failed to check OpenCode settings");
  }
}

function checkModelEndpoints(provider, fields, endpoint) {
  function check(settings) {
    for (const url of [settings?.[fields.settings]?.baseURL, settings?.provider?.api]) {
      if (url !== undefined && normalizeProviderNodeBaseUrl(url) !== endpoint) {
        throw new CliConfigError("An OpenCode model specifies a different gateway. Review its endpoint before applying a provider key.", 409);
      }
    }
  }
  for (const model of Object.values(provider.models || {})) {
    check(model);
    if (model?.variants) for (const variant of Object.values(model.variants)) check(variant);
  }
}

// POST - Apply Kitsune Router as openai-compatible provider (multi-model support)
export async function POST(request) {
  try {
    const { baseUrl, apiKey, model, models, activeModel, subagentModel } = await readSettingsRequest(request);

    // Accept either `model` (string, legacy) or `models` (array of strings)
    const modelsArray = Array.isArray(models) ? models : (typeof model === "string" ? [model] : []);

    const normalizedBaseUrl = openCodeBaseUrl(baseUrl);
    if (!normalizedBaseUrl) return NextResponse.json({ error: PROVIDER_NODE_URL_ERROR }, { status: 400 });
    const selection = openCodeModelSelection(modelsArray, activeModel, subagentModel);
    if (!selection) return NextResponse.json({ error: "At least one model is required" }, { status: 400 });

    const explicitKey = selectedKey(apiKey);
    const unsafe = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]|\$\{|\{(?:file|env):/iu;
    if (unsafe.test(baseUrl) || selection.ids.some(id => unsafe.test(id))) {
      throw new CliConfigError("Use literal OpenCode settings without variable references or control characters.", 400);
    }
    const { configPath } = await updateOpenCodeConfig(async (config) => {
      const fields = openCodeFields(config);
      const provider = config[fields.providers]?.kitsunerouter;
      const previous = provider?.[fields.settings];
      const sameDestination = normalizeProviderNodeBaseUrl(previous?.baseURL) === normalizedBaseUrl;
      if (sameDestination) checkModelEndpoints(provider, fields, normalizedBaseUrl);
      const configured = previous?.apiKey == null
        ? Array.isArray(provider?.env) && provider.env.some(name => typeof name === "string" && name.trim())
        : usableKey(previous.apiKey) || (typeof previous.apiKey === "string" && /^\{(?:file|env):[^{}]+\}$/.test(previous.apiKey));
      const key = explicitKey || (sameDestination && configured ? null : await defaultGatewayKey(normalizedBaseUrl));
      const { getOpenCodeModalities } = await import("@/lib/modelCatalog/openCodeModalities");
      applyOpenCodeSelection(config, selection, normalizedBaseUrl, key, getOpenCodeModalities);
    }, { create: true });

    return NextResponse.json({
      success: true,
      message: "OpenCode settings applied successfully!",
      configPath,
    });
  } catch (error) {
    return configError(error, "Failed to apply OpenCode settings");
  }
}

// PATCH - Update specific settings (e.g., clear active model)
export async function PATCH(request) {
  try {
    const { clearActiveModel } = await readSettingsRequest(request);
    const { config } = await updateOpenCodeConfig((config) => {
      // Clear active model but keep models in the list
      if (clearActiveModel === true && kitsuneModelId(config.model, openCodeFields(config))) {
        delete config.model;
      }
    });
    if (!config) {
      return NextResponse.json({ success: true, message: "No config file found" });
    }

    return NextResponse.json({
      success: true,
      message: "Settings updated",
    });
  } catch (error) {
    return configError(error, "Failed to patch OpenCode settings");
  }
}

// DELETE - Remove Kitsune Router provider or specific models from config
export async function DELETE(request) {
  try {
    const { searchParams } = new URL(request.url);
    const modelToRemove = searchParams.get("model");
    if (modelToRemove !== null && (!modelToRemove.trim() || searchParams.getAll("model").length !== 1)) {
      throw new CliConfigError("Select one model to remove.", 400);
    }
    const { config } = await updateOpenCodeConfig((config) => {
      const fields = openCodeFields(config);
      const providers = config[fields.providers];
      const models = providers?.kitsunerouter?.models;
      if (!providers?.kitsunerouter) return;
      if (modelToRemove) {
        if (!Object.hasOwn(models || {}, modelToRemove)) return;
        delete models[modelToRemove];
      }
      const remaining = modelToRemove ? Object.keys(models || {}) : [];
      if (!remaining.length && providers) delete providers.kitsunerouter;
      const active = kitsuneModelId(config.model, fields);
      if (active && (!remaining.length || active === modelToRemove)) {
        if (remaining.length) config.model = `kitsunerouter/${remaining[0]}`;
        else delete config.model;
      }

      const agents = config[fields.agents];
      const explorer = agents?.explorer;
      const explorerId = kitsuneModelId(explorer?.model, fields);
      if (explorerId && (!remaining.length || explorerId === modelToRemove)) {
        delete explorer.model;
        // Remove generated defaults, but retain user-defined agent settings.
        const onlyDefaults = Object.keys(explorer).every((key) => explorer[key] === explorerDefaults[key]);
        if (onlyDefaults) delete agents.explorer;
        if (Object.keys(agents).length === 0) delete config[fields.agents];
      }
    });
    if (!config) {
      return NextResponse.json({ success: true, message: "No config file to reset" });
    }

    return NextResponse.json({
      success: true,
      message: modelToRemove ? `Model "${modelToRemove}" removed` : "Kitsune Router settings removed from OpenCode",
    });
  } catch (error) {
    return configError(error, "Failed to reset OpenCode settings");
  }
}
