// Rebuild with a directory containing the raw modelsdev.json and provider-id.json
// files from the public URLs in the corresponding capture manifest.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { getModelsDevProviderId } from "../open-sse/providers/catalogProviders.js";
import { publisherModelKind, publisherRetirementDate } from "../open-sse/providers/models/publisherCatalog.js";

const [directory, manifestFile, check] = process.argv.slice(2);
if (!directory || !manifestFile || (check && check !== "--check")) throw new Error("Expected capture directory, manifest, and optional --check");
const manifest = JSON.parse(readFileSync(manifestFile, "utf8"));
function verifiedCapture(id) {
  const bytes = readFileSync(join(directory, id + ".json"));
  if (createHash("sha256").update(bytes).digest("hex") !== manifest.sources[id]?.sha256) {
    throw new Error("Source digest mismatch for " + id);
  }
  return JSON.parse(bytes);
}

function chatEndpoint(provider, row) {
  const kind = publisherModelKind(provider, row);
  switch (provider) {
    case "openrouter": return Array.isArray(row.endpoints) && kind !== null && row.architecture?.output_modalities?.includes("text")
      && row.architecture.output_modalities.length === 1;
    case "kilo-gateway": return row.architecture?.output_modalities?.includes("text")
      && row.architecture.output_modalities.length === 1;
    case "vercel-ai-gateway":
    case "venice": return kind === "llm" && row.model_spec?.offline !== true;
    case "chutes": return row.output_modalities?.includes("text");
    case "ollama": return row.capabilities?.includes("completion");
    case "morph": return !row.variant && row.is_ready !== false && row.output_modalities?.some(modality => modality.type === "text");
    default: throw new Error("Unknown gateway " + provider);
  }
}

const catalog = verifiedCapture("modelsdev");
const lines = ["// Generated from publisher catalogs and models.dev by generate-gateway-chat-catalog.mjs.",
  "// Each tuple is a literal chat route, its display name and optional publisher retirement date.",
  "export const gatewayChatCatalog = {"];
for (const provider of Object.keys(manifest.sources).filter(key => key !== "modelsdev").sort()) {
  const payload = verifiedCapture(provider);
  const records = payload.data ?? payload.models;
  const product = catalog[getModelsDevProviderId(provider)]?.models;
  if (!product || !Array.isArray(records) || !records.length || payload.links?.next
    || payload.total_count !== undefined && records.length !== payload.total_count) throw new Error("Incomplete source for " + provider);
  const selected = new Map();
  for (const row of records) {
    const id = provider === "ollama" ? row.model : row.id;
    const reference = Object.hasOwn(product, id) && product[id];
    if (!reference || reference.id !== id || !reference.modalities?.input?.includes("text")
      || !reference.modalities?.output?.includes("text") || !chatEndpoint(provider, row)) continue;
    // Only a publisher's retirement notice establishes a dated lifecycle entry.
    const date = publisherRetirementDate(provider, row);
    if (reference.status === "deprecated" && !date) continue;
    const name = row.model_spec?.name || row.name || reference.name || id;
    const tuple = date ? [id, name, date] : [id, name];
    if (selected.has(id) && JSON.stringify(tuple) !== JSON.stringify(selected.get(id))) throw new Error("Conflicting duplicate " + id);
    selected.set(id, tuple);
  }
  lines.push("  " + JSON.stringify(provider) + ": [");
  for (const id of [...selected.keys()].sort()) lines.push("    " + JSON.stringify(selected.get(id)) + ",");
  lines.push("  ],");
  console.log(provider, selected.size);
}
lines.push("};", "");
const text = lines.join("\n");
const target = new URL("../open-sse/providers/metadata/gatewayChatCatalog.js", import.meta.url);
if (!check) writeFileSync(target, text);
else if (readFileSync(target, "utf8") !== text) throw new Error("Generated catalog differs from verified captures");
