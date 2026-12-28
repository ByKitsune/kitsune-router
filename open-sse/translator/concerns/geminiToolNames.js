import { compressSingleToolName, MAX_TOOL_NAME_LENGTH } from "../../utils/toolCompressor.js";

const validName = /^[a-zA-Z_][a-zA-Z0-9_.:-]{0,63}$/;

// Reserve the first position before shortening: a subsequent prefix/truncate
// must not cut into the disambiguating suffix or invalidate the reverse map.
export function googleFunctionName(name) {
  if (validName.test(name)) return name;
  const prefixed = /^[a-zA-Z_]/.test(name) ? name : `_${name}`;
  return prefixed.length > MAX_TOOL_NAME_LENGTH ? compressSingleToolName(prefixed)
    : prefixed.replace(/[^a-zA-Z0-9_.:-]/g, "_");
}

// Keep declaration aliases coupled to history and forced/allowed selections.
// Never rewrite literal tool arguments, results or schema property names.
export function renameGeminiToolReferences(request, aliases) {
  if (!aliases?.size) return request;
  const targets = new Set(aliases.values());
  let contents = request.contents;
  for (let i = 0; i < (contents?.length || 0); i++) {
    const turn = contents[i];
    let parts = turn.parts;
    for (let j = 0; j < (parts?.length || 0); j++) {
      const part = parts[j];
      const field = part.functionCall ? "functionCall" : "functionResponse";
      const tool = part[field];
      const name = aliases.get(tool?.name);
      if (!name) {
        if (targets.has(tool?.name)) {
          throw Object.assign(new Error("A Google declaration would capture another historical function name."), {
            code: "unsupported_parameter", type: "invalid_request_error", status: 400, param: "tools",
          });
        }
        continue;
      }
      if (parts === turn.parts) parts = parts.slice();
      parts[j] = { ...part, [field]: { ...tool, name } };
    }
    if (parts === turn.parts) continue;
    if (contents === request.contents) contents = contents.slice();
    contents[i] = { ...turn, parts };
  }
  let toolConfig = request.toolConfig;
  const choice = toolConfig?.functionCallingConfig;
  if (choice?.allowedFunctionNames?.some(name => aliases.has(name))) {
    const allowedFunctionNames = choice.allowedFunctionNames.map(name => aliases.get(name) ?? name);
    toolConfig = { ...toolConfig, functionCallingConfig: { ...choice, allowedFunctionNames } };
  }
  if (toolConfig === request.toolConfig && contents === request.contents) return request;
  return { ...request, ...(contents && { contents }), ...(toolConfig && { toolConfig }) };
}

export function compressGeminiToolNames(body) {
  const request = body.request || body;
  const declarations = tool => tool.functionDeclarations ?? tool.function_declarations;
  if (!request.tools?.some(tool => declarations(tool)?.some(fn => !validName.test(fn.name)))) {
    return { body, toolNameMap: null };
  }
  // A literal short name can equal another declaration's compressor candidate.
  // Reserve the entire scope first, including unchanged historical names.
  const used = new Set(request.toolConfig?.functionCallingConfig?.allowedFunctionNames);
  for (const group of request.tools) {
    for (const fn of declarations(group) || []) used.add(fn.name);
  }
  for (const turn of request.contents || []) {
    for (const part of turn.parts || []) {
      const name = (part.functionCall ?? part.functionResponse)?.name;
      if (name) used.add(name);
    }
  }
  const aliases = new Map();
  const toolNameMap = new Map();
  const nextSuffix = new Map();
  const tools = request.tools.map(group => {
    const key = group.functionDeclarations ? "functionDeclarations" : "function_declarations";
    if (!group[key]) return group;
    let functions = group[key];
    for (let i = 0; i < functions.length; i++) {
      const fn = functions[i];
      if (validName.test(fn.name)) continue;
      let wire = aliases.get(fn.name);
      if (!wire) {
        wire = googleFunctionName(fn.name);
        if (used.has(wire)) {
          // A stable prefix and a monotonic counter bound collision work even
          // for many names differing only by punctuation.
          const base = wire.slice(0, MAX_TOOL_NAME_LENGTH - 11);
          let suffix = nextSuffix.get(base) || 1;
          do { wire = `${base}_${suffix++}`; } while (used.has(wire));
          nextSuffix.set(base, suffix);
        }
        aliases.set(fn.name, wire);
        toolNameMap.set(wire, fn.name);
        used.add(wire);
      }
      if (functions === group[key]) functions = functions.slice();
      functions[i] = { ...fn, name: wire };
    }
    return functions === group[key] ? group : { ...group, [key]: functions };
  });
  const result = { ...renameGeminiToolReferences(request, aliases), tools };
  return { body: body.request ? { ...body, request: result } : result, toolNameMap };
}
