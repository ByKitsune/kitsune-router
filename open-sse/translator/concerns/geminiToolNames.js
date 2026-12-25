import { compressSingleToolName, MAX_TOOL_NAME_LENGTH } from "../../utils/toolCompressor.js";

// Keep declaration aliases coupled to history and forced/allowed selections.
// Never rewrite literal tool arguments, results or schema property names.
export function renameGeminiToolReferences(request, aliases) {
  if (!aliases?.size) return request;
  let contents = request.contents;
  for (let i = 0; i < (contents?.length || 0); i++) {
    const turn = contents[i];
    let parts = turn.parts;
    for (let j = 0; j < (parts?.length || 0); j++) {
      const part = parts[j];
      const field = part.functionCall ? "functionCall" : "functionResponse";
      const tool = part[field];
      const name = aliases.get(tool?.name);
      if (!name) continue;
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
  if (!request.tools?.some(tool => declarations(tool)?.some(fn => fn.name.length > MAX_TOOL_NAME_LENGTH))) {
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
  const tools = request.tools.map(group => {
    const key = group.functionDeclarations ? "functionDeclarations" : "function_declarations";
    if (!group[key]) return group;
    const functions = group[key].map(fn => {
      if (fn.name.length <= MAX_TOOL_NAME_LENGTH) return fn;
      let wire = aliases.get(fn.name);
      if (!wire) {
        wire = compressSingleToolName(fn.name);
        let attempt = 1;
        while (used.has(wire)) wire = compressSingleToolName(`${fn.name}_${attempt++}`);
        aliases.set(fn.name, wire);
        toolNameMap.set(wire, fn.name);
        used.add(wire);
      }
      return { ...fn, name: wire };
    });
    return { ...group, [key]: functions };
  });
  const result = { ...renameGeminiToolReferences(request, aliases), tools };
  return { body: body.request ? { ...body, request: result } : result, toolNameMap };
}
