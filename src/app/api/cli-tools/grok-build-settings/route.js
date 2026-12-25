import { NextResponse } from "next/server";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { getCapabilitiesForModel } from "open-sse/providers/capabilities.js";
import { normalizeProviderNodeBaseUrl, normalizeV1BaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import {
  CliConfigError, configError, hasCliBinary, isRecord, readConfigFile,
  readSettingsRequest, serializeConfig, writeConfigFiles,
} from "@/lib/cliTools/configFiles.js";
import { defaultGatewayKey, selectedKey, usableKey } from "@/lib/cliTools/gatewayKey.js";
import {
  applyGrokBuildConfig, getGrokSubagentSlot, GROK_MAIN_MODEL_SLOT, GROK_SUBAGENT_TYPES,
  parseGrokBuildConfig, readGrokBuildToml, resetGrokBuildConfig,
} from "@/lib/grokBuildConfig.js";

const getConfigPath = () => path.join(os.homedir(), ".grok", "config.toml");

async function hasLocalBinary() {
  if (hasCliBinary("grok")) return true;
  try {
    const bin = path.join(os.homedir(), ".grok", "bin", process.platform === "win32" ? "grok.exe" : "grok");
    return (await fs.stat(bin)).isFile();
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

function modelName(value) {
  if (typeof value !== "string" || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value)) {
    throw new CliConfigError("Select a valid Grok Build model.", 400);
  }
  return value.trim();
}

function contextFor(value, model, saved) {
  if (value != null) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new CliConfigError("Invalid context window.", 400);
    return value;
  }
  if (saved?.model === model && saved.context_window) return saved.context_window;
  const slash = model.indexOf("/");
  const provider = slash > 0 ? model.slice(0, slash) : null;
  const modelId = slash > 0 ? model.slice(slash + 1) : model;
  return getCapabilitiesForModel(provider, modelId).contextWindow;
}

function savedKey(slot, endpoint) {
  return normalizeProviderNodeBaseUrl(slot?.base_url) === endpoint && usableKey(slot.api_key) ? slot.api_key.trim() : null;
}

function visibleModel(slot) {
  if (!slot) return null;
  return { base_url: normalizeProviderNodeBaseUrl(slot.base_url), model: slot.model, context_window: slot.context_window };
}

export async function GET() {
  try {
    const configPath = getConfigPath();
    const { content } = await readConfigFile(configPath);
    const installed = content !== null || await hasLocalBinary();
    const { model, subagentModels } = parseGrokBuildConfig(content);
    const settings = { model: visibleModel(model), subagentModels: {} };
    for (const type of GROK_SUBAGENT_TYPES) settings.subagentModels[type] = visibleModel(subagentModels[type]);
    const configured = Boolean(settings.model?.base_url && usableKey(model.api_key));
    return NextResponse.json({
      installed, settings: installed ? settings : null, configPath,
      hasKitsuneRouter: configured, hasSavedCredential: configured, canReset: Boolean(model?.base_url),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return configError(error, "Failed to check Grok Build settings");
  }
}

export async function POST(request) {
  try {
    const { baseUrl, apiKey, model, contextWindow, subagentModels } = await readSettingsRequest(request);
    const endpoint = normalizeV1BaseUrl(baseUrl);
    if (!endpoint) throw new CliConfigError(PROVIDER_NODE_URL_ERROR, 400);
    const selectedModel = modelName(model);
    if (!selectedModel) throw new CliConfigError("Select a Grok Build model.", 400);
    if (subagentModels !== undefined && (!isRecord(subagentModels)
        || Object.keys(subagentModels).some(type => !GROK_SUBAGENT_TYPES.includes(type)))) {
      throw new CliConfigError("Invalid Grok Build subagent models.", 400);
    }
    const explicitKey = selectedKey(apiKey);
    const configPath = getConfigPath();
    await serializeConfig(configPath, async () => {
      const snapshot = await readConfigFile(configPath);
      const text = snapshot.content ?? "";
      const config = readGrokBuildToml(text);
      const main = config.model?.[GROK_MAIN_MODEL_SLOT];
      const selections = subagentModels === undefined ? undefined : {};
      for (const [type, entry] of Object.entries(subagentModels ?? {})) {
        const name = modelName(typeof entry === "string" ? entry : entry?.model);
        if (!name) continue;
        const saved = config.model?.[getGrokSubagentSlot(type)];
        selections[type] = {
          model: name, contextWindow: contextFor(entry.contextWindow, name, saved),
          apiKey: explicitKey || savedKey(saved, endpoint),
        };
      }
      const next = applyGrokBuildConfig(text, {
        baseUrl: endpoint, model: selectedModel, contextWindow: contextFor(contextWindow, selectedModel, main),
        apiKey: explicitKey || savedKey(main, endpoint) || await defaultGatewayKey(endpoint),
        subagentModels: selections,
      }, config);
      await writeConfigFiles([[snapshot, next]]);
    });
    return NextResponse.json({ success: true, configPath, modelSlot: GROK_MAIN_MODEL_SLOT });
  } catch (error) {
    return configError(error, "Failed to update Grok Build settings");
  }
}

export async function DELETE() {
  try {
    const configPath = getConfigPath();
    await serializeConfig(configPath, async () => {
      const snapshot = await readConfigFile(configPath);
      if (snapshot.content === null) return;
      const next = resetGrokBuildConfig(snapshot.content);
      if (next !== snapshot.content) await writeConfigFiles([[snapshot, next]]);
    });
    return NextResponse.json({ success: true, message: "Kitsune Router model slots removed from Grok Build" });
  } catch (error) {
    return configError(error, "Failed to reset Grok Build settings");
  }
}
