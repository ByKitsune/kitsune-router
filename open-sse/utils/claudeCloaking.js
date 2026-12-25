import { CLAUDE_BLOCK } from "../translator/schema/blocks.js";
import { renameClaudeToolReferences } from "./claudeToolReferences.js";

// Restore callable tool names and deferred references in native JSON responses.
export function decloakToolNames(body, toolNameMap) {
  if (!toolNameMap?.size || !Array.isArray(body?.content)) return body;
  let changed = false;
  const content = body.content.map(block => {
    const renamed = block?.type === CLAUDE_BLOCK.TOOL_USE && toolNameMap.has(block.name)
      ? { ...block, name: toolNameMap.get(block.name) } : renameClaudeToolReferences(block, toolNameMap);
    if (renamed !== block) changed = true;
    return renamed;
  });
  return changed ? { ...body, content } : body;
}

// Restore only aliases allocated by this request's wire-name compressor.
export function decloakStreamChunk(chunk, toolNameMap) {
  if (!chunk || typeof chunk !== "object") return chunk;
  if (chunk.type !== "content_block_start") return chunk;
  const block = chunk.content_block;
  const renamed = block?.type === CLAUDE_BLOCK.TOOL_USE && toolNameMap?.has(block.name)
    ? { ...block, name: toolNameMap.get(block.name) } : renameClaudeToolReferences(block, toolNameMap);
  return renamed === block ? chunk : { ...chunk, content_block: renamed };
}
