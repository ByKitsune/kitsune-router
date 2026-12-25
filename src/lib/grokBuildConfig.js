import { CliConfigError } from "./cliTools/configFiles.js";
import { editTerminalToml, parseTerminalToml, requireTables } from "./cliTools/terminalToml.js";
import { normalizeProviderNodeBaseUrl } from "open-sse/utils/providerNodeUrl.js";

export const GROK_MAIN_MODEL_SLOT = "kitsunerouter";
export const GROK_BUILTIN_DEFAULT = "grok-build";
export const GROK_SUBAGENT_TYPES = ["general-purpose", "explore", "plan"];

const UNSET_SENTINEL = "__kitsunerouter_unset__";
const DESCRIPTION = "Routed via Kitsune Router gateway";
const ordinaryFields = new Set(["model", "base_url", "name", "description", "api_backend", "api_key", "context_window"]);
const invalid = () => new CliConfigError("Invalid Grok Build model settings. Check config.toml before trying again.", 409);

export function getGrokSubagentSlot(type) {
  return GROK_SUBAGENT_TYPES.includes(type) ? `${GROK_MAIN_MODEL_SLOT}-${type}` : null;
}

export function readGrokBuildToml(toml) {
  const config = parseTerminalToml(toml);
  requireTables(config.models, config.model, config.subagents, config.subagents?.models);
  for (const type of [null, ...GROK_SUBAGENT_TYPES]) {
    const mapping = type ? config.subagents?.models?.[type] : config.models?.default;
    if (mapping !== undefined && typeof mapping !== "string") throw invalid();
    const slot = config.model?.[type ? getGrokSubagentSlot(type) : GROK_MAIN_MODEL_SLOT];
    requireTables(slot);
    if (!slot) continue;
    for (const key of ordinaryFields) {
      if (slot[key] === undefined) continue;
      if (key === "context_window" ? !Number.isSafeInteger(slot[key]) || slot[key] <= 0 : typeof slot[key] !== "string") throw invalid();
    }
  }
  return config;
}

export function parseGrokBuildConfig(toml) {
  const config = readGrokBuildToml(toml);
  const subagentModels = {};
  const subagentMappings = {};
  for (const type of GROK_SUBAGENT_TYPES) {
    const mapping = config.subagents?.models?.[type] ?? null;
    subagentMappings[type] = mapping;
    subagentModels[type] = mapping === getGrokSubagentSlot(type) ? config.model?.[mapping] ?? null : null;
  }
  return {
    model: config.model?.[GROK_MAIN_MODEL_SLOT] ?? null,
    default: config.models?.default ?? null,
    subagentModels,
    subagentMappings,
  };
}

// Existing installations remember the displaced model in a JSON-quoted TOML
// comment. Never guess which value to restore from duplicate/broken markers.
function readMarker(text, label) {
  const pattern = new RegExp(`^# kitsunerouter-prev-${label}[ \\t]*=[ \\t]*([^\\r\\n]*)\\r?\\n?`, "gm");
  const match = pattern.exec(text);
  if (!match) return null;
  if (pattern.test(text)) throw invalid();
  try {
    const value = JSON.parse(match[1]);
    if (typeof value !== "string") throw invalid();
    return { text: match[0], value };
  } catch { throw invalid(); }
}

function editSlots(text, config, selection) {
  const original = text;
  const edits = {};
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  function update(type, selected) {
    const slot = type ? getGrokSubagentSlot(type) : GROK_MAIN_MODEL_SLOT;
    const table = type ? "subagents.models" : "models";
    const key = type || "default";
    const current = type ? config.subagents?.models?.[type] : config.models?.default;
    const label = type ? `subagent-${type}` : "default";
    const marker = readMarker(text, label);
    const previous = config.model?.[slot];
    const name = type ? `Kitsune Router ${type}` : "Kitsune Router";
    if (!selected) {
      if (marker) text = text.replace(marker.text, "");
      if (current === slot) {
        const restored = marker?.value ?? (type ? UNSET_SENTINEL : GROK_BUILTIN_DEFAULT);
        (edits[table] ??= {})[key] = restored === UNSET_SENTINEL ? undefined : restored;
      }
      // Do not remove an inactive, independently configured model slot.
      if (!previous || (current !== slot && !marker && previous.name !== name)) return;
      const fields = { model: undefined, base_url: undefined, api_key: undefined, context_window: undefined };
      if (previous.api_backend === "chat_completions") fields.api_backend = undefined;
      if (previous.name === name) fields.name = undefined;
      if (previous.description === DESCRIPTION) fields.description = undefined;
      edits[`model.${slot}`] = fields;
      return;
    }

    if (previous && normalizeProviderNodeBaseUrl(previous.base_url) !== selection.baseUrl
        && ((current !== slot && !marker && previous.name !== name)
          || Object.keys(previous).some(field => !ordinaryFields.has(field)))) {
      throw new CliConfigError("This Grok Build slot has custom settings for another endpoint. Use Manual Config to merge your changes.", 409);
    }
    if (current !== slot) {
      if (marker) text = text.replace(marker.text, "");
      if (!text.endsWith("\n") && text) text += newline;
      text += `# kitsunerouter-prev-${label} = ${JSON.stringify(current ?? UNSET_SENTINEL)}${newline}`;
    }
    (edits[table] ??= {})[key] = slot;
    edits[`model.${slot}`] = {
      model: selected.model,
      base_url: selection.baseUrl,
      name: previous?.name ?? name,
      description: previous?.description ?? DESCRIPTION,
      api_backend: "chat_completions",
      api_key: selected.apiKey ?? selection.apiKey,
      context_window: selected.contextWindow ?? undefined,
    };
  }
  update(null, selection);
  // Legacy callers omitting subagentModels leave their existing slots alone.
  if (!selection || selection.subagentModels !== undefined) {
    for (const type of GROK_SUBAGENT_TYPES) update(type, selection?.subagentModels?.[type]);
  }
  if (text === original && !Object.keys(edits).length) return text;
  return editTerminalToml(text, config, edits);
}

export function applyGrokBuildConfig(toml, selection, config = readGrokBuildToml(toml)) {
  return editSlots(toml, config, selection);
}

export function resetGrokBuildConfig(toml) {
  return editSlots(toml, readGrokBuildToml(toml), null);
}
