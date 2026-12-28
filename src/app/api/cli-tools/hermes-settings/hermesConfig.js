import { isDeepStrictEqual } from "node:util";
import { parseYAML } from "confbox";
import { CliConfigError, isRecord } from "@/lib/cliTools/configFiles.js";
import { isHermesKey } from "@/lib/cliTools/keySyntax.js";

const KEY_NAME = "KITSUNE_ROUTER_API_KEY";
export const KEY_REFERENCE = "${KITSUNE_ROUTER_API_KEY}";
export const LEGACY_REFERENCE = "${OPENAI_API_KEY}";
const fields = ["default", "provider", "base_url", "api_key"];
const invalidYaml = () => new CliConfigError("Invalid or ambiguous Hermes config.yaml. Check for duplicate keys and use a single YAML mapping.", 409);
const unsupported = () => new CliConfigError("Cannot safely edit this Hermes model. Use a block mapping with one scalar per setting.", 409);
const comment = /^[ \t]*(?:#.*)?$/;
const entry = /^( *)(["']?)(model|default|provider|base_url|api_key)\2[ \t]*:(?=[ \t]|$)(.*)$/;

export function parseHermesConfig(text) {
  if (!text || text.replace(/^\uFEFF/, "").split(/\r?\n/).every(line => comment.test(line))) return {};
  try {
    const config = parseYAML(text, { maxAliases: 0 });
    if (!isRecord(config) || (config.model != null && !isRecord(config.model) && typeof config.model !== "string")) throw invalidYaml();
    return config;
  } catch {
    // YAML parser errors quote input lines, including api_key values.
    throw invalidYaml();
  }
}

function inlineComment(tail) {
  const value = tail.trimStart();
  const quoted = /^(?:"(?:\\.|[^"\\])*"|'(?:''|[^'])*')/.exec(value);
  const rest = quoted ? value.slice(quoted[0].length) : tail;
  return rest.match(/(?:^|[^ \t])([ \t]+#.*)$/)?.[1] || "";
}

function splitText(text) {
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.slice(bom.length).split(/\r?\n/);
  return { bom, lines, newline };
}

// Edit just the four direct children we own. Column-zero comments and blank
// lines do not end a mapping; indentation on the next data line does. Compare
// the result with the parsed intended document before permitting a write.
export function editHermesModel(text, config, changes) {
  const { bom, lines, newline } = splitText(text);
  const previous = isRecord(config.model) ? config.model : {};
  const model = { ...previous, ...changes };
  if (!changes) for (const key of fields) delete model[key];
  const expected = { ...config, model };
  if (Object.keys(model).length === 0) delete expected.model;
  const render = key => `${key}: ${JSON.stringify(model[key])}`;
  const first = lines.findIndex(line => !comment.test(line) && !/^(?:%|---(?:\s|$))/.test(line));
  const indent = first < 0 ? "" : lines[first].match(/^ */)[0];
  if (!Object.hasOwn(config, "model")) {
    const at = first < 0 ? (lines.at(-1) === "" ? lines.length - 1 : lines.length) : first;
    const emptyMap = first >= 0 && /^ *\{\s*\}\s*(?:#.*)?$/.test(lines[first]);
    const note = emptyMap ? inlineComment(lines[first]) : "";
    lines.splice(at, emptyMap ? 1 : 0, `${indent}model:${note}`, ...fields.map(key => `${indent}  ${render(key)}`));
  } else {
    const at = lines.findIndex(line => {
      const match = entry.exec(line);
      return match && match[1] === indent && match[3] === "model";
    });
    if (at < 0) throw unsupported();
    const header = entry.exec(lines[at]);
    const note = inlineComment(header[4]);
    if (Object.keys(previous).length && header[4].trim() && !header[4].trimStart().startsWith("#")) throw unsupported();
    if (expected.model) lines[at] = `${indent}model:${note}`;
    else if (!Object.keys(expected).length) lines[at] = `${indent}{}${note}`;
    else lines[at] = note ? indent + note.trimStart() : null;
    let childIndent;
    const found = new Set();
    for (let i = at + 1; i < lines.length; i++) {
      const line = lines[i];
      if (comment.test(line)) continue;
      const prefix = line.match(/^ */)[0];
      if (prefix.length <= indent.length) break;
      childIndent ??= prefix;
      if (prefix !== childIndent) continue;
      const match = entry.exec(line);
      if (!match) continue;
      const key = match[3];
      if (!fields.includes(key)) continue;
      if (previous[key] != null && typeof previous[key] === "object") throw unsupported();
      found.add(key);
      const suffix = inlineComment(match[4]);
      lines[i] = changes ? prefix + render(key) + suffix : suffix ? prefix + suffix.trimStart() : null;
    }
    if (fields.some(key => Object.hasOwn(previous, key) && !found.has(key))) throw unsupported();
    if (changes) {
      const missing = fields.filter(key => !found.has(key)).map(key => (childIndent ?? `${indent}  `) + render(key));
      lines.splice(at + 1, 0, ...missing);
    }
  }
  const result = bom + lines.filter(line => line !== null).join(newline);
  if (!isDeepStrictEqual(parseHermesConfig(result), expected)) throw unsupported();
  return result;
}

// A key shared by another provider, auxiliary task or command cannot be rotated
// here. The environment is shared within a Hermes profile.
export function usesGatewayKeyElsewhere(config) {
  function references(value) {
    if (typeof value === "string") return value.includes(KEY_NAME);
    return value && typeof value === "object" && Object.values(value).some(references);
  }
  const { model, ...rest } = config;
  return references(rest) || (isRecord(model) && Object.entries(model).some(([key, value]) => key !== "api_key" && references(value)));
}

const envError = () => new CliConfigError("Cannot safely update the Hermes .env file. Check for duplicate assignments and unfinished quoted values.", 409);
const gatewayInterpolation = new RegExp(`\\$\\{?${KEY_NAME}\\b`);

// Skip complete quoted values, including multiline secrets. Lines inside one
// are data, not new variables. Only a single, unambiguous binding is editable.
export function readHermesEnv(text) {
  const { bom, lines, newline } = splitText(text);
  const bindings = new Map();
  let shared = false;
  for (let i = 0; i < lines.length; i++) {
    const match = /^([ \t]*(?:export[ \t]+)?)(?:'([^']+)'|([^=\s#]+))([ \t]*=[ \t]*)(.*)$/.exec(lines[i]);
    if (!match) continue;
    const name = match[2] || match[3];
    const start = i;
    const prefix = lines[i].slice(0, lines[i].length - match[5].length);
    let value = match[5];
    let suffix = "";
    if (value.startsWith("'") || value.startsWith('"')) {
      const quote = value[0];
      let offset = 1;
      for (;;) {
        if (offset >= value.length) {
          if (++i === lines.length) throw envError();
          value = lines[i];
          offset = 0;
        } else if (value[offset] === quote) {
          suffix = value.slice(offset + 1);
          if (!/^[ \t]*(?:#.*)?$/.test(suffix)) throw envError();
          value = value.slice(1, offset);
          break;
        } else {
          offset += value[offset] === "\\" ? 2 : 1;
        }
      }
    } else {
      suffix = value.match(/(?:^|[^ \t])([ \t]+#.*)$/)?.[1] || "";
      value = value.slice(0, value.length - suffix.length).trim();
    }
    if (name !== KEY_NAME) {
      for (let j = start; j <= i; j++) if (gatewayInterpolation.test(lines[j])) shared = true;
    }
    if (name !== KEY_NAME && name !== "OPENAI_API_KEY") continue;
    if (name === KEY_NAME && (bindings.has(name) || start !== i)) throw envError();
    bindings.set(name, { start, value: start === i ? value : null, prefix, suffix });
  }
  const current = bindings.get(KEY_NAME);
  return {
    current: current?.value,
    legacy: bindings.get("OPENAI_API_KEY")?.value,
    setKey(key) {
      if (key === null) {
        if (!shared) lines.splice(current.start, 1, ...(current.suffix ? [current.suffix.trimStart()] : []));
        return bom + lines.join(newline);
      }
      if (shared) throw envError();
      if (!isHermesKey(key)) throw new CliConfigError("Use a single, literal API key for Hermes.", 400);
      const line = (current?.prefix ?? `${KEY_NAME}=`) + key;
      if (current) lines[current.start] = line + current.suffix;
      else if (lines.at(-1) === "") lines.splice(-1, 0, line);
      else lines.push(line, "");
      return bom + lines.join(newline);
    },
  };
}
