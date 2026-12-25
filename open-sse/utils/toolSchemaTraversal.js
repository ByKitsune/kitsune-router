// Only these positions contain subschemas. In particular, a key in a schema
// map is a caller-selected name, and examples, defaults and enum values are data.
const maps = new Set(["properties", "patternProperties", "$defs", "definitions", "dependencies", "dependentSchemas"]);
const lists = new Set(["allOf", "anyOf", "oneOf", "prefixItems", "items"]);
const slots = new Set([
  "items", "additionalItems", "additionalProperties", "unevaluatedProperties", "unevaluatedItems",
  "contains", "if", "then", "else", "not", "propertyNames", "contentSchema",
]);
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

export function forEachToolSubschema(node, visit, google = false) {
  for (const key of Object.keys(node)) {
    const value = node[key];
    if (Array.isArray(value) && (lists.has(key) || (google && key === "any_of"))) {
      for (let i = 0; i < value.length; i++) if (record(value[i])) visit(value[i], key, i);
    } else if (record(value)) {
      if (maps.has(key) || (google && key === "defs")) {
        for (const name of Object.keys(value)) if (record(value[name])) visit(value[name], key, name);
      } else if (slots.has(key)) visit(value, key);
    }
  }
}

// A URI fragment is decoded before interpreting RFC 6901 escape sequences.
// Never dereference a URL, walk inherited keys, or turn a literal into a schema.
export function localToolSchemaTarget(root, reference, maxDepth) {
  if (typeof reference !== "string" || !reference.startsWith("#")) return;
  if (reference === "#") return { target: root, root };
  let pointer;
  try {
    pointer = decodeURIComponent(reference.slice(1));
  } catch {
    return;
  }
  if (!pointer.startsWith("/") || /~(?![01])/.test(pointer)) return;
  // Each schema edge takes at most two tokens (keyword and name/index).
  const parts = pointer.slice(1).split("/", 2 * maxDepth + 1);
  if (parts.length > 2 * maxDepth) return;
  const token = part => part.replaceAll("~1", "/").replaceAll("~0", "~");
  let target = root;
  for (let i = 0; i < parts.length; i++) {
    const key = token(parts[i]);
    if (!record(target) || !Object.hasOwn(target, key)) return;
    if (typeof target.$id === "string" && target.$id) root = target;
    target = target[key];
    const list = (lists.has(key) || key === "any_of") && Array.isArray(target);
    if (list || ((maps.has(key) || key === "defs") && record(target))) {
      if (++i === parts.length) return;
      const name = token(parts[i]);
      if ((list && !/^(?:0|[1-9]\d*)$/.test(name)) || !Object.hasOwn(target, name)) return;
      target = target[name];
    } else if (!slots.has(key)) return;
  }
  if (record(target) || typeof target === "boolean") return { target, root };
}
