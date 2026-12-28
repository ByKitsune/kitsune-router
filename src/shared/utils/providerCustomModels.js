import { CAPACITY_META, getModelKind, getModelTargetFormat, getModelsByProviderId, isAdvertisedModel, PROVIDER_ID_TO_ALIAS } from "@/shared/constants/models.js";
import { AI_PROVIDERS, getProviderAlias, isAnthropicCompatibleProvider, isCustomEmbeddingProvider, isOpenAICompatibleProvider, MEDIA_PROVIDER_KINDS, resolveProviderId } from "@/shared/constants/providers.js";
import { TTS_PROVIDER_CONFIG } from "@/shared/constants/ttsProviders.js";
import { createDisabledModelMatcher } from "./disabledModels.js";
import { providerPrefixError } from "./providerNodePrefix.js";
import { getProviderIdentityTokens } from "open-sse/providers/identity.js";
import { getModelSupportedFormats } from "open-sse/config/providerModels.js";
import { compatibleModelApi, getTargetFormat } from "open-sse/services/provider.js";
import { FORMATS, isGoogleFormat } from "open-sse/translator/formats.js";
import { isGpt63AstraModel } from "open-sse/config/models.js";
import { getCapabilitiesForModel, withDeclaredCapabilities } from "open-sse/providers/capabilities.js";

export const MODEL_KIND_LABELS = Object.fromEntries([
  ["llm", "Chat / LLM"],
  ...MEDIA_PROVIDER_KINDS.map(({ id, label }) => [id, label]),
]);
export const MODEL_LIMIT_FIELDS = [
  { key: "contextWindow", label: "Context window", aliases: ["context_length", "context_window", "contextLength"] },
  { key: "maxInput", label: "Max input", aliases: ["max_input_tokens", "maxInputTokens"] },
  { key: "maxOutput", label: "Max output", aliases: ["max_completion_tokens", "max_output_tokens", "maxOutputTokens"] },
];
export const MODEL_IMPORT_BATCH = 500;
const CHAT = ["llm"];
const OPENAI_NODE = ["llm", "imageToText", "embedding"];
const ANTHROPIC_NODE = ["llm", "imageToText"];
const EMBEDDING_NODE = ["embedding"];

export function providerModelKinds(providerId) {
  if (isCustomEmbeddingProvider(providerId)) return EMBEDDING_NODE;
  if (isOpenAICompatibleProvider(providerId)) return OPENAI_NODE;
  if (isAnthropicCompatibleProvider(providerId)) return ANTHROPIC_NODE;
  const provider = AI_PROVIDERS[providerId];
  const kinds = provider?.serviceKinds || CHAT;
  return provider?.hiddenKinds ? kinds.filter(kind => !provider.hiddenKinds.includes(kind)) : kinds;
}

export function canProbeModelKind(kind) {
  return kind === "llm" || kind === "embedding" || kind === "image" || kind === "stt";
}

// The adapter forwards a Chat request, not an audio transcription job. A
// declaration cannot create a supported audio block in a Messages transport.
export function supportsChatAudio(providerId, id, apiType, upstreamApi) {
  if (providerId === "codex") return isGpt63AstraModel(id);
  if (isOpenAICompatibleProvider(providerId)) apiType = compatibleModelApi(upstreamApi, FORMATS.OPENAI) ?? apiType;
  const alias = PROVIDER_ID_TO_ALIAS[providerId] || providerId;
  const formats = getModelSupportedFormats(alias, id);
  if (formats?.includes(FORMATS.OPENAI)) return true;
  const target = getModelTargetFormat(alias, id) || getTargetFormat(providerId, { providerSpecificData: { apiType } });
  return target === FORMATS.OPENAI || isGoogleFormat(target);
}

export function providerModelPrefix(id, prefix, nodes) {
  if (providerPrefixError(prefix) || prefix !== prefix.trim()
    || nodes.some(node => node.id !== id && (node.prefix === prefix || node.id === prefix))) return id;
  return prefix;
}

export function validModelKeyPart(value) {
  return typeof value === "string" && !!value.trim() && !/[|\p{Cc}]/u.test(value);
}

