import { canonicalizeProviderId, getDeclaredUpstreamModelId } from "./identity.js";
import { ANTIGRAVITY_RETIRED_FLASH_IDS } from "../config/antigravity.js";
import { isRetiredMiMoChannel } from "../config/mimoFree.js";
import { stripModelContextMarker } from "../utils/modelMarkers.js";
import { modelKind, normalizeModelId } from "./models/schema.js";
import REGISTRY from "./registry/index.js";

const openai = "https://developers.openai.com/api/docs/deprecations.md";
const workersAI = "https://developers.cloudflare.com/changelog/post/2026-11-05-planned-model-deprecations/";
const anthropic = "https://platform.claude.com/docs/en/about-claude/model-deprecations";
const together = "https://docs.together.ai/docs/deprecations.md";
const vertex = "https://docs.cloud.google.com/gemini/platform/models/model-versions";
const venice = "https://docs.venice.ai/changelog.md";
const xiaomi = "https://mimo.mi.com/docs/en-US/updates/deprecate";
const qoder = "https://docs.qoder.com/release-notes/model-retirement-notice.md";
const mistral = "https://docs.mistral.ai/getting-started/models";
const veniceCatalog = "https://api.venice.ai/api/v1/models?type=text";

const hostedShutdowns = [
  ["2026-12-15", ["inclusionai/ling-3.0-flash-vl"]],
  ["2026-12-31", ["z-ai/glm-4.5v", "mistralai/codestral-2508", "z-ai/glm-4.5", "microsoft/phi-4"]],
  ["2027-01-10", ["inclusionai/lingsante-3.1-air-vl"]],
  ["2027-01-13", ["openai/gpt-4o-2024-05-13"]],
];

