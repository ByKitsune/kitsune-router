import { Buffer } from "node:buffer";

// OpenAI base64 embeddings contain little-endian IEEE-754 float32 values,
// not arbitrary bytes. Buffer's decoder alone ignores malformed characters.
function base64Width(value) {
  if (!value.length || value.length % 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return 0;
  if (value.endsWith("=") && Buffer.from(value.slice(-4), "base64").toString("base64") !== value.slice(-4)) return 0;
  const bytes = Buffer.from(value, "base64");
  if (bytes.length % 4) return 0;
  for (let offset = 0; offset < bytes.length; offset += 4) {
    if (!Number.isFinite(bytes.readFloatLE(offset))) return 0;
  }
  return bytes.length / 4;
}

function encodeFloats(vector) {
  const bytes = Buffer.allocUnsafe(vector.length * 4);
  for (let i = 0; i < vector.length; i++) bytes.writeFloatLE(vector[i], i * 4);
  return bytes.toString("base64");
}

// The normalized provider document belongs to this attempt. Reorder indexed
// rows only when necessary and encode numeric-only providers locally.
export function normalizeVectors(result, { expected, documents, params, defaultWidth }) {
  const data = result?.data;
  const rows = data ?? result?.embeddings;
  if (!Array.isArray(rows) || rows.length !== expected || (result.object != null && result.object !== "list") ||
      (data != null && result.embeddings != null)) return false;
  const indexed = data && rows[0]?.index !== undefined;
  const encoded = typeof (data ? rows[0]?.embedding : rows[0]) === "string";
  const base64 = params.encoding_format === "base64";
  if (encoded && !base64) return false;
  let width = params.dimensions ?? defaultWidth;
  let reordered;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const vector = data ? row?.embedding : row;
    if (data && (row?.error != null || row?.success === false || (row?.object != null && row.object !== "embedding") ||
        (typeof row?.status === "string" && /^(failed|error|cancelled|canceled|incomplete|pending|processing|queued)$/i.test(row.status)))) return false;
    if (indexed) {
      const index = row?.index;
      if (!Number.isInteger(index) || index < 0 || index >= expected) return false;
      if (index !== i && !reordered) reordered = rows.slice(0, i);
      if (reordered) {
        if (reordered[index] !== undefined) return false;
        reordered[index] = row;
      }
    } else if (row?.index !== undefined) return false;
    if (encoded) {
      if (typeof vector !== "string") return false;
      const size = base64Width(vector);
      if (!size || (width != null && width !== size)) return false;
      width = size;
    } else {
      if (!Array.isArray(vector) || !vector.length || (width != null && width !== vector.length)) return false;
      for (const value of vector) if (typeof value !== "number" || !Number.isFinite(Math.fround(value))) return false;
      width = vector.length;
      if (base64) {
        if (data) row.embedding = encodeFloats(vector);
        else rows[i] = encodeFloats(vector);
      }
    }
  }
  if (reordered) result.data = reordered;
  if (documents) {
    if (!indexed) return false;
    let index = 0;
    for (let doc = 0; doc < documents.length; doc++) {
      for (let i = 0; i < documents[doc].length; i++) if (result.data[index++].document_index !== doc) return false;
    }
  }
  return true;
}
