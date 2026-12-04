import { parsePricingTimestamp } from "./timeOfUsePricing.js";

// Global Vertex online and batch rates in USD per million tokens. The fourth
// cell is the separately dated cache-write tariff on Neon and Hydrogen.
const carbonArgonTariff = {
  from: "2026-12-01T00:00:00Z", standard: [4, 20, 0.2], priority: [7.2, 36, 0.36], batch: [2, 10, 0.1],
};
export const VERTEX_GEMINI_4 = {
  "gemini-4-neon": { name: "Gemini 4 Neon", nonStreamMaxOutput: 65536,
    tariff: { from: "2026-12-03T15:43:28Z", standard: [3, 15, 0.15, 3.75], priority: [5.4, 27, 0.27, 6.75], batch: [1.5, 7.5, 0.075, 1.875] } },
  "gemini-4-hydrogen": { name: "Gemini 4 Hydrogen", nonStreamMaxOutput: 65536,
    tariff: { from: "2026-12-03T15:43:28Z", standard: [1.5, 7.5, 0.075, 1.875], priority: [2.7, 13.5, 0.135, 3.375], batch: [0.75, 3.75, 0.0375, 0.9375] } },
  "gemini-4-carbon": { name: "Gemini 4 Carbon", nonStreamMaxOutput: 32768, tariff: carbonArgonTariff },
  "gemini-4-argon": { name: "Gemini 4 Argon", nonStreamMaxOutput: 32768, tariff: carbonArgonTariff },
};

export const VERTEX_PRICING_SOURCE = "https://cloud.google.com/model-garden/pricing";
export const VERTEX_CACHE_WRITE_FROM = "2027-01-12T00:00:00Z";

export function getVertexGemini4Pricing(model, { timestamp = Date.now() } = {}) {
  if (!Object.hasOwn(VERTEX_GEMINI_4, model)) return null;
  const { tariff } = VERTEX_GEMINI_4[model];
  const at = parsePricingTimestamp(timestamp)?.getTime();
  if (!(at >= Date.parse(tariff.from))) return { input: null, output: null, cached: null, cache_creation: null };
  const writeEffective = at >= Date.parse(VERTEX_CACHE_WRITE_FROM);
  const quote = ([input, output, cached, write]) => ({
    input, output, cached, reasoning: output, cache_creation: writeEffective ? write ?? null : null,
  });
  return {
    ...quote(tariff.standard),
    service_tiers: { priority: quote(tariff.priority), batch: quote(tariff.batch) },
    provenance: { kind: "published-provider-tariff", provider: "vertex", model,
      effectiveFrom: writeEffective && tariff.standard.length === 4 ? VERTEX_CACHE_WRITE_FROM : tariff.from,
      sources: [VERTEX_PRICING_SOURCE] },
  };
}
