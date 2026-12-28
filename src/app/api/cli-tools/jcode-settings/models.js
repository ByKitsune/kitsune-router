import { isDeepStrictEqual } from "node:util";
import { CliConfigError, isRecord } from "@/lib/cliTools/configFiles.js";
import { parseTerminalToml } from "@/lib/cliTools/terminalToml.js";

const validId = value => typeof value === "string" && value.trim() && !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(value);
const conflict = () => new CliConfigError("The jcode model list is ambiguous or has been customized. Review config.toml before editing it.", 409);

export function selectJcodeModels(models, removeModels = []) {
  function ids(values) {
    if (!Array.isArray(values) || !values.every(validId)) throw new CliConfigError("Select valid jcode models.", 400);
    return new Set(values.map(value => value.trim()));
  }
  const selected = ids(models ?? []);
  const remove = ids(removeModels);
  if ((models !== undefined && !selected.size) || [...remove].some(id => selected.has(id))) {
    throw new CliConfigError("Select a default jcode model and remove only unselected models.", 400);
  }
  return { selected, remove };
}

// A marker records the original ID as well as ownership. Edited IDs, added
// fields, or even a changed row layout make a table operator-owned again.
const generated = /^\[\[providers\.kitsunerouter\.models\]\] # kitsunerouter-model = ("(?:[^"\\\r\n]|\\.)*")\r?\nid = \1(?:\r?\n|$)/gm;

export function jcodeModels(text, provider) {
  const rows = provider?.models === undefined ? [] : provider.models;
  if (!Array.isArray(rows)) throw conflict();
  const byId = new Map();
  for (const row of rows) {
    if (!isRecord(row) || !validId(row.id) || row.id.trim() !== row.id || byId.has(row.id)) throw conflict();
    byId.set(row.id, row);
  }
  const managed = new Map();
  for (const match of (text ?? "").matchAll(generated)) {
    const id = JSON.parse(match[1]);
    const row = byId.get(id);
    if (!row || Object.keys(row).length !== 1) continue;
    if (managed.has(id)) throw conflict();
    managed.set(id, match[0]);
  }
  return { byId, managed };
}

export function removeJcodeModels(text, provider, { managed }, remove = managed.keys()) {
  const sections = new Set();
  const ids = new Set(remove);
  for (const id of ids) {
    if (!managed.has(id)) throw conflict();
    sections.add(managed.get(id));
  }
  if (!ids.size) return text;
  provider.models = provider.models.filter(row => !ids.has(row.id));
  if (!provider.models.length) delete provider.models;
  // The caller validates the entire parsed result after its scalar edits.
  return text.replace(generated, section => sections.has(section) ? "" : section);
}

export function addJcodeModels(text, config, { byId }, selected) {
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const provider = config.providers.kitsunerouter;
  const additions = [];
  for (const id of selected) {
    if (byId.has(id)) continue;
    const literal = JSON.stringify(id);
    additions.push(`[[providers.kitsunerouter.models]] # kitsunerouter-model = ${literal}`, `id = ${literal}`);
    (provider.models ??= []).push(Object.assign(Object.create(null), { id }));
  }
  if (!additions.length) return text;
  const result = text + (text.endsWith("\n") ? "" : newline) + additions.join(newline) + newline;
  if (!isDeepStrictEqual(parseTerminalToml(result), config)) throw conflict();
  return result;
}
