import { CLOUD_CODE_OUTPUT_SCHEMA as policy } from "../schema/structuredOutput.js";

const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
function unsupported(param) {
  const error = new Error(`This destination cannot preserve ${param}. Remove unsupported schema constraints, omit ${param}, or select a destination that supports the requested structured output.`);
  throw Object.assign(error, { code: "unsupported_parameter", type: "invalid_request_error", status: 400, param });
}

// Only the exact T-or-null case has a lossless legacy representation. In
// particular, never pick a winner of a discriminated union or discard a
// sibling constraint while unwrapping a nullable property.
function nullableOutput(node, param, native) {
  const key = node.anyOf !== undefined ? "anyOf" : "oneOf";
  const choices = node[key];
  if (!Array.isArray(choices) || choices.length !== 2 || !choices.every(record)) unsupported(param);
  const nullIndex = choices.findIndex(choice => Object.keys(choice).length === 1 && (choice.type === "null" ||
    (!native && Array.isArray(choice.type) && choice.type.length === 1 && choice.type[0] === "null")));
  if (nullIndex < 0) unsupported(param);
  const value = choices[1 - nullIndex];
  if (typeof value.type !== "string" || value.nullable !== undefined || value.enum !== undefined) unsupported(param);
  const result = { ...value, nullable: true };
  for (const name of Object.keys(node)) {
    if (name === key) continue;
    if (name === "title" || name === "description") {
      if (result[name] !== undefined && result[name] !== node[name]) unsupported(param);
    } else if (["minimum", "maximum", "minItems", "maxItems"].includes(name)) {
      if (result[name] !== undefined) {
        if (!Number.isFinite(node[name]) || !Number.isFinite(result[name])) unsupported(param);
        if (name.endsWith("Items") && (!Number.isSafeInteger(node[name]) || node[name] < 0 ||
            !Number.isSafeInteger(result[name]) || result[name] < 0)) unsupported(param);
        result[name] = name.startsWith("min") ? Math.max(node[name], result[name]) : Math.min(node[name], result[name]);
        continue;
      }
    } else if (name !== "required" || result.required !== undefined) unsupported(param);
    result[name] = node[name];
  }
  return result;
}

// Separate from the lossy tool sanitizer. Native Schema nodes arrive through
// the Google alias codec; type arrays belong only to the JSON Schema dialect.
export function cloudCodeOutputSchema(schema, param, native = false) {
  let nodes = 0;
  let bytes = 0;
  const charge = value => {
    if (typeof value === "string") {
      if (value.length > policy.maxBytes - bytes) unsupported(param);
      bytes += Buffer.byteLength(value, "utf8") + 4;
      // Even a small input string can expand sixfold in the JSON payload.
      for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i);
        if (code === 34 || code === 92) bytes++;
        else if (code < 32) bytes += (code >= 8 && code <= 13 && code !== 11) ? 1 : 5;
        else if (code >= 0xd800 && code <= 0xdfff) {
          if (value.codePointAt(i) > 0xffff) i++;
          else bytes += 3; // JSON escapes lone UTF-16 surrogates.
        }
      }
    } else bytes += 8;
    if (bytes > policy.maxBytes) unsupported(param);
  };
  const walk = (node, depth) => {
    if (++nodes > policy.maxNodes || depth > policy.maxDepth || !record(node)) unsupported(param);
    if (node.anyOf !== undefined || node.oneOf !== undefined) {
      nodes += 2;
      if (nodes > policy.maxNodes || depth === policy.maxDepth) unsupported(param);
      node = nullableOutput(node, param, native);
      depth++;
    }
    for (const key in node) {
      if (!Object.hasOwn(node, key)) continue;
      charge(key);
      if (!policy.keys.has(key)) unsupported(param);
    }
    let type = node.type;
    let nullable = node.nullable;
    if (nullable !== undefined && typeof nullable !== "boolean") unsupported(param);
    if (Array.isArray(type)) {
      if (native || node.enum !== undefined || type.length !== 2 || !type.includes("null") || nullable === false) unsupported(param);
      type = type.find(value => value !== "null");
      nullable = true;
    }
    if (typeof type !== "string" || type.length > 7) unsupported(param);
    type = type.toLowerCase();
    if (!policy.types.has(type)) unsupported(param);
    charge(type);
    let out = type === node.type ? node : { ...node, type };
    if (nullable !== node.nullable) out.nullable = nullable;
    for (const key of ["title", "description"]) {
      if (node[key] === undefined) continue;
      if (typeof node[key] !== "string") unsupported(param);
      charge(node[key]);
    }
    if (node.properties !== undefined) {
      if (type !== "object" || !record(node.properties)) unsupported(param);
      for (const key in node.properties) {
        if (!Object.hasOwn(node.properties, key)) continue;
        charge(key);
        const child = walk(node.properties[key], depth + 1);
        if (child === node.properties[key]) continue;
        if (out === node) out = { ...node };
        if (out.properties === node.properties) out.properties = { ...node.properties };
        out.properties[key] = child;
      }
    }
    for (const key of ["required", "propertyOrdering"]) {
      if (node[key] === undefined) continue;
      const values = node[key];
      if (type !== "object" || !Array.isArray(values) || values.length > policy.maxNodes) unsupported(param);
      const seen = new Set();
      for (const name of values) {
        if (typeof name !== "string" || seen.has(name) || !node.properties || !Object.hasOwn(node.properties, name)) unsupported(param);
        seen.add(name);
        charge(name);
      }
    }
    if (node.items !== undefined) {
      if (type !== "array") unsupported(param);
      const items = walk(node.items, depth + 1);
      if (items !== node.items) {
        if (out === node) out = { ...node };
        out.items = items;
      }
    } else if (type === "array") unsupported(param);
    if (node.enum !== undefined) {
      if (type !== "string" || !Array.isArray(node.enum) || !node.enum.length) unsupported(param);
      for (const value of node.enum) {
        if (typeof value !== "string") unsupported(param);
        charge(value);
        if (!value.trim()) unsupported(param);
      }
    }
    for (const key of ["minimum", "maximum", "minItems", "maxItems"]) {
      if (node[key] === undefined) continue;
      const length = key === "minItems" || key === "maxItems";
      const value = node[key];
      if (!Number.isFinite(value) || (length ? type !== "array" || !Number.isSafeInteger(value) || value < 0 : !["number", "integer"].includes(type))) unsupported(param);
      charge(value);
    }
    if (out.minimum > out.maximum || out.minItems > out.maxItems ||
        (type === "integer" && Math.ceil(out.minimum) > Math.floor(out.maximum))) unsupported(param);
    return out;
  };
  return walk(schema, 0);
}

