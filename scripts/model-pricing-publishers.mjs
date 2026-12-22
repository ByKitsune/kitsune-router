import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const latestManifest = fileURLToPath(new URL("../docs/audit/data/2026-12-22-primary-pricing-captures.json", import.meta.url));
const previousManifest = fileURLToPath(new URL("../docs/audit/data/2026-12-12-primary-pricing-captures.json", import.meta.url));
const chatKinds = ["llm", "imageToText"];
const gatewayKinds = row => {
  const outputs = row.architecture?.output_modalities || [];
  return [...(outputs.includes("text") ? chatKinds : []), ...(outputs.includes("image") ? ["image"] : []),
    ...(outputs.includes("audio") ? ["audio", "tts"] : [])];
};
const vercelKinds = { language: chatKinds, embedding: ["embedding"], speech: ["tts"], transcription: ["stt"],
  realtime: ["audio"], image: ["image"], video: ["video"] };
const specs = [
  ["chutes", "chutes", () => chatKinds, row => row.pricing],
  ["openrouter", "openrouter", gatewayKinds, row => row.pricing],
  ["kilo-gateway", "kilo-gateway", gatewayKinds, row => row.pricing],
  ["vercel-ai-gateway", "vercel-ai-gateway", row => Object.hasOwn(vercelKinds, row.type) ? vercelKinds[row.type] : [], row => row.pricing],
  ["venice", "text", () => chatKinds, row => row.model_spec?.pricing],
  ["venice", "embedding", () => ["embedding"], row => row.model_spec?.pricing],
  ["nebius", "nebius", row => row.model_type === "embedding" ? ["embedding"] : chatKinds, row => ({
    input_price_per_million_tokens: row.input_price_per_million_tokens,
    output_price_per_million_tokens: row.output_price_per_million_tokens,
    input_cached_price_per_million_tokens: row.input_cached_price_per_million_tokens,
  })],
];

export function loadPublisherPricingReferences(directory, timestamp) {
  const prices = new Map();
  if (!directory) return prices;
  const latest = JSON.parse(readFileSync(latestManifest, "utf8"));
  const evidence = Date.parse(timestamp) >= Date.parse(latest.openrouter.verifiedAtUtc)
    ? latest : JSON.parse(readFileSync(previousManifest, "utf8"));
  for (const [provider, key, kindsFor, pricingFor] of specs) {
    const source = evidence[key];
    if (key === "chutes" && evidence !== latest) continue;
    const bytes = readFileSync(join(directory, source.file));
    const hash = createHash("sha256").update(bytes).digest("hex");
    if (hash !== source.sha256 || bytes.length !== source.bytes) throw new Error(`Publisher capture differs from the pinned bytes for ${key}`);
    const payload = JSON.parse(bytes);
    const entries = payload.data || payload;
    if (!Array.isArray(entries) || entries.length !== source.rows) throw new Error(`Publisher capture has the wrong row count for ${key}`);
    if (Date.parse(timestamp) < Date.parse(source.verifiedAtUtc)) continue;
    const models = provider === "nebius" ? entries.flatMap(row => row.flavors || []) : entries;
    for (const row of models) {
      const id = row.id || row.model_id;
      const pricing = pricingFor(row);
      if (!id || !pricing || typeof pricing !== "object" || Array.isArray(pricing)) continue;
      for (const kind of kindsFor(row)) {
        const index = JSON.stringify([provider, id, kind]);
        if (!prices.has(index)) prices.set(index, { model: id, url: source.url, observedAt: source.verifiedAtUtc, variants: [] });
        const reference = prices.get(index);
        reference.variants.push({ pricing, ...(row.regions && { regions: row.regions }) });
      }
    }
  }
  return prices;
}
