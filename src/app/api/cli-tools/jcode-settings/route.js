import { NextResponse } from "next/server";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { normalizeProviderNodeBaseUrl, normalizeV1BaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import {
  CliConfigError, configDirectory, configError, hasCliBinary, readConfigFile,
  readSettingsRequest, serializeConfig, writeConfigFiles,
} from "@/lib/cliTools/configFiles.js";
import { defaultGatewayKey, selectedKey } from "@/lib/cliTools/gatewayKey.js";
import { isHermesKey as isEnvKey } from "@/lib/cliTools/keySyntax.js";
import { editTerminalToml, parseTerminalToml, requireTables } from "@/lib/cliTools/terminalToml.js";
import { addJcodeModels, jcodeModels, removeJcodeModels, selectJcodeModels } from "./models.js";

const ENV_FILE = "provider-kitsunerouter.env";
const KEY = "JCODE_KITSUNE_ROUTER_API_KEY";
const PROFILE = "providers.kitsunerouter";
const fields = {
  type: "openai-compatible", auth: "bearer", api_key_env: KEY, env_file: ENV_FILE, requires_api_key: true,
};
const invalidEnv = () => new CliConfigError("Cannot safely edit the jcode provider environment. Check for duplicate or malformed assignments.", 409);
const sharedKey = () => new CliConfigError("Another jcode setting uses this provider environment. Use Manual Config to merge your changes.", 409);

function paths() {
  const configDir = configDirectory("XDG_CONFIG_HOME", path.join(os.homedir(), ".config"));
  return {
    configPath: path.join(configDirectory("JCODE_HOME", path.join(os.homedir(), ".jcode")), "config.toml"),
    envPath: path.join(configDir, "jcode", ENV_FILE),
  };
}

async function installedLocally(configPath) {
  if (hasCliBinary("jcode")) return true;
  try {
    return (await fs.lstat(path.dirname(configPath))).isDirectory();
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

function readProfile(text) {
  const config = parseTerminalToml(text);
  const provider = config.providers?.kitsunerouter;
  requireTables(config.providers, provider);
  if ([provider?.base_url, provider?.default_model].some(value => value !== undefined && typeof value !== "string")) {
    throw new CliConfigError("Invalid jcode provider settings. Check config.toml before trying again.", 409);
  }
  const independent = provider && (Object.entries(fields).some(([name, value]) => provider[name] !== undefined && provider[name] !== value)
    || ["api_key", "auth_token", "api_key_command"].some(name => Object.hasOwn(provider, name)));
  const managed = !independent && provider?.api_key_env === KEY && provider.env_file === ENV_FILE;
  return { config, provider, managed, independent, catalog: jcodeModels(text, provider), endpoint: normalizeProviderNodeBaseUrl(provider?.base_url) };
}

// Never rotate a variable referenced by another profile or custom setting.
function referencedElsewhere(config) {
  function references(value) {
    if (typeof value === "string") return value.includes(KEY) || value.includes(ENV_FILE);
    if (!value || typeof value !== "object") return false;
    for (const [name, child] of Object.entries(value)) {
      if (value === config.providers?.kitsunerouter && (name === "env_file" || name === "api_key_env")) continue;
      if (references(child)) return true;
    }
    return false;
  }
  return references(config);
}

// The dedicated env file can also contain operator variables. Edit one literal
// assignment, retaining quoting, comments and spacing on all unrelated lines.
function readEnv(text) {
  const raw = text ?? "# jcode provider environment variables\n";
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const newline = raw.includes("\r\n") ? "\r\n" : "\n";
  const lines = raw.slice(bom.length).split(/\r?\n/);
  let binding;
  let shared = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^[ \t]*(?:#.*)?$/.test(line)) continue;
    const match = /^([ \t]*(?:export[ \t]+)?([A-Za-z_]\w*)[ \t]*=[ \t]*)("(?:[^"\\]|\\.)*"|'[^']*'|[^\s'"#\\]*)([ \t]*(?:#.*)?)$/.exec(line);
    if (!match) throw invalidEnv();
    if (match[2] !== KEY) {
      if (match[3].includes(KEY)) shared = true;
      continue;
    }
    if (binding) throw invalidEnv();
    const value = match[3].replace(/^(["'])(.*)\1$/, "$2");
    let literal;
    try { literal = selectedKey(value); }
    catch { throw invalidEnv(); }
    if (literal && !isEnvKey(value)) throw invalidEnv();
    binding = { index: i, value, prefix: match[1], suffix: match[4] };
  }
  return {
    key: binding?.value, shared,
    update(key) {
      if (key === null) {
        lines.splice(binding.index, 1, ...(binding.suffix ? [binding.suffix.trimStart()] : []));
      } else if (binding) {
        lines[binding.index] = `${binding.prefix}"${key}"${binding.suffix}`;
      } else {
        const line = `${KEY}="${key}"`;
        if (lines.at(-1) === "") lines.splice(-1, 0, line);
        else lines.push(line, "");
      }
      return bom + lines.join(newline);
    },
  };
}

export async function GET() {
  try {
    const { configPath, envPath } = paths();
    return await serializeConfig(configPath, async () => {
      const file = await readConfigFile(configPath);
      const installed = file.content !== null || await installedLocally(configPath);
      const { provider, managed, catalog, endpoint } = readProfile(file.content);
      const env = managed ? readEnv((await readConfigFile(envPath)).content) : null;
      const providers = {};
      if (provider) providers.kitsunerouter = {
        base_url: endpoint, default_model: provider.default_model,
        models: Array.from(catalog.byId.keys(), id => ({ id, managed: catalog.managed.has(id) })),
      };
      const configured = Boolean(endpoint && isEnvKey(env?.key));
      return NextResponse.json({
        installed, config: { providers }, configPath, envPath,
        hasKitsuneRouter: configured && Boolean(provider.default_model?.trim()), hasSavedCredential: configured, canReset: managed,
      }, { headers: { "Cache-Control": "no-store" } });
    });
  } catch (error) {
    return configError(error, "Failed to read jcode settings");
  }
}

export async function POST(request) {
  try {
    const { baseUrl, apiKey, models, removeModels } = await readSettingsRequest(request);
    const endpoint = normalizeV1BaseUrl(baseUrl);
    if (!endpoint) throw new CliConfigError(PROVIDER_NODE_URL_ERROR, 400);
    const { selected, remove } = selectJcodeModels(models, removeModels);
    const explicitKey = selectedKey(apiKey);
    const { configPath, envPath } = paths();
    await serializeConfig(configPath, async () => {
      const file = await readConfigFile(configPath);
      const profile = readProfile(file.content);
      const { config, provider, managed, catalog } = profile;
      if (profile.independent) throw sharedKey();
      // A running client can retain the prior URL while reloading its env
      // file. Two separate renames cannot safely switch that pair in place.
      if (profile.endpoint !== endpoint && provider) {
        if (managed) throw new CliConfigError("Stop jcode and reset the previous provider before changing endpoints.", 409);
        // A reset leaves independent tables (e.g. custom headers) in place.
        // Do not attach them to another destination implicitly.
        if (Object.keys(provider).length) {
          throw new CliConfigError("This jcode profile contains independent settings. Use Manual Config to merge your changes.", 409);
        }
      }
      const defaultModel = selected.values().next().value || provider?.default_model;
      if (!defaultModel?.trim() || remove.has(defaultModel)) throw new CliConfigError("Select a default jcode model.", 400);
      const text = removeJcodeModels(file.content ?? "", provider, catalog, remove);
      const envFile = await readConfigFile(envPath);
      const env = readEnv(envFile.content);
      const saved = managed && isEnvKey(env.key) ? env.key : null;
      if (!managed && isEnvKey(env.key)) throw sharedKey();
      const key = explicitKey || saved || await defaultGatewayKey(endpoint);
      if (!isEnvKey(key)) throw new CliConfigError("Select a single literal API key for jcode.", 400);
      if (key !== env.key && (env.shared || referencedElsewhere(config))) throw sharedKey();
      const updated = editTerminalToml(text, config, {
        [PROFILE]: { ...fields, base_url: endpoint, default_model: defaultModel },
      });
      const next = addJcodeModels(updated, config, catalog, selected);
      const nextEnv = key === env.key ? envFile.content : env.update(key);
      await writeConfigFiles([[envFile, nextEnv], [file, next]]);
    });
    return NextResponse.json({ success: true, message: "jcode configured successfully. Use: jcode --provider-profile kitsunerouter", configPath });
  } catch (error) {
    return configError(error, "Failed to configure jcode");
  }
}

export async function DELETE() {
  try {
    const { configPath, envPath } = paths();
    await serializeConfig(configPath, async () => {
      const file = await readConfigFile(configPath);
      const { config, provider, managed, independent, catalog } = readProfile(file.content);
      if (independent) throw sharedKey();
      if (!managed) return;
      const envFile = await readConfigFile(envPath);
      const env = readEnv(envFile.content);
      const removeKey = env.key !== undefined && !env.shared && !referencedElsewhere(config);
      const remove = Object.fromEntries([...Object.keys(fields), "base_url", "default_model"].map(field => [field, undefined]));
      const text = removeJcodeModels(file.content, provider, catalog);
      const next = editTerminalToml(text, config, { [PROFILE]: remove });
      await writeConfigFiles([[file, next], [envFile, removeKey ? env.update(null) : undefined]]);
    });
    return NextResponse.json({ success: true, message: "Kitsune Router configuration removed from jcode" });
  } catch (error) {
    return configError(error, "Failed to remove jcode settings");
  }
}
