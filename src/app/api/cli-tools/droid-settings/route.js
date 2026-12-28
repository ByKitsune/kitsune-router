import { NextResponse } from "next/server";
import path from "node:path";
import os from "node:os";
import { normalizeProviderNodeBaseUrl, normalizeV1BaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import { CliConfigError, configError, hasCliBinary, isRecord, readConfigFile, readSettingsRequest, serializeConfig, writeConfigFiles } from "@/lib/cliTools/configFiles.js";
import { editJsonConfig, parseJsonConfig } from "@/lib/cliTools/jsonConfig.js";
import { defaultGatewayKey, selectedKey, usableKey } from "@/lib/cliTools/gatewayKey.js";
import { profileModelDefaults } from "@/lib/cliTools/modelSettings.js";

const settingsPath = () => path.join(os.homedir(), ".factory", "settings.json");
const managed = entry => typeof entry.id === "string" && /^custom:Kitsune Router(?:-\d+)?$/.test(entry.id);
const validModel = value => typeof value === "string" && value.trim() && !/[\p{Cc}\p{Zl}\p{Zp}]|\$\{/u.test(value);
const portableFields = new Set(["model", "id", "index", "baseUrl", "apiKey", "displayName", "provider", "contextWindow", "maxContextLimit", "maxOutputTokens", "noImageSupport"]);
const savedKey = value => usableKey(value) || (typeof value === "string" && /^\$\{[a-z_]\w*\}$/i.test(value));

async function readSettings(file) {
  const snapshot = await readConfigFile(file);
  const document = parseJsonConfig(snapshot);
  const { customModels = [] } = document.config || {};
  if (!Array.isArray(customModels) || !customModels.every(isRecord)) {
    throw new CliConfigError("Invalid customModels in settings.json; refusing to overwrite it.");
  }
  const models = new Map();
  const ids = new Set();
  for (const entry of customModels) {
    if (!managed(entry)) continue;
    if (!validModel(entry.model) || ids.has(entry.id) || models.has(entry.model)
        || (entry.baseUrl != null && typeof entry.baseUrl !== "string") || (entry.apiKey != null && typeof entry.apiKey !== "string")) {
      throw new CliConfigError("Invalid or duplicate Droid model in settings.json; refusing to overwrite it.");
    }
    models.set(entry.model, entry);
    ids.add(entry.id);
  }
  return { snapshot, document, customModels, models, ids };
}

export async function GET() {
  try {
    const { document, models } = await readSettings(settingsPath());
    const headers = { "Cache-Control": "no-store" };
    if (!document.config && !hasCliBinary("droid")) {
      return NextResponse.json({ installed: false, settings: null, message: "Factory Droid CLI is not installed" }, { headers });
    }
    const customModels = Array.from(models.values(), ({ id, model, index, baseUrl }) => ({
      id, model, index: Number.isInteger(index) ? index : 0, baseUrl: normalizeProviderNodeBaseUrl(baseUrl),
    })).sort((a, b) => a.index - b.index);
    return NextResponse.json({
      installed: true,
      settings: document.config ? { customModels } : null,
      hasKitsuneRouter: models.size > 0,
      hasSavedCredential: Boolean(customModels[0]?.baseUrl) && customModels.every(entry =>
        entry.baseUrl === customModels[0].baseUrl && savedKey(models.get(entry.model).apiKey)),
    }, { headers });
  } catch (error) {
    return configError(error, "Failed to check Droid settings.");
  }
}

export async function POST(request) {
  try {
    const { baseUrl, apiKey, model, models = [model], activeModel, preserveCredential } = await readSettingsRequest(request);
    const endpoint = normalizeV1BaseUrl(baseUrl);
    if (!endpoint) throw new CliConfigError(PROVIDER_NODE_URL_ERROR, 400);
    const explicit = selectedKey(apiKey);
    if (!Array.isArray(models) || !models.length || !models.every(validModel)) {
      throw new CliConfigError("Select at least one valid Droid model.", 400);
    }
    const selected = new Set(models.map(value => value.trim()));
    const requested = [...selected];
    if (activeModel !== undefined && activeModel !== "") {
      if (!validModel(activeModel) || !selected.has(activeModel.trim())) {
        throw new CliConfigError("Choose a default model from the selected Droid models.", 400);
      }
      const index = requested.indexOf(activeModel.trim());
      if (index > 0) requested.unshift(...requested.splice(index, 1));
    }

    const file = settingsPath();
    await serializeConfig(file, async () => {
      const { snapshot, document, customModels, models: previous, ids } = await readSettings(file);
      const other = customModels.filter(entry => !managed(entry));
      // Droid permits a separate credential on every model. Keep each one in
      // place; a new model may inherit only an unambiguous same-target key.
      const keys = new Map();
      const candidates = new Set();
      for (const entry of previous.values()) {
        if (selected.has(entry.model) && entry.apiKeyHelper) {
          throw new CliConfigError("A Droid model uses a custom key helper. Review its authentication in settings.json first.", 409);
        }
        if (normalizeProviderNodeBaseUrl(entry.baseUrl) !== endpoint) {
          if (selected.has(entry.model) && Object.keys(entry).some(field => !portableFields.has(field))) {
            throw new CliConfigError("A Droid model has custom settings for another endpoint. Review them in settings.json before changing gateways.", 409);
          }
        } else if (!explicit && savedKey(entry.apiKey)) {
          keys.set(entry.model, entry.apiKey.trim());
          // A reference belongs to this model, not to newly added models.
          if (usableKey(entry.apiKey)) candidates.add(entry.apiKey.trim());
        }
      }
      if (preserveCredential === true && (!keys.size || keys.size !== previous.size)) {
        throw new CliConfigError("The saved Droid keys are no longer available for this gateway. Select a key and retry.", 409);
      }
      if (!explicit && keys.size && requested.some(name => previous.has(name) && !keys.has(name) && savedKey(previous.get(name).apiKey))) {
        throw new CliConfigError("Droid models use different gateways. Select a key to change their endpoints.", 409);
      }
      let fallback = explicit;
      if (!explicit && requested.some(name => !keys.has(name))) {
        if (candidates.size > 1 || (keys.size && !candidates.size)) throw new CliConfigError("Select a key for the new Droid models.", 409);
        fallback = candidates.values().next().value || await defaultGatewayKey(endpoint);
      }
      let nextId = 0;
      const owned = requested.map((name, index) => {
        const saved = previous.get(name);
        const { input, maxTokens } = profileModelDefaults(name);
        while (ids.has(`custom:Kitsune Router-${nextId}`)) nextId++;
        return {
          displayName: name, provider: "generic-chat-completion-api",
          ...(maxTokens && { maxOutputTokens: maxTokens }),
          ...(input && { noImageSupport: !input.includes("image") }),
          ...saved, model: name, id: saved?.id || `custom:Kitsune Router-${nextId++}`,
          index: activeModel === "" ? other.length + index : index,
          baseUrl: endpoint, apiKey: keys.get(name) || fallback,
        };
      });
      const updated = activeModel === "" ? [...other, ...owned] : [...owned, ...other];
      const settings = { ...document.config, customModels: updated };
      await writeConfigFiles([[snapshot, editJsonConfig(document, settings)]]);
    });
    return NextResponse.json({ success: true, message: "Factory Droid settings applied." });
  } catch (error) {
    return configError(error, "Failed to update Droid settings.");
  }
}

export async function DELETE() {
  try {
    const file = settingsPath();
    await serializeConfig(file, async () => {
      const { snapshot, document, customModels, models } = await readSettings(file);
      if (!models.size) return;
      const settings = { ...document.config, customModels: customModels.filter(entry => !managed(entry)) };
      if (!settings.customModels.length) delete settings.customModels;
      await writeConfigFiles([[snapshot, editJsonConfig(document, settings)]]);
    });
    return NextResponse.json({ success: true, message: "Kitsune Router models removed from Droid." });
  } catch (error) {
    return configError(error, "Failed to reset Droid settings.");
  }
}
