import { DefaultExecutor } from "./default.js";
import { CODEBUDDY_DEFAULT_SYSTEM, CODEBUDDY_INTL, isCodeBuddyRateLimit } from "../config/codebuddy.js";
import { retryVetoResponses } from "../config/accountTransport.js";
import { ERROR_TYPES } from "../config/errorConfig.js";
import { OPENAI_BLOCK, ROLE } from "../translator/schema/index.js";
import { extractResetsAtMs, parseQuotaTimestamp } from "../utils/error.js";

// The local time in an unzoned denial cannot establish a reset instant.
// Prefer the HTTP deadline and never search echoed prompt text for a date.
function rateLimitDeadline(response, message) {
  const header = extractResetsAtMs(response, null);
  if (header) return header;
  const match = /^当前模型超出频率限制，请于\s*(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))\s*后重试[。.]?$/.exec(message);
  const reset = match && parseQuotaTimestamp(`${match[1]}T${match[2]}`);
  return reset > Date.now() ? reset : null;
}

export class CodeBuddyChatExecutor extends DefaultExecutor {
  transformRequest(model, body, stream, credentials) {
    // Both regions require streaming (11101). Keep this attempt's settings off
    // the caller's envelope: another provider may receive it during fallback.
    const result = { ...super.transformRequest(model, body, stream, credentials), stream: true };
    const effort = result.reasoning_effort;
    if (effort === "none" || effort === "off") {
      delete result.reasoning_effort;
    } else if (effort && result.reasoning_summary === undefined) {
      result.reasoning_summary = "auto";
    }

    const messages = result.messages;
    if (!Array.isArray(messages)) return result;
    const intl = this.provider === CODEBUDDY_INTL;
    // Intl requires a leading system turn and typed user content. Never
    // rewrite identities, flatten blocks or promote later rules above history.
    const first = messages[0]?.role;
    let changed = intl && first !== ROLE.SYSTEM && first !== ROLE.DEVELOPER
      ? [{ role: ROLE.SYSTEM, content: CODEBUDDY_DEFAULT_SYSTEM }] : null;
    for (let i = 0; i < messages.length; i++) {
      let message = messages[i];
      if (message?.role === ROLE.DEVELOPER) {
        message = { ...message, role: ROLE.SYSTEM };
      } else if (intl && message?.role === ROLE.USER && typeof message.content === "string") {
        message = { ...message, content: [{ type: OPENAI_BLOCK.TEXT, text: message.content }] };
      }
      if (!changed && message !== messages[i]) changed = messages.slice(0, i);
      if (changed) changed.push(message);
    }
    if (changed) result.messages = changed;
    return result;
  }

  parseError(response, bodyText, generic) {
    const parsed = super.parseError(response, bodyText, generic);
    if ((response.status !== 400 && response.status !== 429) || !isCodeBuddyRateLimit(parsed.code)) return parsed;
    return { ...parsed, ...ERROR_TYPES[429], status: 429, message: "The upstream model rate limit was reached.",
      resetsAtMs: rateLimitDeadline(response, parsed.message) };
  }

  async execute(options) {
    const result = await super.execute(options.stream ? options : { ...options, stream: true });
    // A stream-only upstream may already have generated output by the time a
    // buffered client discovers a corrupt or interrupted stream. Do not replay.
    if (result.response.ok && !options.clientWantsStream) retryVetoResponses.add(result.response);
    return result;
  }
}
