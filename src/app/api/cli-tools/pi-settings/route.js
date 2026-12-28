import os from "node:os";
import path from "node:path";
import { NextResponse } from "next/server";
import { normalizeV1BaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import {
  checkDirectory, CliConfigError, configDirectory, configError, hasCliBinary, isRecord,
  readConfigFile, readSettingsRequest, serializeConfig, writeConfigFiles,
} from "@/lib/cliTools/configFiles.js";
import { savedEditorUrl } from "@/lib/cliTools/editorSettings.js";
import { defaultGatewayKey, selectedKey, usableKey } from "@/lib/cliTools/gatewayKey.js";
import { editJsonConfig, parseJsonConfig } from "@/lib/cliTools/jsonConfig.js";
import { mergePiModels, piModelSelection, visiblePiModels } from "./piModels.js";

const supportedApis = new Set(["openai-completions", "openai-responses"]);
const conflict = () => new CliConfigError("Unsupported Pi provider settings. Review providers.kitsunerouter in models.json before editing.", 409);

function location() {
  const dir = configDirectory("PI_CODING_AGENT_DIR", path.join(os.homedir(), ".pi", "agent"));
  const display = process.env.PI_CODING_AGENT_DIR ? "$PI_CODING_AGENT_DIR/models.json" : "~/.pi/agent/models.json";
  return { file: path.join(dir, "models.json"), display };
}

// Pi resolves !commands and environment interpolation itself. Treat an
// existing reference as opaque; never run, interpolate, copy or return it.
function hasCredential(provider) {
  const key = provider?.apiKey;
  return typeof key === "string" && (usableKey(key) || /^(?:![^\r\n]+|\$(?:\w+|\{\w+\}))$/.test(key));
}

async function readProfile(file, project = false) {
  const snapshot = await readConfigFile(file);
  const document = parseJsonConfig(snapshot);
  const providers = document.config?.providers;
  const provider = providers?.kitsunerouter;
  if ((providers !== undefined && !isRecord(providers)) || (provider !== undefined && !isRecord(provider))
      || (provider?.api !== undefined && !supportedApis.has(provider.api))
      || (provider?.apiKey !== undefined && typeof provider.apiKey !== "string")
      || (provider?.authHeader !== undefined && typeof provider.authHeader !== "boolean")
      || (provider?.baseUrl !== undefined && typeof provider.baseUrl !== "string")) throw conflict();
  const models = visiblePiModels(provider?.models === undefined ? [] : provider.models, project);
  return { snapshot, document, provider, models };
}

export async function GET() {
  try {
    const { file, display } = location();
    const { document, provider, models } = await serializeConfig(file, () => readProfile(file, true));
    const baseUrl = savedEditorUrl(provider?.baseUrl);
    const installed = document.config !== null || hasCliBinary("pi") || await checkDirectory(path.dirname(file));
    const hasSavedCredential = Boolean(baseUrl && hasCredential(provider));
    return NextResponse.json({
      installed, configPath: display, hasSavedCredential, canReset: Boolean(provider),
      hasKitsuneRouter: hasSavedCredential && Boolean(provider.api && models.length),
      settings: { baseUrl, api: provider?.api ?? null, models },
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return configError(error, "Failed to check Pi settings");
  }
}

function checkDestination(provider, endpoint) {
  if (!provider) return;
  const saved = savedEditorUrl(provider.baseUrl);
  if (saved !== endpoint && (provider.baseUrl || provider.apiKey || provider.headers)) {
    throw new CliConfigError("Reset the previous Pi provider or use a separate agent directory before changing gateways.", 409);
  }
  if (provider.oauth !== undefined) throw conflict();
  // A provider-wide bearer token applies to every model *type*, even those
  // not shown in the chat picker. Do not attach it to a per-model destination.
  function check(row) {
    if (!isRecord(row) || (row.baseUrl !== undefined && savedEditorUrl(row.baseUrl) !== endpoint)) throw conflict();
    if (row.headers !== undefined && (!isRecord(row.headers) || !saved || Object.keys(row.headers).some(name =>
      /^(?:authorization|proxy-authorization|cookie|(?:x-)?api-key)$/i.test(name)))) throw conflict();
  }
  check(provider);
  for (const row of provider.models ?? []) check(row);
  for (const field of ["modelOverrides", "imageModelOverrides", "classifierModelOverrides"]) {
    if (provider[field] === undefined) continue;
    if (!isRecord(provider[field])) throw conflict();
    for (const row of Object.values(provider[field])) check(row);
  }
}

export async function POST(request) {
  try {
    const body = await readSettingsRequest(request);
    const endpoint = normalizeV1BaseUrl(body.baseUrl);
    if (!endpoint || !savedEditorUrl(body.baseUrl)) throw new CliConfigError(PROVIDER_NODE_URL_ERROR, 400);
    const selection = piModelSelection(body);
    const key = selectedKey(body.apiKey);
    const preserve = body.preserveCredential ?? false;
    if (typeof preserve !== "boolean" || (preserve && key)) throw new CliConfigError("Keep the saved Pi key or select a new key, not both.", 400);
    const { file } = location();
    await serializeConfig(file, async () => {
      const { snapshot, document, provider } = await readProfile(file);
      checkDestination(provider, endpoint);
      const reuse = !key && hasCredential(provider);
      if (!reuse && !key && provider?.apiKey) {
        // Literal placeholders can be repaired. Unrecognized expressions
        // and malformed local values require an explicit replacement.
        try { selectedKey(provider.apiKey); }
        catch { throw conflict(); }
      }
      if (preserve && !reuse) throw new CliConfigError("The saved Pi key is unavailable. Reload and select a key.", 409);
      const apiKey = reuse ? provider.apiKey : key || await defaultGatewayKey(endpoint);
      if (!reuse && (/^!|\$/u.test(apiKey) || /\p{Cs}/u.test(apiKey))) {
        throw new CliConfigError("Select a literal Pi API key without commands or interpolation.", 400);
      }
      const models = mergePiModels(provider?.models ?? [], selection);
      const next = { api: "openai-completions", authHeader: true, ...provider, baseUrl: endpoint, apiKey, models };
      const config = { ...document.config, providers: { ...document.config?.providers, kitsunerouter: next } };
      await writeConfigFiles([[snapshot, editJsonConfig(document, config)]]);
    });
    return NextResponse.json({ success: true, message: "Pi models saved. Open /model in Pi to reload them." });
  } catch (error) {
    return configError(error, "Failed to update Pi settings");
  }
}

export async function DELETE() {
  try {
    const { file } = location();
    await serializeConfig(file, async () => {
      const { snapshot, document, provider } = await readProfile(file);
      if (!provider) return;
      const providers = { ...document.config.providers };
      delete providers.kitsunerouter;
      await writeConfigFiles([[snapshot, editJsonConfig(document, { ...document.config, providers })]]);
    });
    return NextResponse.json({ success: true, message: "Kitsune Router removed from Pi." });
  } catch (error) {
    return configError(error, "Failed to remove Pi settings");
  }
}
