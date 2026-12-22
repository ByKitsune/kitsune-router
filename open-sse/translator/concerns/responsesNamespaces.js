import { createHash } from "node:crypto";
import { RESPONSES_ITEM, RESPONSES_TOOL } from "../schema/index.js";
import { MAX_TOOL_NAME_LENGTH } from "../../utils/toolCompressor.js";

// Only schemas for the current request may authorize namespace restoration.
// A provider's free-form spelling (including "group.name") is never a routing key.
const identities = Symbol("responsesToolIdentities");
const named = new Set([RESPONSES_TOOL.FUNCTION, RESPONSES_TOOL.CUSTOM]);
const valid = name => typeof name === "string" && !!name.trim();
const identity = (namespace, type, name) => JSON.stringify([namespace, type, name]);

function unsupported(param) {
  throw Object.assign(new Error("Cannot translate an ambiguous or unsupported tool namespace. Use a native Responses-compatible route."), {
    code: "unsupported_parameter", param,
  });
}

export function lowerResponsesNamespaces(body) {
  const history = Array.isArray(body.input) ? body.input : [];
  const entries = Array.isArray(body.tools) ? body.tools.slice() : [];
  for (const item of history) {
    if (item?.type === RESPONSES_ITEM.ADDITIONAL_TOOLS && Array.isArray(item.tools)) {
      for (const tool of item.tools) entries.push(tool);
    }
  }
  if (!entries.some(t => t?.type === RESPONSES_TOOL.NAMESPACE || t?.namespace != null)
      && !history.some(item => item?.namespace != null) && body.tool_choice?.namespace == null) return null;

  const reserved = new Set(entries.map(tool => tool?.function?.name || tool?.name));
  for (const item of history) if (item?.name) reserved.add(item.name);
  const aliases = new Map();
  const byWireName = new Map();
  const declared = new Map();
  const custom = new Set();
  function alias(ns, type, name, param) {
    if (!valid(ns) || !valid(name) || !named.has(type)) unsupported(param);
    const key = identity(ns, type, name);
    if (aliases.has(key)) return aliases.get(key);
    const prefix = ("ns_" + ns + "_" + name).replace(/[^A-Za-z0-9_-]/g, "_");
    const digest = createHash("sha256").update(key).digest("hex").slice(0, 14);
    let index = 0;
    let wire;
    do {
      const suffix = "_" + digest + (index ? "_" + index : "");
      wire = prefix.slice(0, MAX_TOOL_NAME_LENGTH - suffix.length) + suffix;
      index++;
    } while (reserved.has(wire));
    reserved.add(wire);
    aliases.set(key, wire);
    return wire;
  }

  function flatten(tools, field) {
    if (!Array.isArray(tools)) return tools;
    return tools.flatMap((group, index) => {
      const param = field + "." + index;
      if (group?.namespace != null) unsupported(param);
      if (group?.type !== RESPONSES_TOOL.NAMESPACE) {
        if (group?.type === RESPONSES_TOOL.CUSTOM) custom.add(group.name);
        return [group];
      }
      const ns = group.name;
      if (!valid(ns) || !Array.isArray(group.tools) || !group.tools.length) unsupported(param);
      const lowered = [];
      for (const tool of group.tools) {
        if (!tool || tool.namespace != null || tool.function != null) unsupported(param);
        const { type, name } = tool;
        const wire = alias(ns, type, name, param);
        const key = JSON.stringify([ns, name]);
        const definition = JSON.stringify(tool);
        if (declared.has(key)) {
          if (declared.get(key) !== definition) unsupported(param);
          continue;
        }
        declared.set(key, definition);
        byWireName.set(wire, { namespace: ns, name });
        if (type === RESPONSES_TOOL.CUSTOM) custom.add(wire);
        lowered.push({ ...tool, name: wire, description: [group.description, tool.description].filter(Boolean).join("\n") });
      }
      return lowered;
    });
  }
  if (Array.isArray(body.tools)) body.tools = flatten(body.tools, "tools");
  if (Array.isArray(body.input)) body.input = history.map((item, index) => {
    if (item?.type === RESPONSES_ITEM.ADDITIONAL_TOOLS) {
      return { ...item, tools: flatten(item.tools, "input." + index + ".tools") };
    }
    if (item?.namespace == null) return item;
    const type = item.type === RESPONSES_ITEM.FUNCTION_CALL ? RESPONSES_TOOL.FUNCTION
      : item.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL ? RESPONSES_TOOL.CUSTOM : null;
    if (!type) return item;
    const copy = { ...item, name: alias(item.namespace, type, item.name, "input." + index) };
    delete copy.namespace;
    return copy;
  });
  const choice = body.tool_choice;
  if (choice?.namespace != null) {
    const wire = aliases.get(identity(choice.namespace, choice.type, choice.name));
    if (!wire || !byWireName.has(wire)) unsupported("tool_choice");
    body.tool_choice = { type: RESPONSES_TOOL.FUNCTION, name: wire };
  } else if (choice?.type === RESPONSES_TOOL.ALLOWED_TOOLS) {
    // A partially flattened allowlist can silently broaden permissions.
    unsupported("tool_choice");
  }
  return { byWireName, custom };
}

export function attachNamespaceMetadata(result, scoped) {
  if (!scoped) return;
  const map = result._toolNameMap instanceof Map ? result._toolNameMap : new Map();
  for (const name of scoped.byWireName.keys()) map.set(name, name);
  result._toolNameMap = map;
  result._customToolNames = [...scoped.custom];
  map[identities] = result._customToolNames[identities] = scoped.byWireName;
}

export function restoredCustomNames(names, map) {
  const result = new Set(Array.from(names || [], name => map?.get(name) || name));
  const scoped = map?.[identities] ?? names?.[identities];
  if (scoped) result[identities] = scoped;
  return result;
}

export function responsesToolIdentity(map, name) {
  return map?.[identities]?.get(name) || { name: name || "" };
}
