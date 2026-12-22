#!/usr/bin/env bun
// Inventory every configured registry row, including unknown/subscription/media
// cases. A missing dollar estimate is reported with its cause, never changed to zero.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import registry from "../open-sse/providers/registry/index.js";
import { getClaudeReferencePricing } from "../open-sse/config/claudePricing.js";
import { getCodexCreditPricing, getCodexReferencePricing } from "../open-sse/config/codexPricing.js";
import { getPricingForModel } from "../open-sse/providers/pricing.js";
import { getReviewedModelMetadata } from "../open-sse/providers/metadata/reviewed.js";
import { getModelsDevPricingStatus } from "../open-sse/providers/metadata/modelsDevPricing.js";
import current from "../open-sse/providers/metadata/modelsDevPricingCurrent.js";
import { parsePricingTimestamp, getTimeOfUsePricing } from "../open-sse/config/timeOfUsePricing.js";
import { getDeclaredUpstreamModelId } from "../open-sse/providers/identity.js";
import { providerEntries } from "./registry-inventory-entries.mjs";
import { classifyModelPricing } from "./model-pricing-coverage.mjs";
import { loadPublisherPricingReferences } from "./model-pricing-publishers.mjs";

const args = process.argv.slice(2);
const values = Object.create(null);
for (let index = 0; index < args.length; index += 2) {
  if (!["--snapshot", "--timestamp", "--publisher-snapshots", "--json", "--csv"].includes(args[index]) || !args[index + 1]) {
    throw new Error("Usage: audit-model-pricing.mjs --snapshot SNAPSHOT.json [--timestamp ISO_INSTANT] [--publisher-snapshots DIRECTORY] [--json REPORT.json] [--csv REPORT.csv]");
  }
  values[args[index]] = args[index + 1];
}
if (!values["--snapshot"]) throw new Error("Pass --snapshot with the complete current source payload");
const bytes = readFileSync(values["--snapshot"]);
const sha256 = createHash("sha256").update(bytes).digest("hex");
if (sha256 !== current.source.sha256) throw new Error("Audit snapshot differs from the imported current observation");
const catalog = JSON.parse(bytes);
const timestamp = values["--timestamp"] || current.source.verifiedAtUtc;
const auditedAt = parsePricingTimestamp(timestamp);
if (!auditedAt) throw new Error("Pass an explicit valid timestamp with timezone");
const publishers = loadPublisherPricingReferences(values["--publisher-snapshots"], timestamp);
const fields = ["input", "output", "cached", "reasoning", "cache_creation", "cache_creation_1h", "cache_write_30m", "cache_write_12h"];
const rows = [];
for (const provider of registry) for (const { model, kind: serviceKind, sources, role } of providerEntries(provider)) {
  const upstreamModel = getDeclaredUpstreamModelId(provider.id, model.id);
  const price = getPricingForModel(provider.id, model.id, { timestamp });
  const apiEquivalent = getClaudeReferencePricing(provider.id, model.id, { timestamp })
    || getCodexReferencePricing(provider.id, model.id, { timestamp });
  const purchasedCredits = getCodexCreditPricing(provider.id, model.id, { timestamp });
  const published = price?.provenance?.kind === "published-provider-tariff" ? price.provenance : null;
  const reviewed = getReviewedModelMetadata(provider.id, model.id);
  const scheduled = getTimeOfUsePricing(provider.id, upstreamModel, timestamp);
  const catalogStatus = getModelsDevPricingStatus(provider.id, model.id, { timestamp });
  const publisher = publishers.get(JSON.stringify([provider.id, upstreamModel, serviceKind]));
  const knownFields = fields.filter(field => Number.isFinite(price?.[field]));
  const complete = Number.isFinite(price?.input) && Number.isFinite(price?.output);
  const status = complete ? "known-token-reference" : knownFields.length ? "partial-token-reference" : "unknown-token-reference";
  const kind = published ? "metered" : reviewed?.billing?.kind || null;
  const nativeRateAt = reviewed?.billing?.rateObservedAt;
  const nativeRates = !nativeRateAt || auditedAt.getTime() >= Date.parse(nativeRateAt) ? reviewed?.billing?.rates : null;
  const reason = published ? "publisher-token-quote" : price?.provenance?.kind === "models-dev-catalog-estimate" ? "dated-exact-product-catalog-estimate"
    : knownFields.length ? "provider-or-reviewed-reference"
      : /subscription|credits|plan|point/.test(kind || "") ? "subscription-or-credit-product"
        : /enterprise|quote|vault/.test(kind || "") ? "quote-required"
          : reviewed && !["llm", "imageToText"].includes(serviceKind) ? "non-chat-billing-unit"
            : reviewed ? "reviewed-unknown-or-conditional" : catalogStatus.status === "expired" ? "catalog-observation-expired"
              : catalogStatus.reference ? "catalog-reference-not-token-eligible" : "no-exact-product-reference";
  const sourceModel = catalogStatus.reference && catalog[catalogStatus.reference.product]?.models?.[catalogStatus.reference.model];
  const differences = [];
  if (sourceModel?.cost) for (const [field, key] of [["input", "input"], ["output", "output"], ["cached", "cache_read"]]) {
    if (Number.isFinite(sourceModel.cost[key]) && Number.isFinite(price?.[field]) && price[field] !== sourceModel.cost[key]) {
      const delta = Math.abs(sourceModel.cost[key] - price[field]);
      const noise = Number.EPSILON * Math.max(1, Math.abs(sourceModel.cost[key]), Math.abs(price[field])) * 8;
      const status = delta <= noise ? "numeric-representation-only"
        : published ? "direct-publisher-quote" : scheduled ? "time-of-use-schedule"
          : reviewed?.billing?.kind === "neuron-derived-token-quote" ? "native-unit-conversion"
            : reviewed ? "unverified-current-source-conflict" : "review-provider-quote";
      differences.push({ field, reference: sourceModel.cost[key], effective: price[field], status });
    }
  }
  rows.push({ provider: provider.id, model: model.id, upstreamModel, kind: serviceKind, role, registrySources: sources, status, reason,
    ...classifyModelPricing({ serviceKind, reviewed, price, catalogStatus, scheduled, publisher }),
    billingKind: kind, billingUnit: published?.unit || reviewed?.billing?.unit || null,
    billingCurrency: published?.currency || reviewed?.billing?.currency || (knownFields.length ? "USD" : null),
    ...(nativeRates ? { nativeRates, ...(nativeRateAt && { nativeRateAt }) } : {}),
    billingReviewedAt: reviewed?.billing?.reviewedAt || null,
    reviewedSources: reviewed?.sources || [],
    knownFields, unknownFields: fields.filter(field => !knownFields.includes(field)),
    catalogStatus: catalogStatus.status, catalogProduct: catalogStatus.reference?.product || null, catalogModel: catalogStatus.reference?.model || null,
    ...(catalogStatus.reference ? { catalogCost: catalogStatus.reference.cost } : {}),
    ...(publisher ? { publisher } : {}),
    ...(apiEquivalent && { apiEquivalent }), ...(purchasedCredits && { purchasedCredits }),
    ...(price ? { effectivePrice: price } : {}), ...(differences.length ? { differences } : {}),
  });
}
const counts = (key) => Object.fromEntries([...new Set(rows.map(row => row[key]))].map(value => [value, rows.filter(row => row[key] === value).length]));
const report = { source: current.source, auditedAt: timestamp,
  scope: "Every built-in provider/model/service identity, including nested model lists and configured service selectors. Identical provider/model/service declarations are merged. Other provider discovery and user-defined routes remain separate.",
  limitations: "No provider call, plan entitlement, invoice or FX validation. Catalog token estimates remain separate from operator overrides and non-token/subscription billing. Differences against reviewed primary/route quotes are not automatically errors.",
  summary: { rows: rows.length, providers: new Set(rows.map(row => row.provider)).size,
    uniquePairs: new Set(rows.map(row => JSON.stringify([row.provider, row.model]))).size,
    coverage: counts("coverage"), coverageReasons: counts("coverageReason"),
    referenceRows: rows.filter(row => row.catalogProduct).length, publisherRows: rows.filter(row => row.publisher).length,
    apiEquivalents: rows.filter(row => row.apiEquivalent).length,
    codexCreditCards: rows.filter(row => row.purchasedCredits).length,
    statuses: counts("status"), reasons: counts("reason"), catalogStatuses: counts("catalogStatus"),
    differingRows: rows.filter(row => row.differences?.length).length }, rows };