// A missing or malformed schema must never silently switch to free-form text.
// Keep the public JSON Schema intact, including $ref and caller-owned keywords.
function readOutputFormat(format, param, nested, allowStrict) {
  if (!record(format)) unsupported(param);
  if (format.type === "text" || format.type === "json_object") {
    if (Object.keys(format).some(key => key !== "type")) unsupported(param);
    return { mime: format.type === "text" ? "text/plain" : "application/json" };
  }
  if (format.type !== "json_schema") unsupported(param);
  const details = nested ? format.json_schema : format;
  if (!record(details) || !record(details.schema) ||
      (details.strict !== undefined && typeof details.strict !== "boolean") ||
      (!allowStrict && details.strict === true) ||
      (nested && Object.keys(format).some(key => key !== "type" && key !== "json_schema")) ||
      Object.keys(details).some(key => !(nested ? policy.schemaKeys : policy.formatKeys).has(key)) ||
      (details.name !== undefined && (typeof details.name !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(details.name))) ||
      (details.description !== undefined && typeof details.description !== "string")) unsupported(param);
  return { mime: "application/json", schema: details.schema };
}

export function geminiOutputConfig(format) {
  const { mime, schema } = readOutputFormat(format, "response_format", true, true);
  return { responseMimeType: mime, ...(schema && { responseJsonSchema: schema }) };
}

// Candidate: upstream PR #4667 at db67d97bcc799adf5cf3e358a0ea96e6d99feb40.
// Only the legacy responseSchema transport is selected here; this is not
// evidence that Cloud Code accepts the public API's responseJsonSchema field,
// or that its Claude backend supports structured generation at all.
export function antigravityOutputConfig(body, model) {
  const request = body?.request || body;
  const config = request?.generationConfig;
  const prefix = body?.request ? "request.generationConfig" : "generationConfig";
  // A native Google request is lowered before admission. Never let a second,
  // foreign carrier through the envelope only to drop it at dispatch.
  if (body?.request) {
    if (request.response_format != null) unsupported("request.response_format");
    if (request.text?.format != null) unsupported("request.text.format");
    if (request.output_config?.format != null) unsupported("request.output_config.format");
  }
  if (config?.responseJsonSchema != null) unsupported(`${prefix}.responseJsonSchema`);
  const formats = [
    ["response_format", body?.response_format, true],
    ["text.format", body?.text?.format, false],
    ["output_config.format", body?.output_config?.format, false],
  ].filter(([, format]) => format != null);
  const native = config?.responseSchema != null || config?.responseMimeType != null;
  if (formats.length > 1 || (formats.length && native)) unsupported(formats[0][0]);
  // Native passthrough does not run a Chat codec. Reject foreign control fields
  // there rather than validate a mapping that dispatch will never apply.
  if (formats.length && (body?.request || Array.isArray(body?.contents))) unsupported(formats[0][0]);
  if (!formats.length && !native) return null;

  let schema;
  let param;
  let mime;
  if (native) {
    param = config.responseSchema != null ? `${prefix}.responseSchema` : `${prefix}.responseMimeType`;
    mime = config.responseMimeType;
    schema = config.responseSchema;
    if (schema != null && mime !== "application/json") unsupported(param);
  } else {
    const [location, format, nested] = formats[0];
    param = location;
    ({ mime, schema } = readOutputFormat(format, param, nested, false));
  }
  if (mime !== "application/json" && mime !== "text/plain") unsupported(param);
  if (mime === "application/json" && !/^gemini(?:-|$)/i.test(model || "")) unsupported(param);
  return { responseMimeType: mime, ...(schema != null ? { responseSchema: cloudCodeOutputSchema(schema, param, native) } : {}) };
}
