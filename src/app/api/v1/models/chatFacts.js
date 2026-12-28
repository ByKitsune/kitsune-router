import { isAnthropicCompatibleProvider, isOpenAICompatibleProvider } from "@/shared/constants/providerNodeTypes.js";
import { DEFAULT_CAPABILITIES, getCapabilitiesForModel, MODEL_CAPABILITIES, PROVIDER_CAPABILITIES } from "open-sse/providers/capabilities.js";
import { getModelsDevCapabilityReference } from "open-sse/providers/metadata/modelsDevCapabilityResolution.js";
import { advertisedThinking } from "./providerScope.js";

// Do not turn a name match (or the permissive default for tools) into a
// specification for a private deployment or an unregistered reseller variant.
const unknown = {
  ...DEFAULT_CAPABILITIES,
  vision: null, audioInput: null, videoInput: null, pdf: null, imageOutput: null, audioOutput: null,
  reasoning: null, tools: null, search: null, thinkingCanDisable: null, thinkingEffortSupported: null,
};

export function chatReference(provider, id, registered) {
  if (registered || Object.hasOwn(PROVIDER_CAPABILITIES[provider] || {}, id)
    || (!isOpenAICompatibleProvider(provider) && !isAnthropicCompatibleProvider(provider) && Object.hasOwn(MODEL_CAPABILITIES, id))) {
    return getCapabilitiesForModel(provider, id);
  }
  const exact = getModelsDevCapabilityReference(provider, id, true)?.capabilities;
  // The installed reader can also supply exact, operator-scoped routes
  // without a bundled models.dev identity. Never copy its raw record.
  const source = globalThis.__kitsuneRouterCatalogSource;
  const limits = exact ?? source?.getLimits(provider, id);
  const flags = exact ?? source?.getModalities(provider, id);
  if (!limits && !flags) return unknown;
  const caps = { ...unknown };
  for (const field of ["contextWindow", "maxInput", "maxOutput"]) {
    if (Number.isSafeInteger(limits?.[field]) && limits[field] > 0) caps[field] = limits[field];
  }
  for (const field of ["vision", "pdf", "audioInput", "videoInput", "imageOutput", "audioOutput", "reasoning", "tools", "search", "structuredOutput", "temperature"]) {
    if (typeof flags?.[field] === "boolean") caps[field] = flags[field];
  }
  return caps;
}

// Publish each independent limit under the same names for direct, passive
// and combo discovery. An absent input maximum is not the context window.
export function projectChatFacts(row, caps) {
  if (Number.isSafeInteger(caps.contextWindow) && caps.contextWindow > 0) row.context_length = caps.contextWindow;
  if (Number.isSafeInteger(caps.maxInput) && caps.maxInput > 0) row.max_input_tokens = caps.maxInput;
  if (Number.isSafeInteger(caps.maxOutput) && caps.maxOutput > 0) row.max_completion_tokens = caps.maxOutput;
  const thinking = advertisedThinking(caps);
  if (thinking) {
    row.thinking = thinking;
    row.supported_reasoning_levels = thinking.levels;
  }
}
