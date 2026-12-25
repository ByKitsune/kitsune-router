import { NextResponse } from "next/server";
import os from "node:os";
import path from "node:path";
import { CliConfigError, configError, hasCliBinary, readConfigFile, serializeConfig, writeConfigFiles } from "@/lib/cliTools/configFiles.js";
import { checkEditorAuth, editorCredential, ownedEditorEndpoint, readEditorSelection, savedEditorUrl, validEditorModel } from "@/lib/cliTools/editorSettings.js";
import { usableKey } from "@/lib/cliTools/gatewayKey.js";
import { editJsonConfig, parseJsonConfig } from "@/lib/cliTools/jsonConfig.js";

// Cline reads the base and key from separate files. Serialize the pair, and
// parse both documents before publishing any part of a change.
function withProfile(callback) {
  const dir = path.join(os.homedir(), ".cline", "data");
  const file = path.join(dir, "globalState.json");
  return serializeConfig(file, async () => {
    const [globalFile, secretFile] = await Promise.all([readConfigFile(file), readConfigFile(path.join(dir, "secrets.json"))]);
    const globalDoc = parseJsonConfig(globalFile);
    const secretDoc = parseJsonConfig(secretFile);
    const state = globalDoc.config ?? {};
    const secrets = secretDoc.config ?? {};
    if ([state.actModeApiProvider, state.planModeApiProvider, state.openAiBaseUrl, state.openAiModelId,
      state.planModeOpenAiModelId, secrets.openAiApiKey].some(value => value != null && typeof value !== "string")) {
      throw new CliConfigError("Invalid Cline OpenAI settings; refusing to overwrite them.", 409);
    }
    checkEditorAuth(secrets.openAiApiKey, state.openAiHeaders);
    if (state.openAiCustomHeaders) checkEditorAuth(null, state.openAiCustomHeaders);
    if (state.openAiApiKey) throw new CliConfigError("Cline has an additional OpenAI key in globalState.json. Resolve it before editing.", 409);
    const customHeaders = [state.openAiHeaders, state.openAiCustomHeaders].some(headers => headers && Object.keys(headers).length);
    const base = savedEditorUrl(state.openAiBaseUrl);
    const currentUrl = base && `${base}/v1`;
    const active = state.actModeApiProvider === "openai" || state.planModeApiProvider === "openai";
    const owned = ownedEditorEndpoint(state, currentUrl) && active;
    const installed = globalDoc.config !== null || secretDoc.config !== null;
    const save = (nextState, nextSecrets, reset = false) => {
      const settings = [globalFile, editJsonConfig(globalDoc, nextState)];
      const credentials = [secretFile, reset && !secretDoc.config ? undefined : editJsonConfig(secretDoc, nextSecrets)];
      // Reset removes the credential before detaching the configured URL.
      return writeConfigFiles(reset ? [credentials, settings] : [settings, credentials]);
    };
    return callback({ state, secrets, currentUrl, active, owned, installed, customHeaders, save });
  });
}

export async function GET() {
  try {
    const status = await withProfile(({ state, secrets, currentUrl, owned, installed }) => {
      const model = state.planModeApiProvider === "openai" && state.actModeApiProvider !== "openai"
        ? state.planModeOpenAiModelId : state.openAiModelId;
      const currentModel = validEditorModel(model) ? model : null;
      const hasSavedCredential = Boolean(currentUrl && usableKey(secrets.openAiApiKey));
      return {
        installed: installed || hasCliBinary("cline"), currentUrl, currentModel, hasSavedCredential,
        hasKitsuneRouter: Boolean(owned && currentModel && hasSavedCredential), canReset: owned,
      };
    });
    return NextResponse.json(status, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return configError(error, "Failed to check Cline settings");
  }
}

const available = (provider, active) => provider === "openai" || (!active && (!provider || provider === "cline"));

export async function POST(request) {
  try {
    const selection = await readEditorSelection(request);
    await withProfile(async ({ state, secrets, currentUrl, active, customHeaders, save }) => {
      // Changing the URL and key via separate renames would briefly expose one
      // destination's key to the other, even with rollback on I/O failure.
      if ((state.openAiBaseUrl && currentUrl !== selection.endpoint)
        || (!currentUrl && (usableKey(secrets.openAiApiKey) || customHeaders))) {
        throw new CliConfigError("Cline already has OpenAI credentials or settings for another endpoint. Stop Cline and reset that profile before switching.", 409);
      }
      const act = available(state.actModeApiProvider, active);
      const plan = available(state.planModeApiProvider, active);
      if (!act && !plan) throw new CliConfigError("Cline uses other providers in both modes. Select OpenAI in a mode first.", 409);
      const apiKey = await editorCredential(selection, currentUrl, secrets.openAiApiKey);
      const [model] = selection.models;
      const next = { ...state, openAiBaseUrl: selection.endpoint.slice(0, -3) };
      if (selection.key) next.kitsuneRouterEndpoint = selection.endpoint;
      if (act) {
        next.actModeApiProvider = "openai";
        next.openAiModelId = model;
      }
      if (plan) {
        next.planModeApiProvider = "openai";
        if (!act || !state.planModeOpenAiModelId || state.planModeOpenAiModelId === state.openAiModelId) {
          next.planModeOpenAiModelId = model;
        }
      }
      await save(next, { ...secrets, openAiApiKey: apiKey });
    });
    return NextResponse.json({ success: true, message: "Cline settings applied." });
  } catch (error) {
    return configError(error, "Failed to update Cline settings");
  }
}

export async function DELETE() {
  try {
    await withProfile(async ({ state, secrets, owned, customHeaders, save }) => {
      if (!owned) return;
      if (customHeaders) {
        throw new CliConfigError("Cline has additional OpenAI authentication settings. Remove them before resetting the endpoint.", 409);
      }
      const next = { ...state };
      delete next.openAiBaseUrl;
      delete next.kitsuneRouterEndpoint;
      if (state.actModeApiProvider === "openai") {
        next.actModeApiProvider = "cline";
        delete next.openAiModelId;
      }
      if (state.planModeApiProvider === "openai") {
        next.planModeApiProvider = "cline";
        delete next.planModeOpenAiModelId;
      }
      const nextSecrets = { ...secrets };
      delete nextSecrets.openAiApiKey;
      await save(next, nextSecrets, true);
    });
    return NextResponse.json({ success: true, message: "Kitsune Router settings removed from Cline." });
  } catch (error) {
    return configError(error, "Failed to reset Cline settings");
  }
}
