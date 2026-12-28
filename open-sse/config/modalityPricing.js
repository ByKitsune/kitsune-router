import { parsePricingTimestamp } from "./timeOfUsePricing.js";

// Standard only, USD/1M tokens. Use the reviewed rates, not the per-image
// examples, embedding dimensions or subscription cards for the same names.
const reviewedAt = "2026-12-28T15:29:08Z";
const images = "https://developers.openai.com/api/docs/pricing.md#image-generation";
const google = "https://aistudio.google.com/docs/pricing";
const imageModels = new Set(["gpt-image-2", "gpt-image-2.5-flare", "gpt-image-2.5-sunburst",
  "gpt-image-2.6-flare", "gpt-image-2.6-sunburst"]);

// These rates live in read-only quote provenance. The writable flat pricing
// fields stay unchanged: an input count alone cannot distinguish text/image.
export function withModalityPricing(quote, provider, model, record, timestamp) {
  const billing = record?.billing;
  if (billing?.kind !== "api" || billing.currency !== "USD") return quote;
  const rates = billing.rates;
  let meters;
  if (provider === "openai" && imageModels.has(model)) {
    // Responses-only cache discounts cannot price a direct Images request.
    meters = { input: { text_tokens: rates.text_input, image_tokens: rates.image_input },
      output: { image_tokens: rates.image_output } };
  } else if (provider === "gemini" && billing.audioInputRates) {
    const { input, cached } = billing.audioInputRates;
    meters = {
      input: { text_tokens: quote.input, image_tokens: quote.input, video_tokens: quote.input, audio_tokens: input },
      cached: { text_tokens: quote.cached, image_tokens: quote.cached, video_tokens: quote.cached, audio_tokens: cached },
    };
  } else if (provider === "gemini" && model === "gemini-embedding-2") {
    meters = { input: { text_tokens: rates.text_input, image_tokens: rates.image_input,
      audio_tokens: rates.audio_input, video_tokens: rates.video_input } };
  } else if (provider === "gemini" && billing.unit === "million_tokens_by_modality") {
    const standard = rates?.standard ?? rates;
    if (standard?.image_output == null && standard?.video_output == null) return quote;
    const text = standard.text_image_video_input ?? standard.text_image_input ?? standard.input;
    const output = standard.text_thinking_output ?? standard.text_and_thinking_output ?? standard.text_output;
    const video = standard.text_image_video_input !== undefined || model === "gemini-3.1-flash-lite-image";
    meters = { input: { text_tokens: text, image_tokens: text, ...(video && { video_tokens: text }) },
      output: { text_tokens: output, ...(standard.image_output != null && { image_tokens: standard.image_output }),
        ...(standard.video_output != null && { video_tokens: standard.video_output }) }, reasoning: output };
  } else return quote;

  // Earlier records supplied these exact components before this review. A
  // later model must never inherit the October capture through its family.
  // For a date-only review the next UTC day is the first complete day.
  const effectiveFrom = billing.rateObservedAt ?? record.provenance?.primaryPricing?.capturedAtUtc ??
    (billing.asOf ? new Date(Date.parse(`${billing.asOf}T00:00:00Z`) + 86400000).toISOString() : reviewedAt);
  const at = timestamp === undefined ? Date.now() : parsePricingTimestamp(timestamp)?.getTime();
  if (!(at >= Date.parse(effectiveFrom))) {
    // Don't pass a measured audio/image leg to an older flat text quote.
    meters = { input: {}, ...(meters.cached && { cached: {} }), ...(meters.output && { output: {} }) };
  }
  return { ...quote, provenance: { kind: "built-in-estimate", provider, model, currency: "USD", unit: "1M tokens by modality",
    verifiedAtUtc: billing.rateObservedAt ?? reviewedAt, effectiveFrom, url: provider === "openai" ? images : `${google}#${model}`, meters } };
}
