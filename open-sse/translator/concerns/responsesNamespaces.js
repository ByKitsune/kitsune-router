import { createHash } from "node:crypto";
import { RESPONSES_ITEM, RESPONSES_TOOL } from "../schema/index.js";
import { MAX_TOOL_NAME_LENGTH } from "../../utils/toolCompressor.js";
import { isCodexDesktop } from "../../utils/clientDetector.js";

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

// Keep the first position but use the latest schema. Merging is valid only
// within a single wire identity and kind, never between custom and function.
export function responseToolCollector() {
  let positions;
  return (list, tool, param) => {
    const name = tool?.function?.name ?? tool?.name;
    if (named.has(tool?.type) && valid(name)) {
      if ((tool.name != null && tool.name !== name) || tool.function?.namespace != null ||
          (tool.type === RESPONSES_TOOL.CUSTOM && tool.function != null)) unsupported(param);
      positions ??= new Map();
      const previous = positions.get(name);
      if (previous) {
        if (previous.list[previous.index].type !== tool.type) unsupported(param);
        previous.list[previous.index] = tool;
        return;
      }
      positions.set(name, { list, index: list.length });
    }
    list.push(tool);
  };
}

export function lowerResponsesNamespaces(body) {
  const history = Array.isArray(body.input) ? body.input : [];
  const entries = Array.isArray(body.tools) ? body.tools.slice() : [];
  for (const item of history) {
    if (item?.type === RESPONSES_ITEM.ADDITIONAL_TOOLS && Array.isArray(item.tools)) {
      for (const tool of item.tools) entries.push(tool);
    }
  }
  const choice = body.tool_choice;
  const allowed = choice?.type === RESPONSES_TOOL.ALLOWED_TOOLS
    ? choice.allowed_tools ?? choice : null;
  const selectors = Array.isArray(allowed?.tools) ? allowed.tools : [choice];
  const scoped = choice?.type === RESPONSES_TOOL.NAMESPACE ||
    entries.some(t => t?.type === RESPONSES_TOOL.NAMESPACE || t?.namespace != null)
    || history.some(item => item?.namespace != null) || choice?.namespace != null
    || selectors.some(tool => tool?.namespace != null || tool?.function?.namespace != null || tool?.custom?.namespace != null);
  // Claude narrows before the Chat pivot, so it must see the winning
  // declarations even for a global-only allowlist.
  if (!scoped && !allowed) return null;

  // Reserve global names in the alias alphabet too. E.g. a provider
  // sanitizing a slash to "_" must not turn a global into a scoped call.
  const aliasSpelling = name => name.replace(/[^A-Za-z0-9_-]/g, "_");
  const reserved = new Set();
  const reserve = name => { if (valid(name)) reserved.add(aliasSpelling(name)); };
  const globals = new Set();
  for (const tool of entries) {
    const name = tool?.function?.name ?? tool?.name;
    reserve(name);
    if (tool?.type === RESPONSES_TOOL.NAMESPACE && Array.isArray(tool.tools)) {
      for (const child of tool.tools) reserve(child?.name);
    } else if (valid(name)) {
      globals.add(name);
      globals.add(aliasSpelling(name));
    }
  }
  for (const item of history) reserve(item?.name);
  // An undeclared global selector must never capture a generated wire name.
  for (const tool of selectors) {
    if (tool?.namespace == null) reserve(tool?.function?.name ?? tool?.name);
  }
  const aliases = new Map();
  const byWireName = new Map();
  const declared = new Map();
  const byLocal = new Map();
  const custom = new Set();
  const collect = responseToolCollector();
  function alias(ns, type, name, param) {
    if (!valid(ns) || !valid(name) || !named.has(type)) unsupported(param);
    const key = identity(ns, type, name);
    if (aliases.has(key)) return aliases.get(key);
    const prefix = aliasSpelling("ns_" + ns + "_" + name);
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
    const lowered = [];
    for (const [index, group] of tools.entries()) {
      const param = field + "." + index;
      if (group?.namespace != null) unsupported(param);
      if (group?.type !== RESPONSES_TOOL.NAMESPACE) {
        if (group?.type === RESPONSES_TOOL.CUSTOM) custom.add(group.name);
        collect(lowered, group, param);
        continue;
      }
      const ns = group.name;
      if (!valid(ns) || !Array.isArray(group.tools) || !group.tools.length) unsupported(param);
      for (const tool of group.tools) {
        if (!tool || tool.namespace != null || tool.function != null || tool.custom != null) unsupported(param);
        const { type, name } = tool;
        const wire = alias(ns, type, name, param);
        const key = JSON.stringify([ns, name]);
        if (declared.has(key)) {
          if (declared.get(key) !== type) unsupported(param);
        } else {
          declared.set(key, type);
          byWireName.set(wire, { namespace: ns, name });
          if (type === RESPONSES_TOOL.CUSTOM) custom.add(wire);
          // Never infer an owner from punctuation, history, or the smaller
          // set left after tool_choice. A null entry is permanently ambiguous.
          if (!globals.has(name)) byLocal.set(name, byLocal.has(name) ? null : wire);
        }
        collect(lowered, { ...tool, name: wire, description: [group.description, tool.description].filter(Boolean).join("\n") }, param);
      }
    }
    return lowered;
  }
  if (Array.isArray(body.tools)) body.tools = flatten(body.tools, "tools");
  // An incremental declaration can come after the call it describes.
  for (const [index, item] of history.entries()) {
    if (item?.type === RESPONSES_ITEM.ADDITIONAL_TOOLS && Array.isArray(item.tools)) {
      history[index] = { ...item, tools: flatten(item.tools, "input." + index + ".tools") };
    }
  }
  if (!scoped) return null;
  for (const [index, item] of history.entries()) {
    const type = item?.type === RESPONSES_ITEM.FUNCTION_CALL ? RESPONSES_TOOL.FUNCTION
      : item?.type === RESPONSES_ITEM.CUSTOM_TOOL_CALL ? RESPONSES_TOOL.CUSTOM : null;
    if (!type) continue;
    const wire = item.namespace == null ? byLocal.get(item.name)
      : alias(item.namespace, type, item.name, "input." + index);
    if (!wire || (item.namespace == null && custom.has(wire) !== (type === RESPONSES_TOOL.CUSTOM))) continue;
    const copy = { ...item, name: wire };
    delete copy.namespace;
    history[index] = copy;
  }
  function resolveSelector(tool) {
    const name = tool?.function?.name ?? tool?.name;
    if (tool?.custom != null || tool?.function?.namespace != null || (tool?.name != null && tool.name !== name)
        || tool?.tools != null || tool?.allowed_tools != null || tool?.mode != null) unsupported("tool_choice");
    if (tool?.namespace == null) return tool;
    if (!named.has(tool.type) || !valid(tool.namespace) || !valid(name) ||
        (tool.function != null && (tool.type !== RESPONSES_TOOL.FUNCTION || !valid(tool.function.name)))) unsupported("tool_choice");
    const wire = aliases.get(identity(tool.namespace, tool.type, name));
    if (!wire || !byWireName.has(wire)) unsupported("tool_choice");
    return { type: tool.type, name: wire };
  }

  let selectedNames;
  if (allowed) {
    if (choice.namespace != null || allowed.namespace != null || !Array.isArray(allowed.tools) ||
        choice.name != null || choice.function != null || choice.custom != null ||
        allowed.name != null || allowed.function != null || allowed.custom != null) unsupported("tool_choice");
    // Leave mode/shape and declaration validation to the target's existing
    // allowlist policy. Keep the original type until the Chat pivot.
    const tools = allowed.tools.map(resolveSelector);
    const subset = { ...allowed, tools };
    body.tool_choice = allowed === choice ? subset : { ...choice, allowed_tools: subset };
    selectedNames = allowed.mode === "none" ? new Set() : new Set(tools.map(tool => tool?.function?.name ?? tool?.name));
  } else if (named.has(choice?.type)) {
    const selected = resolveSelector(choice);
    const name = selected.function?.name ?? selected.name;
    if (choice.namespace == null && !entries.some(tool =>
      tool?.type === choice.type && (tool.function?.name ?? tool.name) === name)) unsupported("tool_choice");
    body.tool_choice = selected;
    selectedNames = new Set([name]);
  } else if (choice?.namespace != null || choice?.type === RESPONSES_TOOL.NAMESPACE) {
    unsupported("tool_choice");
  } else if (choice === "none" || choice?.type === "none") {
    selectedNames = new Set();
  }
  if (selectedNames) {
    for (const name of byWireName.keys()) if (!selectedNames.has(name)) byWireName.delete(name);
    for (const name of custom) if (!selectedNames.has(name)) custom.delete(name);
  }
  return { byWireName, byLocal, custom };
}

export function attachNamespaceMetadata(result, scoped, headers) {
  if (!scoped) return;
  const map = result._toolNameMap instanceof Map ? result._toolNameMap : new Map();
  for (const [name, wire] of scoped.byLocal) {
    // A compressed or provider-specific spelling has precedence. Only
    // enabled aliases can turn bare provider output into a scoped call.
    if (!wire || !scoped.byWireName.has(wire) || map.has(name)) continue;
    const identity = scoped.byWireName.get(wire);
    // Desktop dispatches only this built-in freeform tool without its
    // namespace. The unique winner above also makes bare replay reversible.
    if (name === "exec" && identity.namespace === "functions" && scoped.custom.has(wire) && isCodexDesktop(headers)) {
      scoped.byWireName.set(wire, { name });
    }
    scoped.byWireName.set(name, scoped.byWireName.get(wire));
    if (scoped.custom.has(wire)) scoped.custom.add(name);
  }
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
