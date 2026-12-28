import { OPENAI_BLOCK } from "../translator/schema/blocks.js";
import { forEachToolSubschema } from "./toolSchemaTraversal.js";

function isValidRegex(pattern) {
  try {
    new RegExp(pattern);
    return true;
  } catch {
    return false;
  }
}

// Never recurse into instance data or consume the JavaScript call stack on a
// deep schema. Memoize finished children before copying only the changed paths.
function stripPatterns(schema, stats) {
  const cleaned = new WeakMap();
  const stack = [schema];
  while (stack.length) {
    const node = stack.at(-1);
    if (!cleaned.has(node)) {
      cleaned.set(node, null);
      forEachToolSubschema(node, child => {
        if (!cleaned.has(child)) stack.push(child);
      });
      if (node !== stack.at(-1)) continue;
    }
    stack.pop();
    if (cleaned.get(node) !== null) continue;
    let result = node;
    if (typeof node.pattern === "string" && !isValidRegex(node.pattern)) {
      result = { ...node };
      delete result.pattern;
      stats.removed++;
    }
    forEachToolSubschema(node, (child, key, member) => {
      const replacement = cleaned.get(child);
      if (replacement === null || replacement === child) return;
      if (result === node) result = { ...node };
      if (member === undefined) {
        result[key] = replacement;
      } else {
        // Spread creates own data properties even for a name like "__proto__".
        if (result[key] === node[key]) result[key] = Array.isArray(node[key]) ? node[key].slice() : { ...node[key] };
        result[key][member] = replacement;
      }
    });
    cleaned.set(node, result);
  }
  return cleaned.get(schema);
}

export function normalizeToolSchemasForProvider(provider, tools, log) {
  if (provider !== "openrouter" || !Array.isArray(tools)) return tools;

  const stats = { removed: 0 };
  let normalized = tools;
  for (let i = 0; i < tools.length; i++) {
    const tool = tools[i];
    const schema = tool?.function?.parameters;
    // A strict schema is an explicit validation contract. Never make an
    // invalid strict schema appear accepted by quietly relaxing it.
    if (!schema || typeof schema !== "object" || Array.isArray(schema) ||
        tool.function.strict === true || tool.strict === true ||
        (tool.type != null && tool.type !== OPENAI_BLOCK.FUNCTION)) continue;
    const parameters = stripPatterns(schema, stats);
    if (schema === parameters) continue;
    if (normalized === tools) normalized = tools.slice();
    normalized[i] = { ...tool, function: { ...tool.function, parameters } };
  }

  // Redacted diagnostic: provider + rule + count only, never the schema/field content itself.
  if (stats.removed > 0) {
    log?.debug?.("TOOLSCHEMA", `${provider} | stripped ${stats.removed} invalid pattern constraint${stats.removed > 1 ? "s" : ""}`);
  }

  return normalized;
}
