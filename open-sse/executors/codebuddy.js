import { DefaultExecutor } from "./default.js";
import { CODEBUDDY_DEFAULT_SYSTEM, CODEBUDDY_INTL, isCodeBuddyRateLimit } from "../config/codebuddy.js";
import { retryVetoResponses } from "../config/accountTransport.js";
import { ERROR_TYPES } from "../config/errorConfig.js";
import { OPENAI_BLOCK, ROLE } from "../translator/schema/index.js";
import { extractResetsAtMs, parseErrorJson, parseQuotaTimestamp } from "../utils/error.js";
import { forEachToolSubschema } from "../utils/toolSchemaTraversal.js";

// The local time in an unzoned denial cannot establish a reset instant.
// Prefer the HTTP deadline and never search echoed prompt text for a date.
function rateLimitDeadline(response, message) {
  const header = extractResetsAtMs(response, null);
  if (header) return header;
  if (typeof message !== "string") return null;
  const match = /^当前模型超出频率限制，请于\s*(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))\s*后重试[。.]?$/.exec(message);
  const reset = match && parseQuotaTimestamp(`${match[1]}T${match[2]}`);
  return reset > Date.now() ? reset : null;
}

// Some CodeBuddy models require array items to be an object schema. `true`
// accepts everything (not just objects); `false` accepts nothing. Visit schema
// positions only and copy just the changed branches of caller-owned tools.
function objectItemSchemas(schema) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return schema;
  const root = { node: schema };
  const stack = [root];
  while (stack.length) {
    const entry = stack.pop();
    const { node } = entry;
    if (typeof node.items === "boolean") {
      entry.copy = { ...node, items: node.items ? {} : { not: {} } };
      for (let child = entry; child.parent; child = child.parent) {
        const { parent, key, member } = child;
        const linked = !!parent.copy;
        parent.copy ??= { ...parent.node };
        if (member === undefined) parent.copy[key] = child.copy;
        else {
          const group = parent.node[key];
          if (parent.copy[key] === group) parent.copy[key] = Array.isArray(group) ? group.slice() : { ...group };
          parent.copy[key][member] = child.copy;
        }
        if (linked) break;
      }
    }
    forEachToolSubschema(node, (child, key, member) => stack.push({ node: child, parent: entry, key, member }));
  }
  return root.copy ?? schema;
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

    if (Array.isArray(result.tools)) {
      const tools = result.tools;
      for (let i = 0; i < tools.length; i++) {
        const tool = tools[i];
        if (tool?.type !== OPENAI_BLOCK.FUNCTION || !tool.function?.parameters) continue;
        const parameters = objectItemSchemas(tool.function.parameters);
        if (parameters === tool.function.parameters) continue;
        if (result.tools === tools) result.tools = tools.slice();
        result.tools[i] = { ...tool, function: { ...tool.function, parameters } };
      }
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
    const native = parseErrorJson(bodyText);
    const detail = native?.error ?? native;
    return { ...parsed, ...ERROR_TYPES[429], status: 429, message: "The upstream model rate limit was reached.",
      resetsAtMs: rateLimitDeadline(response, detail?.message ?? detail?.msg ?? parsed.message) };
  }

  async execute(options) {
    const result = await super.execute(options.stream ? options : { ...options, stream: true });
    // A stream-only upstream may already have generated output by the time a
    // buffered client discovers a corrupt or interrupted stream. Do not replay.
    if (result.response.ok && !options.clientWantsStream) retryVetoResponses.add(result.response);
    return result;
  }
}
