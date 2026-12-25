import { NextResponse } from "next/server";
import { CliConfigError, configError, isRecord, readConfigFile, serializeConfig, writeConfigFiles } from "@/lib/cliTools/configFiles.js";
import { checkEditorAuth, editorCredential, ownedEditorEndpoint, readEditorSelection, savedEditorUrl, validEditorModel, vsCodeUserFile } from "@/lib/cliTools/editorSettings.js";
import { usableKey } from "@/lib/cliTools/gatewayKey.js";
import { editJsonArrayEntry, parseJsonArrayConfig } from "@/lib/cliTools/jsonConfig.js";

const PROVIDER = "Kitsune Router";
const SUFFIX = "/chat/completions#models.ai.azure.com";

function withProfile(callback) {
  const file = vsCodeUserFile("chatLanguageModels.json");
  return serializeConfig(file, async () => {
    const snapshot = await readConfigFile(file);
    const document = parseJsonArrayConfig(snapshot);
    const providers = document.config ?? [];
    let index = providers.length;
    for (const [i, provider] of providers.entries()) {
      if (!isRecord(provider)) throw new CliConfigError("Invalid Copilot provider array; refusing to overwrite it.", 409);
      if (provider.name !== PROVIDER) continue;
      if (index !== providers.length) throw new CliConfigError("More than one Kitsune Router provider is configured in Copilot. Keep only one before editing.", 409);
      index = i;
    }
    const entry = providers[index];
    const models = new Map();
    let currentUrl = null;
    if (entry) {
      if (entry.vendor !== "azure" || !Array.isArray(entry.models) || !entry.models.length
        || entry.key || entry.token || entry.auth || entry.url || entry.baseUrl || entry.baseURL) {
        throw new CliConfigError("Unsupported Kitsune Router provider in Copilot. Check the vendor and models before editing.", 409);
      }
      checkEditorAuth(entry.apiKey, entry.headers);
      // The provider key is shared by every model. A first-model match alone
      // is not sufficient to authorize reuse, replacement or removal.
      for (const model of entry.models) {
        const url = model?.url;
        const base = typeof url === "string" && url.endsWith(SUFFIX) ? url.slice(0, -SUFFIX.length) : null;
        const endpoint = savedEditorUrl(base);
        if (!isRecord(model) || !validEditorModel(model.id) || model.id !== model.id.trim() || models.has(model.id)
          || !endpoint || !base.endsWith("/v1") || (currentUrl && endpoint !== currentUrl)
          || model.apiKey != null || model.token || model.auth || model.baseUrl || model.baseURL) {
          throw new CliConfigError("Copilot models must use distinct IDs, one credential and one gateway endpoint. Check chatLanguageModels.json.", 409);
        }
        if (model.headers) checkEditorAuth(null, model.headers);
        currentUrl = endpoint;
        models.set(model.id, model);
      }
      if (entry.kitsuneRouterEndpoint !== undefined) ownedEditorEndpoint(entry, currentUrl);
    }
    const save = next => writeConfigFiles([[snapshot, editJsonArrayEntry(document, index, next)]]);
    return callback({ entry, models, currentUrl, save });
  });
}

export async function GET() {
  try {
    const status = await withProfile(({ entry, models, currentUrl }) => {
      const ids = [...models.keys()];
      const hasSavedCredential = usableKey(entry?.apiKey);
      return {
        installed: true, currentUrl, currentModel: ids[0] ?? null, models: ids,
        hasSavedCredential, hasKitsuneRouter: hasSavedCredential, canReset: Boolean(entry),
      };
    });
    return NextResponse.json(status, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return configError(error, "Failed to check Copilot settings");
  }
}

export async function POST(request) {
  try {
    const selection = await readEditorSelection(request, true);
    await withProfile(async ({ entry, models, currentUrl, save }) => {
      if (entry && currentUrl !== selection.endpoint) {
        throw new CliConfigError("Copilot is configured for another endpoint. Reset it before changing destinations.", 409);
      }
      const apiKey = await editorCredential(selection, currentUrl, entry?.apiKey, true);
      const url = selection.endpoint + SUFFIX;
      await save({
        ...entry, name: PROVIDER, vendor: "azure", apiKey, kitsuneRouterEndpoint: selection.endpoint,
        models: selection.models.map(id => models.get(id) ?? {
          id, name: id, url, toolCalling: true, vision: false, maxInputTokens: 128000, maxOutputTokens: 16000,
        }),
      });
    });
    return NextResponse.json({ success: true, message: "Copilot settings applied. Reload VS Code to use the new settings." });
  } catch (error) {
    return configError(error, "Failed to update Copilot settings");
  }
}

export async function DELETE() {
  try {
    await withProfile(({ entry, save }) => entry && save());
    return NextResponse.json({ success: true, message: "Kitsune Router removed from Copilot settings." });
  } catch (error) {
    return configError(error, "Failed to reset Copilot settings");
  }
}
