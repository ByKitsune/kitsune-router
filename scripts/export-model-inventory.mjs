// Export the built-in registry with the limits and rates visible at this observation.
// Usage: bun scripts/export-model-inventory.mjs modelsdev.json ISO_TIMESTAMP > inventory.csv
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import registry from "../open-sse/providers/registry/index.js";
import { capabilitiesFromServiceKind, getCapabilitiesForModel, withDeclaredCapabilities } from "../open-sse/providers/capabilities.js";
import { getModelsDevProviderId } from "../open-sse/providers/catalogProviders.js";
import { applyReviewedCapabilities, getReviewedModelMetadata } from "../open-sse/providers/metadata/reviewed.js";
import { providerEntries } from "./registry-inventory-entries.mjs";
import { getPricingForModel } from "../open-sse/providers/pricing.js";
import observation from "../open-sse/providers/metadata/modelsDevPricingCurrent.js";
import { parsePricingTimestamp } from "../open-sse/config/timeOfUsePricing.js";

const [snapshot, timestamp = observation.source.verifiedAtUtc] = process.argv.slice(2);
if (!snapshot) throw new Error("Pass the full models.dev JSON used by the current pricing observation");
const bytes = readFileSync(snapshot);
if (createHash("sha256").update(bytes).digest("hex") !== observation.source.sha256) {
  throw new Error("Input does not match the bundled models.dev observation");
}
const catalog = JSON.parse(bytes);
const quoteAt = parsePricingTimestamp(timestamp);
if (!quoteAt) throw new Error("Pass a quote timestamp with an explicit time zone");
const columns = [
  "provider", "route_prefix", "model", "name", "kind", "registry_status", "lifecycle_note",
  "entry_role", "registry_sources", "provider_hidden", "public_model_id", "route_limitations", "quote_at_utc",
  "context_tokens", "max_input_tokens", "max_output_tokens",
  "input_usd_per_million", "output_usd_per_million", "cache_read_usd_per_million",
  "cache_write_usd_per_million", "cache_write_1h_usd_per_million", "router_token_quote",
  "billing_kind", "billing_unit", "reviewed_billing_terms", "reviewed_sources",
  "modelsdev_observed_at", "modelsdev_product", "modelsdev_model", "modelsdev_status", "modelsdev_release_date",
  "modelsdev_last_updated", "modelsdev_limits", "modelsdev_cost",
];

function csvCell(value) {
  if (value == null) return "";
  const text = typeof value === "object" ? JSON.stringify(value) : String(value);
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

// The server validates DATA_DIR during import. Point it at a private empty
// directory before importing; the static projection itself performs no DB reads.
async function loadStaticListings() {
  const scratch = mkdtempSync(join(tmpdir(), "kitsune-model-inventory-"));
  process.env.DATA_DIR = scratch;
  try {
    const { buildStaticModelsList } = await import("../src/app/api/v1/models/route.js");
    const byKind = new Map();
    const serviceKinds = [...new Set(registry.flatMap(provider => provider.serviceKinds || []))]
      .filter(kind => kind !== "llm");
    for (const kind of ["llm", ...serviceKinds, "webSearch", "webFetch"]) {
      const rows = await buildStaticModelsList([kind]);
      byKind.set(kind, new Map(rows.map(row => [row.id, row])));
    }
    return byKind;
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

const publicByKind = await loadStaticListings();
const lines = [columns.join(",")];
for (const provider of registry) {
  const providerColumns = {
    provider: provider.id,
    route_prefix: provider.alias || provider.id,
    provider_hidden: provider.hidden === true,
    quote_at_utc: quoteAt.toISOString(),
    modelsdev_observed_at: observation.source.verifiedAtUtc,
  };
  const product = getModelsDevProviderId(provider.id);
  const entries = [...providerEntries(provider)];
  if (!entries.length) {
    const row = { ...providerColumns, registry_status: "no-static-models" };
    lines.push(columns.map(key => csvCell(row[key])).join(","));
    continue;
  }
  for (const { model, kind, sources, role } of entries) {
    const record = getReviewedModelMetadata(provider.id, model.id);
    const billing = record?.billing;
    const modelId = model.upstreamModelId || model.id;
    const reference = role === "model" ? catalog[product]?.models?.[modelId] : undefined;
    const listings = publicByKind.get(kind);
    const listed = listings?.get(`${providerColumns.route_prefix}/${model.id}`) || listings?.get(`${provider.id}/${model.id}`);
    const base = kind === "llm" || kind === "imageToText" ? { ...getCapabilitiesForModel(provider.id, model.id) }
      : { contextWindow: null, maxInput: null, maxOutput: null, ...capabilitiesFromServiceKind(kind) };
    const declaredLimits = {
      contextWindow: model.contextWindow ?? model.contextLength,
      maxInput: model.maxInput ?? model.maxInputTokens,
      maxOutput: model.maxOutput ?? model.maxOutputTokens,
    };
    for (const [key, value] of Object.entries(declaredLimits)) if (Number.isFinite(value)) base[key] = value;
    const caps = listed?.capabilities || withDeclaredCapabilities(applyReviewedCapabilities(base, provider.id, model.id), model.caps, provider.id, model.id);
    const quote = getPricingForModel(provider.id, model.id, { timestamp });
    const row = {
      ...providerColumns, model: model.id, name: model.name, kind,
      registry_status: model.deprecated || record?.limits?.lifecycle?.status === "deprecated" ? "deprecated"
        : record?.limits?.routeAvailable === false || record?.limits?.routeSupported === false ? "unavailable"
        : listed || sources.includes("models") ? "registered" : "service-declaration-only",
      lifecycle_note: model.deprecationNotice || record?.limits?.retirementReason || record?.limits?.routeUnavailableReason || record?.limits?.lifecycle,
      entry_role: role, registry_sources: sources, public_model_id: listed?.id, route_limitations: record?.limits?.routeLimitations,
      context_tokens: caps.contextWindow, max_input_tokens: caps.maxInput, max_output_tokens: caps.maxOutput,
      input_usd_per_million: quote?.input, output_usd_per_million: quote?.output,
      cache_read_usd_per_million: quote?.cached, cache_write_usd_per_million: quote?.cache_creation,
      cache_write_1h_usd_per_million: quote?.cache_creation_1h,
      router_token_quote: quote, billing_kind: billing?.kind, billing_unit: billing?.unit,
      reviewed_billing_terms: billing, reviewed_sources: record?.sources,
      modelsdev_product: reference && product, modelsdev_model: reference && modelId,
      modelsdev_status: reference?.status, modelsdev_release_date: reference?.release_date,
      modelsdev_last_updated: reference?.last_updated,
      modelsdev_limits: reference?.limit, modelsdev_cost: reference?.cost,
    };
    lines.push(columns.map(key => csvCell(row[key])).join(","));
  }
}
process.stdout.write(lines.join("\n") + "\n");