// Keep explicit negative flags separate from an absent declaration. Only
// expose known fields: an upstream catalog is not a trusted settings payload.
export function declaredModelCaps(row) {
  const caps = {};
  const inputs = row.architecture?.input_modalities ?? row.input_modalities ?? row.inputModalities;
  if (Array.isArray(inputs) && inputs.length && inputs.every(value => typeof value === "string")) {
    if (inputs.includes("image")) caps.vision = true;
    else if (inputs.includes("text")) caps.vision = false;
    if (inputs.includes("audio")) caps.audioInput = true;
  }
  for (const key of Object.keys(CAPACITY_META)) {
    const value = row.caps?.[key] ?? row.capabilities?.[key] ?? row[key];
    if (typeof value === "boolean") caps[key] = value;
  }
  for (const { key, aliases } of MODEL_LIMIT_FIELDS) {
    let value = row.caps?.[key] ?? row.capabilities?.[key] ?? row[key];
    if (value == null) {
      for (const alias of aliases) {
        if (row.contextLengthEstimated === true && (alias === "contextLength" || alias === "context_length")) continue;
        value = row.caps?.[alias] ?? row.capabilities?.[alias] ?? row[alias];
        if (value != null) break;
      }
    }
    // llama.cpp-compatible listings can report the loaded context, not an
    // independent input or generation limit, under meta.n_ctx.
    if (key === "contextWindow") value ??= row.meta?.n_ctx;
    if (Number.isSafeInteger(value) && value > 0) caps[key] = value;
  }
  return caps;
}

// Do not promote inferred defaults to operator declarations when editing an
// unrelated field. Explicit null resets just that field inside the upsert.
export function modelCapabilityPatch(initial, draft, providerId, id) {
  const patch = {};
  for (const key of [...Object.keys(CAPACITY_META), "unlisted", "upstreamApi"]) {
    if (draft[key] !== initial[key]) patch[key] = draft[key] ?? null;
  }
  for (const { key } of MODEL_LIMIT_FIELDS) {
    if (draft[key] === initial[key]) continue;
    if (draft[key] === "" || draft[key] == null) {
      if (initial[key] != null) patch[key] = null;
      continue;
    }
    const value = Number(draft[key]);
    if (!Number.isSafeInteger(value) || value <= 0) return { error: "Enter a positive whole number of tokens." };
    if (key === "maxOutput" && withDeclaredCapabilities(null, { maxOutput: value }, providerId, id)?.maxOutput !== value) {
      return { error: "Max output exceeds the gateway limit for this model." };
    }
    if (value !== initial[key]) patch[key] = value;
  }
  return { caps: patch };
}

// A raw Models API object discriminator is not a service type. Retain an
// explicit kind even when another service has the same provider/model ID.
export function catalogModelKind(model) {
  if (model?.kind) return model.kind;
  if (["model", "base", "fine-tuned"].includes(model?.type)) return getModelKind({ ...model, type: undefined }, "llm");
  return getModelKind(model, "llm");
}

function catalogPrice(row) {
  const prices = row.pricing;
  if (!prices || typeof prices !== "object" || Array.isArray(prices)) return row.isFree === true ? "free" : "unknown";
  let zero = true;
  for (const field of Object.values(prices)) {
    const price = typeof field === "string" && field.trim() ? Number(field) : field;
    if (Number.isFinite(price) && price > 0) return "paid";
    if (price !== 0) zero = false;
  }
  // Zero text rates alone cannot erase a charge for requests, images or audio.
  if (row.isFree === true || (zero && Object.hasOwn(prices, "prompt") && Object.hasOwn(prices, "completion"))) return "free";
  return "unknown";
}

export function importCandidates(rows, existing, providerId, apiType) {
  const kinds = providerModelKinds(providerId);
  const seen = new Set(existing.map(row => `${getModelKind(row, "llm")}|${row.id}`));
  const result = [];
  for (const row of rows) {
    const id = row?.id || row?.model || row?.name;
    if (!validModelKeyPart(id) || id !== id.trim() || row.deprecated === true) continue;
    const type = catalogModelKind({ ...row, id });
    const key = `${type}|${id}`;
    if (seen.has(key) || !kinds.includes(type)) continue;
    seen.add(key);
    const caps = declaredModelCaps(row);
    if ((type !== "llm" && type !== "imageToText") || !supportsChatAudio(providerId, id, apiType)) delete caps.audioInput;
    const name = typeof row.name === "string" && row.name.trim() ? row.name : id;
    result.push({ key, price: catalogPrice(row), model: { id, name, type, caps } });
  }
  return result;
}

