import { isAnthropicCompatibleProvider, isOpenAICompatibleProvider } from "../constants/providerNodeTypes.js";
import { compatibleModelApi, resolveOpenAICompatibleApiType } from "../../../open-sse/services/provider.js";
import { FORMATS } from "../../../open-sse/translator/formats.js";

// Only combine records after resolving their owner and exact native ID.
// A stable owner's explicit values (including false) win over legacy aliases;
// listing-only exclusion is a veto. A display prefix cannot select a dialect.
export function mergeDeclaration(previous, row, kind, providerId, apiType) {
  const stable = row.providerAlias === providerId;
  const caps = { ...row.caps };
  if (!stable || kind !== "llm" || !isOpenAICompatibleProvider(providerId)
    || !["chat", "responses", "match"].includes(caps.upstreamApi)) delete caps.upstreamApi;
  const preferPrevious = previous?.providerAlias === providerId && !stable;
  const merged = !previous ? caps : preferPrevious ? { ...caps, ...previous.caps } : { ...previous.caps, ...caps };
  if (previous?.caps.unlisted === true || previous?.unlisted === true || caps.unlisted === true || row.unlisted === true) merged.unlisted = true;
  return { ...(preferPrevious ? previous : row), kind, providerId, apiType, caps: merged };
}

export function chatDeclarationCaps(chat, vision) {
  const { providerId, apiType } = chat || vision;
  const caps = vision ? { vision: true, ...vision.caps, ...chat?.caps } : chat.caps;
  if (vision?.caps.unlisted) caps.unlisted = true;
  // A chat declaration may change the endpoint used by an image-input
  // sibling. Apply the wire constraint once, after merging both records.
  if (caps.audioInput && (isAnthropicCompatibleProvider(providerId) || (isOpenAICompatibleProvider(providerId)
    && (compatibleModelApi(caps.upstreamApi, FORMATS.OPENAI) || resolveOpenAICompatibleApiType(providerId, { providerSpecificData: { apiType } })) !== "chat"))) {
    return { ...caps, audioInput: false };
  }
  return caps;
}
