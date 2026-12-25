import { NextResponse } from "next/server";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseTOML } from "confbox";
import { normalizeProviderNodeBaseUrl, normalizeV1BaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import {
  CliConfigError, configDirectory, configError, hasCliBinary, readConfigFile,
  readSettingsRequest, removeConfigFile, serializeConfig, writeConfigFiles,
} from "@/lib/cliTools/configFiles.js";
import { defaultGatewayKey, selectedKey, usableKey } from "@/lib/cliTools/gatewayKey.js";
import { buildCodewhaleProfile } from "@/shared/utils/codewhaleConfig.js";

const LEGACY_DEFAULT = 'provider = "deepseek"\n';

async function exists(file) {
  try {
    await fs.lstat(file);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function resolveLayout() {
  const home = configDirectory("CODEWHALE_HOME", path.join(os.homedir(), ".codewhale"));
  const configPath = path.join(home, "kitsune-router.toml");
  const installed = await exists(home) || hasCliBinary("codewhale");
  if (!installed && !process.env.CODEWHALE_HOME) {
    const legacyPath = path.join(os.homedir(), ".deepseek", "config.toml");
    if (await exists(legacyPath) || hasCliBinary("deepseek")) {
      return { client: "deepseek", installed: true, configPath: legacyPath };
    }
  }
  return { client: "codewhale", installed, configPath };
}

async function readProfile({ configPath, client }) {
  const file = await readConfigFile(configPath);
  if (file.content === null) return { file, settings: null, managed: false, editable: true };
  let config;
  try {
    config = parseTOML(file.content);
  } catch {
    throw new CliConfigError("Invalid coding client TOML. Correct the profile before trying again.", 409);
  }
  const { base_url: url, api_key: key, model } = config.providers?.openai || {};
  const endpoint = normalizeProviderNodeBaseUrl(url);
  const fields = {};
  if (endpoint) fields.base_url = endpoint;
  if (typeof model === "string") fields.model = model;
  const settings = { "providers.openai": fields };
  if (config.provider === "openai" || config.provider === "deepseek") settings.provider = config.provider;

  // A comment or extra option belongs to the operator, even in the dedicated
  // file. Only the exact generated layout can be replaced or removed.
  const text = file.content.replaceAll("\r\n", "\n");
  const managed = typeof key === "string" && typeof model === "string"
    && text === buildCodewhaleProfile(url, key, model);
  const editable = managed || (client === "deepseek" && text === LEGACY_DEFAULT);
  return { file, settings, managed, editable, endpoint, key };
}

function requireEditable(profile) {
  if (!profile.editable) {
    throw new CliConfigError("This profile contains independent settings. Use Manual Config to merge your changes.", 409);
  }
}

export async function GET() {
  try {
    const layout = await resolveLayout();
    const { settings, managed, key } = await readProfile(layout);
    const configured = managed && usableKey(key);
    return NextResponse.json({
      ...layout, settings, hasKitsuneRouter: configured, hasSavedCredential: configured, canReset: managed,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return configError(error, "Failed to read coding client settings");
  }
}

export async function POST(request) {
  try {
    const { baseUrl, apiKey, model } = await readSettingsRequest(request);
    const endpoint = normalizeV1BaseUrl(baseUrl);
    if (!endpoint) throw new CliConfigError(PROVIDER_NODE_URL_ERROR, 400);
    if (typeof model !== "string" || !model.trim() || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(model)) {
      throw new CliConfigError("Select a valid coding client model.", 400);
    }
    const explicitKey = selectedKey(apiKey);
    const layout = await resolveLayout();
    await serializeConfig(layout.configPath, async () => {
      const profile = await readProfile(layout);
      requireEditable(profile);
      const sameTarget = profile.managed && profile.endpoint === endpoint;
      const key = explicitKey || (sameTarget && usableKey(profile.key) ? profile.key.trim() : await defaultGatewayKey(endpoint));
      if (/\p{Cs}/u.test(key)) throw new CliConfigError("Select a valid API key.", 400);
      await writeConfigFiles([[profile.file, buildCodewhaleProfile(endpoint, key, model.trim())]]);
    });
    return NextResponse.json({ success: true, configPath: layout.configPath });
  } catch (error) {
    return configError(error, "Failed to update coding client settings");
  }
}

export async function DELETE() {
  try {
    const layout = await resolveLayout();
    await serializeConfig(layout.configPath, async () => {
      const profile = await readProfile(layout);
      requireEditable(profile);
      if (!profile.managed) return;
      if (layout.client === "codewhale") await removeConfigFile(profile.file);
      else await writeConfigFiles([[profile.file, LEGACY_DEFAULT]]);
    });
    return NextResponse.json({ success: true });
  } catch (error) {
    return configError(error, "Failed to reset coding client settings");
  }
}
