import { NextResponse } from "next/server";
import os from "node:os";
import path from "node:path";
import { CliConfigError, configDirectory, configError, hasCliBinary, isRecord, readConfigFile, serializeConfig, writeConfigFiles } from "@/lib/cliTools/configFiles.js";
import { checkEditorAuth, editorCredential, ownedEditorEndpoint, readEditorSelection, savedEditorUrl, validEditorModel, vsCodeUserFile } from "@/lib/cliTools/editorSettings.js";
import { usableKey } from "@/lib/cliTools/gatewayKey.js";
import { editJsonConfig, parseJsonConfig } from "@/lib/cliTools/jsonConfig.js";

const PROVIDER = "kilocode.customProvider";
const MODEL = "kilocode.defaultModel";

function withProfile(callback) {
  const root = configDirectory("XDG_DATA_HOME", path.join(os.homedir(), ".local", "share"));
  const file = path.join(root, "kilo", "auth.json");
  return serializeConfig(file, async () => {
    const [authFile, codeFile] = await Promise.all([readConfigFile(file), readConfigFile(vsCodeUserFile("settings.json"))]);
    const authDoc = parseJsonConfig(authFile);
    const codeDoc = parseJsonConfig(codeFile);
    const auth = authDoc.config ?? {};
    const names = ["openai-compatible", "kitsunerouter"].filter(name => Object.hasOwn(auth, name));
    if (names.length > 1) throw new CliConfigError("Both Kilo providers are configured. Choose one provider in auth.json before editing.", 409);
    const name = names[0] || "openai-compatible";
    const entry = auth[name];
    if (entry !== undefined && (!isRecord(entry) || (entry.type && entry.type !== "api-key")
      || [entry.apiKey, entry.baseUrl, entry.baseURL, entry.model].some(value => value != null && typeof value !== "string")
      || (entry.baseUrl !== undefined && entry.baseURL !== undefined && savedEditorUrl(entry.baseUrl) !== savedEditorUrl(entry.baseURL))
      || entry.key || entry.token || entry.auth || entry.access || entry.refresh || entry.url || entry.endpoint)) {
      throw new CliConfigError("Ambiguous or unsupported Kilo credentials in auth.json. Check the provider before editing.", 409);
    }
    if (entry) checkEditorAuth(entry.apiKey, entry.headers);
    const currentUrl = savedEditorUrl(entry?.baseUrl ?? entry?.baseURL);
    const owned = ownedEditorEndpoint(entry, currentUrl);
    const code = codeDoc.config;
    const extension = code?.[PROVIDER];
    // A different VS Code provider, destination or key is a separate client,
    // even when its display name happens to match this integration.
    const paired = Boolean(owned && extension?.name === "Kitsune Router" && savedEditorUrl(extension.baseURL) === currentUrl
      && usableKey(entry.apiKey) && extension.apiKey === entry.apiKey && Object.keys(extension).length === 3);
    const canSyncExtension = Boolean(code && (paired || (extension === undefined && code[MODEL] === undefined)));
    const save = (nextAuth, nextCode) => writeConfigFiles([
      [authFile, editJsonConfig(authDoc, nextAuth)],
      [codeFile, nextCode && editJsonConfig(codeDoc, nextCode)],
    ]);
    return callback({ auth, installed: authDoc.config !== null, name, entry, currentUrl, owned, code, paired, canSyncExtension, save });
  });
}

export async function GET() {
  try {
    const status = await withProfile(({ installed, entry, currentUrl, owned, paired, canSyncExtension }) => {
      const currentModel = validEditorModel(entry?.model) ? entry.model : null;
      const hasSavedCredential = Boolean(currentUrl && usableKey(entry.apiKey));
      return {
        installed: installed || hasCliBinary("kilo"), currentUrl, currentModel, hasSavedCredential,
        hasKitsuneRouter: Boolean(owned && currentModel && hasSavedCredential), canReset: owned,
        canSyncExtension, syncExtension: paired,
      };
    });
    return NextResponse.json(status, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return configError(error, "Failed to check Kilo Code settings");
  }
}

export async function POST(request) {
  try {
    const selection = await readEditorSelection(request);
    if (selection.syncExtension !== undefined && typeof selection.syncExtension !== "boolean") {
      throw new CliConfigError("Choose whether to update the Kilo Code extension.", 400);
    }
    await withProfile(async ({ auth, name, entry, currentUrl, code, paired, canSyncExtension, save }) => {
      if (entry && currentUrl !== selection.endpoint && (entry.baseUrl || entry.baseURL || usableKey(entry.apiKey) || entry.headers)) {
        throw new CliConfigError("This Kilo provider belongs to another endpoint. Reset it or use a separate profile before switching.", 409);
      }
      const sync = selection.syncExtension ?? paired;
      if (sync && (!canSyncExtension || (!paired && !selection.key))) {
        throw new CliConfigError("Select a key and an unused Kilo extension profile before linking VS Code.", 409);
      }
      const apiKey = await editorCredential(selection, currentUrl, entry?.apiKey);
      const [model] = selection.models;
      const next = { ...entry, type: "api-key", apiKey, model };
      if (next.baseURL !== undefined) next.baseURL = selection.endpoint;
      if (next.baseUrl !== undefined || next.baseURL === undefined) next.baseUrl = selection.endpoint;
      if (selection.key) next.kitsuneRouterEndpoint = selection.endpoint;
      let nextCode;
      if (sync) {
        nextCode = { ...code, [PROVIDER]: { ...code[PROVIDER], name: "Kitsune Router", baseURL: selection.endpoint, apiKey } };
        if (!paired || code[MODEL] === entry.model) nextCode[MODEL] = model;
      }
      await save({ ...auth, [name]: next }, nextCode);
    });
    return NextResponse.json({ success: true, message: "Kilo Code settings applied." });
  } catch (error) {
    return configError(error, "Failed to update Kilo Code settings");
  }
}

export async function DELETE() {
  try {
    await withProfile(async ({ auth, name, entry, owned, code, paired, save }) => {
      if (!owned) return;
      const next = { ...auth };
      delete next[name];
      let nextCode;
      if (paired) {
        nextCode = { ...code };
        delete nextCode[PROVIDER];
        if (nextCode[MODEL] === entry.model) delete nextCode[MODEL];
      }
      await save(next, nextCode);
    });
    return NextResponse.json({ success: true, message: "Kitsune Router settings removed from Kilo Code." });
  } catch (error) {
    return configError(error, "Failed to reset Kilo Code settings");
  }
}
