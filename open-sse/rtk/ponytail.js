// Ponytail injector: appends the "lazy senior dev" instruction into the system
// message of the final request body, just before dispatch to the provider executor.

import { visitRequestMedia } from "../translator/concerns/requestMedia.js";
import { isExplicitToolMediaPart } from "../translator/concerns/multimodal.js";
import { injectSystemPrompt } from "./systemInject.js";
import { PONYTAIL_PROMPTS } from "./ponytailPrompt.js";

function hasMedia(body) {
  const state = body?.conversationState;
  if (state) {
    const images = turn => turn?.userInputMessage?.images?.length;
    return images(state.currentMessage) || (Array.isArray(state.history) && state.history.some(images));
  }
  const source = body?.params?.messages ? body.params : body;
  if (Array.isArray(source?.messages) && source.messages.some(message => message?.images?.length)) return true;
  let media = false;
  visitRequestMedia(source, part => {
    if (part.inlineData || part.inline_data || part.fileData || part.file_data
      || (part.type && isExplicitToolMediaPart(part))) media = true;
  });
  return media;
}

export function injectPonytail(body, format, level) {
  const prompt = PONYTAIL_PROMPTS[level];
  if (typeof prompt !== "string") return;
  try {
    // A least-effort coding instruction can shortcut visual grounding. Inspect
    // only native media slots, never tool schemas, argument JSON or prose.
    if (!hasMedia(body)) injectSystemPrompt(body, format, prompt);
  } catch { /* Malformed optional context cannot break the request. */ }
}