// Exact provider, service kind and wire IDs. Runtime shutdown requires a
// reviewed publisher schedule or confirmed removal, independent of a
// catalog deprecation flag. Never derive this table from model names or gaps.
const shutdowns = [
  // The publisher shut down the endpoint itself, not just its named models.
  ["stability-ai", "image", "2026-12-10T23:59:00-05:00", "https://docs.stability.ai/release-notes", [
    "stable-image-ultra", "stable-image-core", "sd3.5-large", "sd3.5-large-turbo", "sd3.5-medium",
  ], { wholeService: true }],
  ["cloudflare-ai", "llm", "2026-11-20", workersAI, [
    "@cf/deepseek-ai/deepseek-r1-distill-qwen-32b", "@cf/nvidia/nemotron-3-120b-a12b",
    "@cf/deepseek-ai/deepseek-v4-pro-0813", "@cf/deepseek-ai/deepseek-v4-flash-0731",
    "@cf/qwen/qwq-32b", "@cf/qwen/qwen3-30b-a3b-fp8", "@cf/moonshotai/kimi-k2.6",
    "@cf/moonshotai/kimi-k2.7-code", "@cf/zai-org/glm-5.2", "@cf/zai-org/glm-5.3-flash",
    "@cf/meta-llama/llama-2-7b-chat-hf-lora", "@cf/google/gemma-2b-it-lora", "@cf/google/gemma-7b-it-lora",
    "@cf/meta/llama-3.1-8b-instruct-fp8", "@cf/meta/llama-3.2-1b-instruct", "@cf/meta/llama-3.2-3b-instruct",
    "@cf/llava-hf/llava-1.5-7b-hf",
  ]],
  ["cloudflare-ai", "image", "2026-11-20", workersAI, [
    "@cf/stabilityai/stable-diffusion-xl-base-1.0", "@cf/runwayml/stable-diffusion-v1-5-inpainting",
    "@cf/bytedance/stable-diffusion-xl-lightning", "@cf/lykon/dreamshaper-8-lcm",
  ]],
  ["cloudflare-ai", "embedding", "2026-11-20", workersAI, ["@cf/google/embeddinggemma-300m"]],
  ["nvidia", "embedding", "2026-08-24", "https://build.nvidia.com/nvidia/nv-embedqa-e5-v5", ["nvidia/nv-embedqa-e5-v5"]],
  ["kimi", "llm", "2027-01-12T20:00:00+08:00", "https://www.kimi.com/code/docs/en/kimi-code/models.html", ["kimi-for-coding-highspeed"]],
  ["openai", "llm", "2025-10-27", openai, ["o1-mini"]],
  ["openai", "image", "2026-05-12", openai, ["dall-e-2", "dall-e-3"]],
  ["anthropic", "llm", "2025-10-28", anthropic, ["claude-3-5-sonnet-20241022"]],
  ["anthropic", "llm", "2026-06-15", anthropic, ["claude-sonnet-4-20250514", "claude-opus-4-20250514"]],
  ["openai", "llm", "2026-10-23", openai, [
    "gpt-4-turbo", "gpt-4-turbo-2024-04-09", "gpt-4.1-nano", "gpt-4.1-nano-2025-04-14",
    "o1", "o1-2024-12-17", "o1-pro", "o1-pro-2025-03-19", "o3-mini", "o3-mini-2025-01-31", "o4-mini", "o4-mini-2025-04-16",
    "gpt-4o-2024-05-13", "gpt-3.5-turbo-0125", "gpt-3.5-turbo", "gpt-4-0613", "gpt-4", "gpt-4-1106-preview",
    "gpt-3.5-turbo-completions", "gpt-4-0613-completions", "gpt-4-completions", "gpt-4-turbo-completions", "ft-o4-mini-2025-04-16",
  ]],
  ["openai", "image", "2026-10-23", openai, ["gpt-image-1"]],
  ["openai", "image", "2026-12-01", openai, ["gpt-image-1-mini", "gpt-image-1.5", "gpt-image-1.5-2025-12-16", "chatgpt-image-latest"]],
  ["openai", "llm", "2026-12-11", openai, [
    "gpt-5", "gpt-5-2025-08-07", "gpt-5-mini", "gpt-5-mini-2025-08-07", "gpt-5-nano", "gpt-5-nano-2025-08-07",
    "gpt-5-pro", "gpt-5-pro-2025-10-06", "o3", "o3-2025-04-16", "o3-pro", "o3-pro-2025-06-10",
  ]],
  ["openai", "tts", "2027-01-06", openai, ["tts-1", "tts-1-hd", "gpt-4o-mini-tts"]],
  ["openai", "llm", "2027-01-14", openai, ["gpt-4o", "gpt-4o-mini", "gpt-4.1", "gpt-4.1-mini"]],
  ["openai", "image", "2027-02-10", openai, ["gpt-image-2"]],
  ["openai", "stt", "2027-02-26", openai, ["whisper-1", "gpt-4o-transcribe", "gpt-4o-mini-transcribe"]],
  ["openai", "llm", "2027-04-01", openai, ["gpt-5.3-codex", "gpt-5.4-nano", "gpt-5.1"]],
  ["anthropic", "llm", "2027-01-22", anthropic, ["claude-opus-4-5", "claude-opus-4-5-20251101"]],
  ["anthropic", "llm", "2026-11-30", anthropic, ["claude-sonnet-4-5", "claude-sonnet-4-5-20250929"]],
  ["perplexity-agent", "llm", "2027-01-22", "https://docs.perplexity.ai/changelog.md", ["anthropic/claude-opus-4-5", "anthropic/claude-sonnet-4-5"]],
  ["mistral", "llm", "2026-12-31T12:00:00.000Z", mistral, ["codestral-2508"]],
  ["mistral", "llm", "2027-04-30T00:00:00.000Z", mistral, ["mistral-medium-3-5"]],
  ["together", "llm", "2026-10-22", together, ["meta-llama/Llama-3.3-70B-Instruct-Turbo", "deepseek-ai/DeepSeek-V4-Flash-0731"]],
  ["together", "llm", "2026-11-07", together, ["MiniMaxAI/MiniMax-M3"]],
  ["together", "llm", "2026-12-09", together, ["deepseek-ai/DeepSeek-V4-Pro-0813", "openai/gpt-oss-120b"]],
  ["nebius", "llm", "2026-12-21", "https://docs.tokenfactory.nebius.com/model-deprecations-december-2026.md", [
    "google/gemma-3-27b-it", "MiniMaxAI/MiniMax-M3", "NousResearch/Hermes-4-405B", "nvidia/nemotron-3-super-120b-a12b",
    "nvidia/Nemotron-3-Ultra-550b-a55b", "nvidia/NVIDIA-Nemotron-3-Nano-30B-A3B", "zai-org/GLM-5.2",
  ]],
  ["vertex", "llm", "2026-10-20", vertex, ["gemini-2.5-pro", "gemini-2.5-flash", "gemini-2.5-flash-lite"]],
  ["vertex", "llm", "2027-01-28", vertex, ["gemini-3.6-flash", "gemini-3.7-flash"]],
  ["gemini", "tts", "2026-12-18", "https://ai.google.dev/gemini-api/docs/deprecations.md", [
    "gemini-3.1-flash-tts-preview", "gemini-2.5-flash-preview-tts", "gemini-2.5-pro-preview-tts",
  ]],
  ["gemini", "video", "2026-10-22", "https://aistudio.google.com/docs/video", [
    "veo-3.1-generate-preview", "veo-3.1-fast-generate-preview", "veo-3.1-lite-generate-preview",
  ]],
  ["antigravity", "llm", "2026-10-20", "docs/audit/16-antigravity-upstream-2026-10.md", ANTIGRAVITY_RETIRED_FLASH_IDS],
  ["groq", "stt", "2025-08-23", "https://console.groq.com/docs/deprecations", ["distil-whisper-large-v3-en"]],
  ["venice", "llm", "2026-11-02", venice, ["hermes-3-llama-3.1-405b"]],
  ["venice", "llm", "2026-12-01", venice, ["zai-org-glm-5"]],
  ["venice", "llm", "2026-12-23T00:00:00.000Z", veniceCatalog, ["deepseek-v4-flash-0731", "deepseek-v4-1-flash", "nvidia-nemotron-3-ultra-550b-a55b"]],
  ["venice", "llm", "2027-01-14T00:00:00.000Z", veniceCatalog, ["openai-gpt-4o-2024-11-20", "openai-gpt-4o-mini-2024-07-18"]],
  ["venice", "llm", "2027-01-22T00:00:00.000Z", veniceCatalog, ["claude-opus-4-5"]],
  ["venice", "llm", "2027-04-01T00:00:00.000Z", veniceCatalog, ["openai-gpt-53-codex"]],
  ...hostedShutdowns.map(([date, models]) => ["openrouter", "llm", date, "https://openrouter.ai/api/v1/models", models]),
  ...hostedShutdowns.map(([date, models]) => ["kilo-gateway", "llm", date, "https://api.kilo.ai/api/gateway/models", models]),
  ["openrouter", "llm", "2026-12-31", "https://openrouter.ai/api/v1/models", ["mistralai/codestral-2508:batch"]],
  ["xiaomi-mimo", "llm", "2026-10-21T10:00:00+08:00", xiaomi, ["mimo-v2.5-pro", "mimo-v2.5"]],
  ["xiaomi-tokenplan", "llm", "2026-10-21T10:00:00+08:00", xiaomi, ["mimo-v2.5-pro", "mimo-v2.5"]],
  ["qoder", "llm", "2026-09-18T14:00:00+08:00", "https://docs.qoder.com/release-notes/lite-model-tier-retirement-notice.md", ["lite"]],
  ["qoder", "llm", "2026-12-11", qoder, ["performance"]],
  ["xai", "llm", "2026-11-19", "https://docs.grok.com/developers/release-notes.md", ["grok-build-0.1"]],
  ["kimchi", "llm", "2026-12-17", "https://docs.kimchi.dev/docs/model-apis-pricing.md", ["kimi-k3", "minimax-m3"]],
];

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const THINKING_SUFFIX = /\((?:none|off|auto|thinking|on|ultra|minimal|low|medium|high|xhigh|max|\d+)\)\s*$/i;
const LATEST_CIVIL_DATE_OFFSET_MS = 36 * 60 * 60 * 1000;
const byProvider = new Map();
const retiredServices = new Map();
const effectiveTimes = new Set();
for (const [provider, kind, shutdownDate, source, models, options] of shutdowns) {
  const dateOnly = DATE_ONLY.test(shutdownDate);
  // With no published time zone, allow the entire stated civil date to pass
  // everywhere. This is a conservative gateway cutoff, not a publisher time.
  const effectiveAtMs = Date.parse(shutdownDate) + (dateOnly ? LATEST_CIVIL_DATE_OFFSET_MS : 0);
  if (!byProvider.has(provider)) byProvider.set(provider, new Map());
  const entries = byProvider.get(provider);
  effectiveTimes.add(effectiveAtMs);
  if (options?.wholeService) {
    if (!retiredServices.has(provider)) retiredServices.set(provider, new Map());
    retiredServices.get(provider).set(kind, Object.freeze({ provider, kind, shutdownDate, effectiveAtMs, source }));
  }
  for (const model of models) {
    const records = entries.get(model) || [];
    records.push(Object.freeze({ provider, model, kind, shutdownDate, effectiveAtMs, source }));
    entries.set(model, records);
  }
}
const boundaries = [...effectiveTimes].sort((left, right) => left - right);
const registeredIds = new Map(REGISTRY.filter(provider => byProvider.has(provider.id))
  .map(provider => [provider.id, new Set((provider.models || []).map(row => typeof row === "string" ? row : row.id))]));

