// Add gateway instructions only to the final provider's instruction channel.
import { FORMATS, isGoogleFormat } from "../translator/formats.js";
import { CLAUDE_SYSTEM_PROMPT } from "../config/appConstants.js";
import { OPENAI_BLOCK, CLAUDE_BLOCK, RESPONSES_ITEM, ROLE } from "../translator/schema/index.js";

const SEP = "\n\n";

// Prompts may themselves have paragraph breaks. Splitting on SEP would miss
// those prompts after the first append, especially when both savers are active.
function hasPrompt(text, prompt) {
  if (typeof text !== "string") return false;
  let from = 0;
  for (;;) {
    const start = text.indexOf(prompt, from);
    if (start < 0) return false;
    const end = start + prompt.length;
    if ((start === 0 || (start >= SEP.length && text.startsWith(SEP, start - SEP.length)))
      && (end === text.length || text.startsWith(SEP, end))) return true;
    from = start + 1;
  }
}

function appendText(target, key, prompt) {
  const current = target[key];
  if (current == null || current === "") target[key] = prompt;
  else if (typeof current === "string" && !hasPrompt(current, prompt)) target[key] = `${current}${SEP}${prompt}`;
}

function injectMessage(body, prompt, responses) {
  const key = responses ? "input" : "messages";
  const items = body[key];
  const type = responses ? RESPONSES_ITEM.INPUT_TEXT : OPENAI_BLOCK.TEXT;
  let target;
  for (const item of items) {
    if (!item || (item.role !== ROLE.SYSTEM && item.role !== ROLE.DEVELOPER)) continue;
    // Responses additional_tools and other continuity items can have a
    // developer role without being messages. They cannot carry content.
    if (responses && item.type !== undefined && item.type !== RESPONSES_ITEM.MESSAGE) continue;
    const content = item.content;
    if (Array.isArray(content)) {
      if (content.some(part => part?.type === type && hasPrompt(part.text, prompt))) return;
    } else if (hasPrompt(content, prompt)) return;
    target ??= item;
  }
  if (!target) {
    const message = responses
      ? { type: RESPONSES_ITEM.MESSAGE, role: ROLE.SYSTEM, content: [{ type, text: prompt }] }
      : { role: ROLE.SYSTEM, content: prompt };
    body[key] = [message, ...items];
  } else if (Array.isArray(target.content)) {
    target.content.push({ type, text: prompt });
  } else if (target.content == null && responses) {
    target.content = [{ type, text: prompt }];
  } else appendText(target, "content", prompt);
}

function injectClaude(body, prompt) {
  const system = body.system;
  if (!Array.isArray(system)) return appendText(body, "system", prompt);
  let lastCache = -1;
  let protectedEnd = -1;
  for (let i = 0; i < system.length; i++) {
    const block = system[i];
    if (block?.cache_control) lastCache = i;
    if (typeof block?.text !== "string") continue;
    if (hasPrompt(block.text, prompt)) return;
    if (block.text.startsWith(CLAUDE_SYSTEM_PROMPT) || /^x-anthropic-billing-header:/i.test(block.text)) protectedEnd = i;
  }
  // Prefer the final cache boundary, but never insert before the identity
  // prefix. Appending in that case also keeps Caveman before Ponytail.
  const block = { type: CLAUDE_BLOCK.TEXT, text: prompt };
  if (lastCache <= protectedEnd) system.push(block);
  else body.system = system.toSpliced(lastCache, 0, block);
}

function injectGemini(body, prompt) {
  const target = body.request ?? body;
  if (typeof target !== "object" || Array.isArray(target)) return;
  const key = Object.hasOwn(target, "system_instruction") ? "system_instruction" : "systemInstruction";
  const system = target[key];
  if (system == null) target[key] = { parts: [{ text: prompt }] };
  else if (typeof system === "string") appendText(target, key, prompt);
  else if (Array.isArray(system.parts) && !system.parts.some(part => hasPrompt(part?.text, prompt))) {
    system.parts.push({ text: prompt });
  }
}

function injectKiro(state, prompt) {
  // Kiro mirrors the system prefix into the first user turn. Its native API
  // rejects a top-level systemPrompt, including on retries.
  const entry = Array.isArray(state?.history) && state.history.find(turn => turn?.userInputMessage);
  const target = entry?.userInputMessage ?? state?.currentMessage?.userInputMessage;
  if (target) appendText(target, "content", prompt);
}

export function injectSystemPrompt(body, format, prompt) {
  if (!body || typeof body !== "object" || Array.isArray(body) || typeof prompt !== "string" || !prompt) return;
  try {
    if (format === FORMATS.CLAUDE) return injectClaude(body, prompt);
    if (format === FORMATS.COMMANDCODE && body.params) return appendText(body.params, "system", prompt);
    if (format === FORMATS.KIRO || body.conversationState) return injectKiro(body.conversationState, prompt);
    if (isGoogleFormat(format)) return injectGemini(body, prompt);
    if (typeof body.instructions === "string") return appendText(body, "instructions", prompt);
    if (Array.isArray(body.input) && (format === FORMATS.CODEX || format === FORMATS.OPENAI_RESPONSES
      || !Array.isArray(body.messages))) return injectMessage(body, prompt, true);
    if (Array.isArray(body.messages)) return injectMessage(body, prompt, false);
    if (typeof body.input === "string" && (format === FORMATS.OPENAI_RESPONSES || format === FORMATS.CODEX)) {
      appendText(body, "instructions", prompt);
    }
  } catch {
    // A malformed or read-only destination must not fail provider dispatch.
  }
}