// Both the management card and the runnable example consume this same list.
// Presets retain their provider-specific controls. Custom IDs never inherit
// parameters, voice IDs, or edit capabilities from a different model.
export function mediaModelChoices(providerId, kind, displayAlias, customModels = [], disabledIds = []) {
  const alias = getProviderAlias(providerId);
  const providerAlias = resolveProviderId(alias) === providerId ? alias : providerId;
  const disabled = createDisabledModelMatcher(providerId, disabledIds);
  const custom = getProviderCustomModelRows({ providerAlias, displayAlias, customModels, type: kind, includeLegacyAliases: false });
  const vision = kind === "imageToText";
  let declarations;
  let chats;
  if (vision) {
    chats = getProviderCustomModelRows({ providerAlias, displayAlias, customModels, type: "llm", includeLegacyAliases: false });
    declarations = new Map(custom.map(row => [row.id, row.caps?.vision ?? true]));
    for (const row of chats) {
      if (typeof row.caps?.vision === "boolean") declarations.set(row.id, row.caps.vision);
    }
  }
  const selectable = id => validModelKeyPart(id) && !disabled(id) && declarations?.get(id) !== false
    && isAdvertisedModel(providerId, { id, isCustom: true }, undefined, vision ? "llm" : kind);
  let presets = getModelsByProviderId(providerId)
    .filter(row => row.kinds ? row.kinds.includes(kind) : getModelKind(row, "llm") === kind);
  if (kind === "tts" && !presets.length) {
    const configured = AI_PROVIDERS[providerId]?.ttsConfig?.models;
    const key = TTS_PROVIDER_CONFIG[providerId]?.modelKey;
    presets = configured?.length ? configured : key ? getModelsByProviderId(key) : [];
  }
  const rows = [];
  const seen = new Set();
  for (const row of presets) {
    if (!row?.id || seen.has(row.id) || disabled(row.id) || declarations?.get(row.id) === false || !isAdvertisedModel(providerId, row, undefined, kind)) continue;
    seen.add(row.id);
    rows.push(getModelKind(row) === kind ? row : { ...row, kind });
  }
  for (const row of custom) {
    if (seen.has(row.id) || !selectable(row.id)) continue;
    seen.add(row.id);
    rows.push(row);
  }
  // Image understanding is a native Chat request. Offer declared vision
  // routes without treating them as removable image-generator registrations.
  if (vision) {
    for (const row of [...chats, ...getModelsByProviderId(providerId)]) {
      if (seen.has(row.id) || disabled(row.id) || getModelKind(row, "llm") !== "llm") continue;
      const candidate = row.source === "custom" ? { id: row.id, isCustom: true } : row;
      if (!isAdvertisedModel(providerId, candidate, undefined, "llm")) continue;
      if ((declarations.get(row.id) ?? getCapabilitiesForModel(providerId, row.id).vision) !== true) continue;
      seen.add(row.id);
      rows.push({ id: row.id, name: row.name || row.id, kind: "imageToText" });
    }
  }
  return { rows, selectable, providerAlias, displayAlias: displayAlias || providerAlias };
}

export function getProviderCustomModelRows({
  customModels = [], modelAliases = {}, providerAlias, displayAlias = providerAlias,
  builtInModels = [], type = "llm", includeLegacyAliases = true,
}) {
  const owners = new Set(getProviderIdentityTokens(providerAlias));
  if (displayAlias !== providerAlias && !providerPrefixError(displayAlias)) owners.add(displayAlias);
  const builtIn = new Set(builtInModels.map(model => `${getModelKind(model, "llm")}|${model.id}`));
  const seen = new Set();
  const rows = [];
  const typedIds = new Set();
  for (const model of customModels) {
    if (typeof model?.id !== "string" || !model.id || !owners.has(model.providerAlias)) continue;
    const rowType = getModelKind(model, "llm");
    if (rowType !== "llm") typedIds.add(model.id);
    if (type && rowType !== type) continue;
    const key = `${rowType}|${model.id}`;
    if (builtIn.has(key) || seen.has(key)) continue;
    seen.add(key);
    const storedType = model.type || model.kind || "llm";
    rows.push({
      id: model.id, name: model.name || model.id, fullModel: `${displayAlias}/${model.id}`,
      source: "custom", type: rowType,
      ...(storedType !== rowType ? { storedType } : {}),
      ...(model.providerAlias !== providerAlias ? { storageAlias: model.providerAlias } : {}),
      ...(model.caps ? { caps: model.caps } : {}),
    });
  }
  if (!includeLegacyAliases || (type && type !== "llm")) return rows;
  for (const [alias, target] of Object.entries(modelAliases || {})) {
    const slash = typeof target === "string" ? target.indexOf("/") : -1;
    const owner = slash > 0 ? target.slice(0, slash) : target?.provider;
    const id = slash > 0 ? target.slice(slash + 1) : target?.model;
    if (!owners.has(owner) || typeof id !== "string") continue;
    const key = `llm|${id}`;
    if (!id || typedIds.has(id) || builtIn.has(key) || seen.has(key)) continue;
    seen.add(key);
    rows.push({ id, alias, fullModel: `${displayAlias}/${id}`, source: "legacyAlias", type: "llm" });
  }
  return rows;
}
