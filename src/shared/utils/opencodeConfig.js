import path from "node:path";
import os from "node:os";
import { CliConfigError, configDirectory, isRecord, readConfigFile, serializeConfig, writeConfigFiles } from "@/lib/cliTools/configFiles.js";
import { editJsonConfig, parseJsonConfig } from "@/lib/cliTools/jsonConfig.js";
import { openCodeFields } from "./opencodeProvider.js";

function getConfigDir() {
  return path.join(configDirectory("XDG_CONFIG_HOME", path.join(os.homedir(), ".config")), "opencode");
}

function validateConfig(config) {
  if (!config) return;
  if (Object.hasOwn(config.providers || {}, "kitsunerouter") && Object.hasOwn(config.provider || {}, "kitsunerouter")) {
    throw new CliConfigError("Both provider and providers define kitsunerouter. Select a single provider before editing settings.", 409);
  }
  const fields = openCodeFields(config);
  const providers = config[fields.providers];
  const provider = providers?.kitsunerouter;
  const agents = config[fields.agents];
  for (const section of [providers, provider, provider?.[fields.settings], provider?.models, agents, agents?.explorer]) {
    if (section !== undefined && !isRecord(section)) {
      throw new CliConfigError("Invalid OpenCode provider or agent settings; refusing to overwrite them.", 409);
    }
  }
}

export async function readOpenCodeConfig(configDir = getConfigDir()) {
  const [json, jsonc] = await Promise.all(["opencode.json", "opencode.jsonc"].map(name => readConfigFile(path.join(configDir, name))));
  if (json.content !== null && jsonc.content !== null) {
    throw new CliConfigError("Both opencode.json and opencode.jsonc exist; select a single config before editing settings.", 409);
  }
  const snapshot = jsonc.content === null ? json : jsonc;
  const document = parseJsonConfig(snapshot);
  validateConfig(document.config);
  return { configPath: snapshot.file, config: document.config, document, snapshot, sibling: snapshot === json ? jsonc : json };
}

export async function updateOpenCodeConfig(update, { create = false } = {}) {
  const configDir = getConfigDir();
  return serializeConfig(configDir, async () => {
    const { configPath, document, snapshot, sibling } = await readOpenCodeConfig(configDir);
    if (!document.config && !create) return { configPath, config: null };
    const config = structuredClone(document.config || { $schema: "https://opencode.ai/config.json" });
    await update(config);
    const content = editJsonConfig(document, config);
    if (content !== snapshot.content || create) await writeConfigFiles([[sibling], [snapshot, content]]);
    return { configPath, config };
  });
}
