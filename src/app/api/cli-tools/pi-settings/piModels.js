import { CliConfigError, isRecord } from "@/lib/cliTools/configFiles.js";
import { profileModelDefaults } from "@/lib/cliTools/modelSettings.js";
import { PI_LEVELS, PI_MAX_MODELS, piLevel, isPiLimit } from "@/lib/cliTools/piConfig.js";

const modelFields = new Set(["id", "name", "contextWindow", "context_window", "maxTokens", "max_tokens", "input", "reasoning", "thinkingLevelMap"]);
const validText = value => typeof value === "string" && value.trim() && value.trim().length <= 512
  && !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]|\$\{|\{(?:file|env):|:\/\/|^\s*(?:!|<.*>\s*$)/iu.test(value);
const validInput = input => Array.isArray(input) && input[0] === "text" && (input.length === 1 || (input.length === 2 && input[1] === "image"));
const isChat = row => row.type === undefined || row.type === "chat";
const supportedEfforts = map => Object.entries(map).every(([key, value]) => PI_LEVELS.includes(key) && (value === null || piLevel(key) === value));
const invalid = () => new CliConfigError("Select valid Pi models, input types, token limits and thinking levels.", 400);
const conflict = () => new CliConfigError("Ambiguous or unsupported Pi model settings. Review models.json before editing.", 409);

// Project only fields the editor understands. Models may include private
// headers, sampling parameters and commands, even on a non-chat entry.
export function visiblePiModels(rows, project) {
  const result = project ? [] : null;
  const seen = new Set();
  if (!Array.isArray(rows)) throw conflict();
  for (const row of rows) {
    if (!isRecord(row) || !validText(row.id) || row.id.trim() !== row.id) throw conflict();
    if (!isChat(row)) {
      if (row.type !== "classifier" && row.type !== "image") throw conflict();
      continue;
    }
    if (seen.has(row.id)) throw conflict();
    seen.add(row.id);
    const { id, name, input, reasoning, contextWindow, maxTokens, thinkingLevelMap } = row;
    if ((name !== undefined && !validText(name)) || (input !== undefined && !validInput(input))
        || (reasoning !== undefined && typeof reasoning !== "boolean")
        || (contextWindow !== undefined && !isPiLimit(contextWindow)) || (maxTokens !== undefined && !isPiLimit(maxTokens))
        || (thinkingLevelMap !== undefined && (!isRecord(thinkingLevelMap) || Object.values(thinkingLevelMap).some(v => v !== null && typeof v !== "string")))) {
      throw conflict();
    }
    if (!project) continue;
    const visible = { id, name, input, reasoning, contextWindow, maxTokens };
    if (thinkingLevelMap && supportedEfforts(thinkingLevelMap)) visible.thinkingLevelMap = thinkingLevelMap;
    result.push(visible);
  }
  return result;
}

function patchFor(entry) {
  const row = typeof entry === "string" ? { id: entry } : entry;
  if (!isRecord(row) || !validText(row.id) || Object.keys(row).some(key => !modelFields.has(key))) throw invalid();
  const patch = { id: row.id.trim() };
  if (row.name !== undefined) {
    if (!validText(row.name)) throw invalid();
    patch.name = row.name.trim();
  }
  for (const [field, alternate] of [["contextWindow", "context_window"], ["maxTokens", "max_tokens"]]) {
    if (row[field] === undefined && row[alternate] === undefined) continue;
    const limit = row[field] === undefined ? row[alternate] : row[field];
    if (!isPiLimit(limit) || (row[alternate] !== undefined && row[alternate] !== limit)) throw invalid();
    patch[field] = limit;
  }
  if (row.input !== undefined) {
    if (!validInput(row.input)) throw invalid();
    patch.input = row.input;
  }
  if (row.reasoning !== undefined) {
    if (typeof row.reasoning !== "boolean") throw invalid();
    patch.reasoning = row.reasoning;
  }
  if (row.thinkingLevelMap !== undefined) {
    if (!isRecord(row.thinkingLevelMap) || !supportedEfforts(row.thinkingLevelMap)) throw invalid();
    patch.thinkingLevelMap = row.thinkingLevelMap;
  }
  return patch;
}

export function piModelSelection({ models, removeModels = [] }) {
  if (!Array.isArray(models) || !models.length || models.length > PI_MAX_MODELS
      || !Array.isArray(removeModels) || removeModels.length > PI_MAX_MODELS || !removeModels.every(validText)) throw invalid();
  const remove = new Set(removeModels.map(id => id.trim()));
  const selected = new Map();
  for (const entry of models) {
    const patch = patchFor(entry);
    if (selected.has(patch.id) || remove.has(patch.id)) throw invalid();
    selected.set(patch.id, patch);
  }
  return { selected, remove };
}

function merge(patch, previous) {
  const model = { ...previous, ...patch };
  if (patch.thinkingLevelMap && previous.thinkingLevelMap && !supportedEfforts(previous.thinkingLevelMap)) {
    throw new CliConfigError("A custom Pi thinking map cannot be replaced by the dashboard. Edit it in models.json first.", 409);
  }
  if (patch.thinkingLevelMap && !Object.keys(patch.thinkingLevelMap).length) delete model.thinkingLevelMap;
  return model;
}

export function mergePiModels(rows, { selected, remove }) {
  const output = [];
  for (const row of rows) {
    const patch = isChat(row) && selected.get(row.id);
    if (patch) {
      output.push(merge(patch, row));
      selected.delete(row.id);
    } else if (!isChat(row) || !remove.delete(row.id)) output.push(row);
  }
  if (remove.size) throw new CliConfigError("The Pi model list changed. Reload before removing models.", 409);
  for (const patch of selected.values()) {
    const defaults = profileModelDefaults(patch.id, { pi: true });
    if (patch.reasoning === false) delete defaults.thinkingLevelMap;
    output.push(merge(patch, { name: patch.id, ...defaults }));
  }
  return output;
}
