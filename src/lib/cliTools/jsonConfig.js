import { isDeepStrictEqual } from "node:util";
import path from "node:path";
import { parseJSONC } from "confbox";
import { CliConfigError, isRecord } from "./configFiles.js";

// Locate values only after confbox has validated the document. Strings and
// comments are whole tokens, so punctuation inside them is never interpreted.
function valueSpans(content) {
  const scanner = /\s+|"(?:\\[\s\S]|[^"\\])*"|\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|[{}[\]:,]|[^\s{}[\]:,/]+/y;
  function next() {
    while (scanner.lastIndex < content.length) {
      const match = scanner.exec(content);
      if (!match) throw new SyntaxError("Invalid JSONC token");
      const text = match[0];
      if (!/^\s|^\//.test(text)) return { text, start: match.index, end: scanner.lastIndex };
    }
    return null;
  }
  let token = next();
  function take() {
    const current = token;
    token = next();
    return current;
  }
  function value() {
    const first = take();
    const node = { start: first.start, end: first.end };
    if (first.text === "{") {
      node.properties = [];
      const seen = new Set();
      while (token.text !== "}") {
        const key = take();
        const name = JSON.parse(key.text);
        if (seen.has(name)) throw new SyntaxError("Duplicate JSONC property");
        seen.add(name);
        take(); // colon
        const child = value();
        const comma = token.text === "," ? take() : null;
        node.properties.push({ key: name, start: key.start, value: child, comma });
      }
      node.end = take().end;
    } else if (first.text === "[") {
      node.items = [];
      while (token.text !== "]") {
        const child = value();
        const comma = token.text === "," ? take() : null;
        node.items.push({ value: child, comma });
      }
      node.end = take().end;
    }
    return node;
  }
  return value();
}

function parseDocument({ file, content }, array) {
  if (content === null) return { file, content, config: null };
  try {
    const config = parseJSONC(content, { allowTrailingComma: true });
    if (!(array ? Array.isArray(config) : isRecord(config))) throw new SyntaxError();
    return { file, content, config, root: valueSpans(content) };
  } catch {
    throw new CliConfigError(`Invalid JSONC ${array ? "array" : "object"} in ${path.basename(file)}; refusing to overwrite it.`);
  }
}

export function parseJsonConfig(snapshot) {
  return parseDocument(snapshot, false);
}

export function parseJsonArrayConfig(snapshot) {
  return parseDocument(snapshot, true);
}

export function editJsonConfig(document, config) {
  return editDocument(document, config);
}

// Edit one provider without serializing adjacent entries (including their
// comments and numeric/string literals). Omit the entry to remove it.
export function editJsonArrayEntry(document, index, entry) {
  const config = document.config?.slice() ?? [];
  if (!Number.isInteger(index) || index < 0 || index > config.length || (index === config.length && entry === undefined)) {
    throw new CliConfigError("Invalid settings entry.");
  }
  if (entry === undefined) config.splice(index, 1);
  else config[index] = entry;
  return editDocument(document, config, index);
}

function editDocument({ file, content, config: before, root }, config, index) {
  if (content === null) return JSON.stringify(config, null, 2) + "\n";
  const edits = [];
  const newline = content.includes("\r\n") ? "\r\n" : "\n";
  const indent = content.match(/^([\t ]+)"/m)?.[1] || "  ";
  const format = (value, depth) => JSON.stringify(value, null, indent).replace(/\n/g, newline + indent.repeat(depth));

  // A model list can be reordered, extended or pruned. Keep a retained
  // entry's literal tokens, comments and nested settings with that entry,
  // rather than serializing the whole array (which also rounds large numbers).
  function editList(node, beforeList, afterList, depth) {
    const key = row => typeof row.id === "string" ? `${row.type ?? "chat"}\0${row.id}` : row;
    const positions = new Map(beforeList.map((row, i) => [key(row), i]));
    const last = node.items.at(-1);
    const parts = [];
    for (const row of afterList) {
      const i = positions.get(key(row));
      if (i === undefined) {
        parts.push(newline + indent.repeat(depth + 1) + format(row, depth + 1));
        continue;
      }
      positions.delete(key(row));
      const { value, comma } = node.items[i];
      const start = i ? node.items[i - 1].comma.end : node.start + 1;
      const mark = edits.length;
      visit(value, beforeList[i], row, depth + 1);
      parts.push(render(edits.splice(mark), start, comma?.start ?? value.end));
    }
    const tail = last?.comma?.end ?? last?.value.end ?? node.start + 1;
    const suffix = content.slice(tail, node.end - 1);
    const trailing = parts.length && last?.comma ? "," : "";
    edits.push({ start: node.start + 1, end: node.end - 1, text: parts.join(",") + trailing + suffix });
  }

  function visit(node, oldValue, newValue, depth) {
    if (isDeepStrictEqual(oldValue, newValue)) return;
    if (node.items && Array.isArray(newValue) && oldValue.every(isRecord) && newValue.every(isRecord)) {
      editList(node, oldValue, newValue, depth);
      return;
    }
    if (!node.properties || !isRecord(newValue)) {
      edits.push({ start: node.start, end: node.end, text: format(newValue, depth) });
      return;
    }
    let last;
    for (const property of node.properties) {
      if (!Object.hasOwn(newValue, property.key)) {
        edits.push({ start: property.start, end: property.comma?.end ?? property.value.end, text: "" });
      } else {
        last = property;
        visit(property.value, oldValue[property.key], newValue[property.key], depth + 1);
      }
    }
    const additions = Object.keys(newValue).filter((key) => !Object.hasOwn(oldValue, key));
    if (!additions.length) {
      // Deleting the last property must not turn strict JSON into JSONC.
      if (last?.comma && !node.properties.at(-1).comma) edits.push({ start: last.comma.start, end: last.comma.end, text: "" });
      return;
    }
    if (last && !last.comma) edits.push({ start: last.value.end, end: last.value.end, text: "," });
    const text = additions.map((key) => `${indent.repeat(depth + 1)}${JSON.stringify(key)}: ${format(newValue[key], depth + 1)}`).join("," + newline);
    edits.push({ start: node.end - 1, end: node.end - 1, text: newline + text + newline + indent.repeat(depth) });
  }

  if (index === undefined) {
    visit(root, before, config, 0);
  } else if (config.length > before.length) {
    const last = root.items.at(-1);
    if (last && !last.comma) edits.push({ start: last.value.end, end: last.value.end, text: "," });
    edits.push({ start: root.end - 1, end: root.end - 1, text: newline + indent + format(config[index], 1) + newline });
  } else if (config.length < before.length) {
    const { value, comma } = root.items[index];
    edits.push({ start: value.start, end: comma?.end ?? value.end, text: "" });
    if (!comma && index > 0) {
      const previous = root.items[index - 1].comma;
      edits.push({ start: previous.start, end: previous.end, text: "" });
    }
  } else {
    visit(root.items[index].value, before[index], config[index], 1);
  }
  if (!edits.length) return content;
  // In compact objects the separator and new members share an offset. Keep
  // insertion order for ties so the comma still precedes the new members.
  function render(changes, cursor, end) {
    let result = "";
    for (const edit of changes.sort((a, b) => a.start - b.start)) {
      result += content.slice(cursor, edit.start) + edit.text;
      cursor = edit.end;
    }
    return result + content.slice(cursor, end);
  }
  const result = render(edits, 0, content.length);
  if (!isDeepStrictEqual(parseDocument({ file, content: result }, index !== undefined).config, config)) {
    throw new CliConfigError(`Cannot safely edit ${path.basename(file)}; refusing to overwrite it.`);
  }
  return result;
}
