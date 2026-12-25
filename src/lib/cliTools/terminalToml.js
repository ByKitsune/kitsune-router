import { isDeepStrictEqual } from "node:util";
import { parseTOML } from "confbox";
import { CliConfigError, isRecord } from "./configFiles.js";

const unsupported = () => new CliConfigError("Cannot safely edit this TOML layout. Use Manual Config to merge your changes.", 409);

export function parseTerminalToml(text) {
  try {
    return parseTOML(text ?? "");
  } catch {
    throw new CliConfigError("Invalid config.toml. Correct the file before trying again.", 409);
  }
}

export function requireTables(...tables) {
  for (const table of tables) {
    if (table !== undefined && (!isRecord(table) || table instanceof Date)) throw unsupported();
  }
}

const header = /^[ \t]*\[([^\]]+)\][ \t]*(#.*)?$/;
const scalar = /^([ \t]*["']?([\w-]+)["']?[ \t]*=[ \t]*)(?:"(?:[^"\\]|\\.)*"|'[^']*'|[^\s#'"]+)([ \t]*(?:#.*)?)$/;

// Patch only the named scalar fields (undefined removes one). Keep unrelated
// settings, comments and Grok's previous-model markers out of the
// serializer. The parsed, request-local document is the expected result; a
// lookalike heading inside a multiline value must never receive a credential.
export function editTerminalToml(text, config, edits) {
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : "";
  const lines = text.slice(bom.length).split(/\r?\n/);
  const sections = new Map();
  let section;
  for (let i = 0; i < lines.length; i++) {
    if (/^[ \t]*\[/.test(lines[i])) {
      section = null;
      const match = header.exec(lines[i]);
      if (!match) continue;
      const name = match[1].trim().split(/[ \t]*\.[ \t]*/).map(part => part.replace(/^(["'])([\w-]+)\1$/, "$2")).join(".");
      if (Object.hasOwn(edits, name)) {
        if (sections.has(name)) throw unsupported();
        section = { index: i, comment: match[2], values: new Map(), patch: edits[name] };
      }
      sections.set(name, section);
    } else if (section) {
      const match = scalar.exec(lines[i]);
      if (match && Object.hasOwn(section.patch, match[2])) {
        if (section.values.has(match[2])) throw unsupported();
        section.values.set(match[2], { index: i, prefix: match[1], comment: match[3] });
      }
    }
  }

  for (const [name, patch] of Object.entries(edits)) {
    const target = sections.get(name);
    const parts = name.split(".");
    const parents = [];
    let table = config;
    for (const part of parts) {
      parents.push(table);
      requireTables(table[part]);
      table = table[part] ??= Object.create(null);
    }
    const additions = [];
    for (const [key, value] of Object.entries(patch)) {
      if (value === table[key]) continue;
      const field = target?.values.get(key);
      if (table[key] !== undefined && (!field || typeof table[key] === "object")) throw unsupported();
      if (value === undefined) {
        delete table[key];
        lines[field.index] = field.comment.trimStart() || null;
      } else {
        table[key] = value;
        if (field) lines[field.index] = field.prefix + JSON.stringify(value) + field.comment;
        else additions.push(`${key} = ${JSON.stringify(value)}`);
      }
    }
    if (additions.length) {
      if (target) lines[target.index] += newline + additions.join(newline);
      else lines.push(`[${name}]`, ...additions, "");
    }
    if (!Object.keys(table).length) {
      if (target) lines[target.index] = target.comment || null;
      while (parts.length) {
        const parent = parents.pop();
        delete parent[parts.pop()];
        if (Object.keys(parent).length || sections.has(parts.join("."))) break;
      }
    }
  }
  const result = bom + lines.filter(line => line !== null).join(newline);
  if (!isDeepStrictEqual(parseTerminalToml(result), config)) throw unsupported();
  return result;
}
