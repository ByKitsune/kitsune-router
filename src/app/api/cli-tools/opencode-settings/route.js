"use server";

import { NextResponse } from "next/server";
import { exec } from "child_process";
import { promisify } from "util";
import os from "os";
import { OpenCodeConfigError, readOpenCodeConfig, updateOpenCodeConfig } from "@/shared/utils/opencodeConfig";
import { applyOpenCodeSelection, explorerDefaults, kitsuneModelId, openCodeBaseUrl, openCodeFields, openCodeModelSelection, openCodeStatus } from "@/shared/utils/opencodeProvider";
import { isTrustedGatewayEndpoint } from "@/lib/cliTools/trustedGatewayEndpoint.js";
import { normalizeProviderNodeBaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";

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

    return NextResponse.json({ installed: true, configPath, ...openCodeStatus(config) });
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

    if (apiKey != null && typeof apiKey !== "string") return NextResponse.json({ error: "Invalid API key" }, { status: 400 });
    const explicitKey = apiKey?.trim();
    const selectedKey = explicitKey && !["sk_kitsunerouter", "sk_9router"].includes(explicitKey) ? explicitKey : null;
    let automaticKey;
    if (!selectedKey && isTrustedGatewayEndpoint(normalizedBaseUrl)) {
      try {
        const { getApiKeys } = await import("@/lib/db/repos/apiKeysRepo.js");
        automaticKey = (await getApiKeys())?.find(key => key.isActive)?.key;
      } catch { /* A local gateway can run without configured API keys. */ }
      automaticKey ||= "sk_kitsunerouter";
    }

    const { getOpenCodeModalities } = await import("@/lib/modelCatalog/openCodeModalities");
    const { configPath } = await updateOpenCodeConfig((config) => {
      const fields = openCodeFields(config);
      const previous = config[fields.providers]?.kitsunerouter?.[fields.settings];
      const sameDestination = normalizeProviderNodeBaseUrl(previous?.baseURL) === normalizedBaseUrl;
      if (!selectedKey && !automaticKey && !sameDestination) {
        throw new OpenCodeConfigError("Select an API key for this endpoint.", 400);
      }
      const useAutomatic = !sameDestination || ["sk_kitsunerouter", "sk_9router"].includes(previous?.apiKey);
      applyOpenCodeSelection(config, selection, normalizedBaseUrl, selectedKey || (useAutomatic && automaticKey), getOpenCodeModalities);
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
