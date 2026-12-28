// Codex rejects these JSON Schema constraints even for tools that are never
// selected. The caller still owns argument validation against its full schema.
// Treat values as data: do not compile expressions supplied by clients.
export function hasUnicodePropertyEscape(pattern) {
  if (typeof pattern !== "string") return false;
  for (let i = 0; i < pattern.length; i++) {
    if (pattern[i] !== "\\") continue;
    const escaped = pattern[++i];
    if ((escaped === "p" || escaped === "P") && pattern[i + 1] === "{") return true;
  }
  return false;
}

// Regex lookaround is unsupported by the Codex backend (#6040). A literal
// parenthesis, an escaped backslash or a bracket expression has different
// semantics. Keep named capture and noncapturing groups intact.
function hasLookaround(pattern) {
  if (typeof pattern !== "string") return false;
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "\\") {
      i++;
    } else if (inClass) {
      if (c === "]") inClass = false;
    } else if (c === "[") {
      inClass = true;
    } else if (c === "(" && pattern[i + 1] === "?") {
      const op = pattern[i + 2] === "<" ? pattern[i + 3] : pattern[i + 2];
      if (op === "=" || op === "!") return true;
    }
  }
  return false;
}

// Walk schema positions only. Arbitrary data in default, const, enum, examples
// and extension fields may itself have properties named pattern or uniqueItems.
const SCHEMA_MAPS = new Set([
  "properties", "$defs", "definitions", "dependentSchemas", "dependencies", "patternProperties",
]);
const SUBSCHEMAS = new Set([
  "additionalItems", "additionalProperties", "allOf", "anyOf", "contains", "contentSchema",
  "else", "if", "items", "not", "oneOf", "prefixItems", "propertyNames", "then",
  "unevaluatedItems", "unevaluatedProperties",
]);

// The Codex integer decoder rejects u64::MAX (often serialized as a
// rounded double) with HTTP 500. Only drop bounds that cannot constrain
// ANY signed int64; do not erase contradictory limits or floating ranges.
const INT64_LIMIT = 2 ** 63;
function redundantIntegerBound(type, key, value) {
  if (type !== "integer" || !Number.isInteger(value)) return false;
  return (key === "maximum" || key === "exclusiveMaximum") ? value >= INT64_LIMIT
    : (key === "minimum" || key === "exclusiveMinimum") && value < -INT64_LIMIT;
}

// A schema map has arbitrary keys (including "__proto__"). Clone with spread
// only when a descendant changes, so even those keys remain own data fields.
function stripNode(node, stats, isMap = false) {
  if (!node || typeof node !== "object") return node;
  const collection = isMap || Array.isArray(node);
  let next = node;
  for (const [key, value] of Object.entries(node)) {
    if (!collection && (key === "uniqueItems" || redundantIntegerBound(node.type, key, value) ||
      (key === "pattern" && (hasUnicodePropertyEscape(value) || hasLookaround(value))))) {
      if (next === node) next = { ...node };
      delete next[key];
      stats.removed++;
      continue;
    }
    const nestedMap = !collection && SCHEMA_MAPS.has(key);
    if (!collection && !nestedMap && !SUBSCHEMAS.has(key)) continue;
    const cleaned = stripNode(value, stats, nestedMap);
    if (cleaned === value) continue;
    if (next === node) next = Array.isArray(node) ? node.slice() : { ...node };
    next[key] = cleaned;
  }
  return next;
}

export function stripCodexUnsupportedPatterns(schema, stats = { removed: 0 }) {
  return stripNode(schema, stats);
}