function findModelShutdown(provider, model, kind) {
  const canonical = canonicalizeProviderId(provider);
  const models = byProvider.get(canonical);
  if (!models || typeof model !== "string") return null;
  // Include operator-defined model IDs only when that exact service was
  // withdrawn. An alias on a different host keeps its own independent life.
  const service = kind && retiredServices.get(canonical)?.get(kind);
  if (service) return { ...service, model };
  const base = stripModelContextMarker(model).model.replace(THINKING_SUFFIX, "").trim();
  const registered = registeredIds.get(canonical);
  // Match the executor's dot/dash fallback only when the spelling resolves to
  // an exact registered ID. A different literal hosted ID remains independent.
  const declared = [base, normalizeModelId(base), base.replace(/(\d)\.(\d)/g, "$1-$2")]
    .find(id => registered?.has(id)) || base;
  const upstream = getDeclaredUpstreamModelId(canonical, declared).replace(/\([^()]+\)\s*$/, "");
  const lifecycleKind = kind === "imageToText" ? "llm" : kind;
  const matches = id => models.get(id)?.find(entry => !lifecycleKind || entry.kind === lifecycleKind);
  return matches(model) || matches(base) || matches(declared) || matches(upstream) || null;
}

export function getRetiredService(provider, kind, now = Date.now()) {
  const service = retiredServices.get(canonicalizeProviderId(provider))?.get(kind);
  return service && now >= service.effectiveAtMs ? service : null;
}