if (values["--json"]) writeFileSync(values["--json"], `${JSON.stringify(report, null, 2)}\n`);
if (values["--csv"]) {
  const columns = ["provider", "model", "upstream_model", "kind", "entry_role", "registry_sources", "coverage", "reason", "billing_kind", "billing_unit", "billing_currency",
    ...fields.map(field => `${field}_quote_per_million`), "native_rates", "native_rate_at", "required_rates", "source_urls", "models_dev_product", "models_dev_model",
    "models_dev_price", "publisher_observed_at", "publisher_price_variants",
    "api_equivalent_usd_per_million", "codex_purchased_credits_per_million"];
  const csvCell = value => {
    const raw = value == null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
    const safe = typeof value === "string" && /^[\s]*[=+\-@\t\r\n]/.test(raw) ? `'${raw}` : raw;
    return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
  };
  const lines = rows.map(row => [row.provider, row.model, row.upstreamModel, row.kind, row.role, row.registrySources.join(" "), row.coverage,
    row.coverageReason, row.billingKind, row.billingUnit, row.billingCurrency, ...fields.map(field => row.effectivePrice?.[field]),
    row.nativeRates, row.nativeRateAt, row.requiredRates.join(" "),
    row.evidence.join(" "), row.catalogProduct, row.catalogModel, row.catalogCost, row.publisher?.observedAt, row.publisher?.variants, row.apiEquivalent, row.purchasedCredits]);
  writeFileSync(values["--csv"], `${[columns, ...lines].map(line => line.map(csvCell).join(",")).join("\n")}\n`);
}
console.log(JSON.stringify(report.summary, null, 2));
