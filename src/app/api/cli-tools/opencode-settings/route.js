"use server";

import { NextResponse } from "next/server";
import { exec } from "child_process";
import { promisify } from "util";
import os from "os";
import { OpenCodeConfigError, readOpenCodeConfig, updateOpenCodeConfig } from "@/shared/utils/opencodeConfig";
import { applyOpenCodeSelection, explorerDefaults, kitsuneModelId, openCodeBaseUrl, openCodeFields, openCodeModelSelection } from "@/shared/utils/opencodeProvider";
import { PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";

const execAsync = promisify(exec);

const errorResponse = (error, fallback) => NextResponse.json({
  error: error instanceof OpenCodeConfigError ? error.message : fallback,
}, { status: error instanceof OpenCodeConfigError ? error.status : 500 });

// A readable config also counts as installed; binary detection is the fallback.
const checkOpenCodeInstalled = async () => {
  try {
    const isWindows = os.platform() === "win32";
    const command = isWindows ? "where opencode" : "which opencode";
    const env = isWindows
      ? { ...process.env, PATH: `${process.env.APPDATA}\\npm;${process.env.PATH}` }
      : process.env;
    await execAsync(command, { windowsHide: true, env });
    return true;
  } catch {
    return false;
  }
};

// GET - Check opencode CLI and read current settings
export async function GET() {
  try {
    const { config, configPath } = await readOpenCodeConfig();
    const isInstalled = config !== null || await checkOpenCodeInstalled();

    if (!isInstalled) {
      return NextResponse.json({
        installed: false,
        config: null,
        message: "OpenCode CLI is not installed",
      });
    }

    const fields = openCodeFields(config);
    const providerConfig = config?.[fields.providers]?.kitsunerouter;
    const modelMap = providerConfig?.models || {};

    return NextResponse.json({
      installed: true,
      config,
      hasKitsuneRouter: !!providerConfig,
      configPath,
      opencode: {
        models: Object.keys(modelMap),
        activeModel: kitsuneModelId(config?.model, fields),
        subagentModel: kitsuneModelId(config?.[fields.agents]?.explorer?.model, fields),
        baseURL: providerConfig?.[fields.settings]?.baseURL || null,
      },
    });
  } catch (error) {
    console.log("Error checking opencode settings:", error);
    return errorResponse(error, "Failed to check opencode settings");
  }
}

// POST - Apply Kitsune Router as openai-compatible provider (multi-model support)
export async function POST(request) {
  try {
    const { baseUrl, apiKey, model, models, activeModel, subagentModel } = await request.json();

    // Accept either `model` (string, legacy) or `models` (array of strings)
    const modelsArray = Array.isArray(models) ? models.slice() : (typeof model === "string" ? [model] : []);

    const normalizedBaseUrl = openCodeBaseUrl(baseUrl);
    if (!normalizedBaseUrl) return NextResponse.json({ error: PROVIDER_NODE_URL_ERROR }, { status: 400 });
    const selection = openCodeModelSelection(modelsArray, activeModel, subagentModel);
    if (!selection) return NextResponse.json({ error: "At least one model is required" }, { status: 400 });

    let keyToUse = apiKey;
    if (!keyToUse || keyToUse === "sk_kitsunerouter" || keyToUse === "sk_9router") {
      try {
        const { getApiKeys } = await import("@/lib/db/repos/apiKeysRepo.js");
        const keys = await getApiKeys();
        const active = keys?.filter(k => k.isActive);
        keyToUse = active?.length > 0 ? active[0].key : (keyToUse || "sk_kitsunerouter");
      } catch {
        keyToUse = keyToUse || "sk_kitsunerouter";
      }
    }

    const { getOpenCodeModalities } = await import("@/lib/modelCatalog/openCodeModalities");
    const { configPath } = await updateOpenCodeConfig((config) => {
      applyOpenCodeSelection(config, selection, normalizedBaseUrl, keyToUse, getOpenCodeModalities);
    }, { create: true });

    return NextResponse.json({
      success: true,
      message: "OpenCode settings applied successfully!",
      configPath,
    });
  } catch (error) {
    console.log("Error applying opencode settings:", error);
    return errorResponse(error, "Failed to apply settings");
  }
}

// PATCH - Update specific settings (e.g., clear active model)
export async function PATCH(request) {
  try {
    const { clearActiveModel } = await request.json();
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
    console.log("Error patching opencode settings:", error);
    return errorResponse(error, "Failed to patch settings");
  }
}

// DELETE - Remove Kitsune Router provider or specific models from config
export async function DELETE(request) {
  try {
    const { searchParams } = new URL(request.url);
    const modelToRemove = searchParams.get("model");
    const { config } = await updateOpenCodeConfig((config) => {
      const fields = openCodeFields(config);
      const providers = config[fields.providers];
      const models = providers?.kitsunerouter?.models;
      if (modelToRemove && models) delete models[modelToRemove];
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
    console.log("Error resetting opencode settings:", error);
    return errorResponse(error, "Failed to reset opencode settings");
  }
}