export function getModelLifecycle(provider, model, now = Date.now(), kind) {
  const shutdown = findModelShutdown(provider, model, kind);
  return shutdown ? { ...shutdown, status: now >= shutdown.effectiveAtMs ? "retired" : "scheduled" } : null;
}

export function isModelRetired(provider, model, now = Date.now(), kind) {
  // Xiaomi withdrew the entire free chat channel, including passthrough IDs.
  // No verified cutoff date is available for the dated inventory.
  if (isRetiredMiMoChannel(provider) && (!kind || kind === "llm" || kind === "imageToText")) return true;
  const shutdown = findModelShutdown(provider, model, kind);
  return !!shutdown && now >= shutdown.effectiveAtMs;
}

export function isModelDiscoverable(provider, row, now = Date.now(), kind = modelKind(row)) {
  return !!row && row.deprecated !== true && !isModelRetired(provider, row.id, now, kind);
}

// Changes once per scheduled cutoff and keeps a warm worker's catalog cache
// tied to the same model phases as a newly started worker.
export function getModelLifecycleRevision(now = Date.now()) {
  const upcoming = boundaries.findIndex(boundary => boundary > now);
  return upcoming === -1 ? boundaries.length : upcoming;
}

export function getNextModelRetirement(now = Date.now()) {
  return boundaries.find(boundary => boundary > now) ?? null;
}
