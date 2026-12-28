// Shared admission, failure and accounting for non-Chat agent protocols.
// A successful submission starts work, even before a reply stream is opened.
import { UpstreamHeadersTimeout, unconfirmedDelivery } from "../config/accountTransport.js";
import { STREAM_HEADERS_TIMEOUT_MS } from "../config/runtimeConfig.js";
import { UPSTREAM_ERROR_BODY_TIMEOUT_MS } from "../config/errorConfig.js";
import { checkAttemptWindow } from "../services/attemptBudget.js";
import { ACCESS_DECISION } from "../services/providerAccess.js";
import { extractResponseError } from "../translator/concerns/responseError.js";
import { discardAccountResponse, fetchWithAccountPolicy, getAccountRoutingPolicy, isAccountRoutingFailure } from "../utils/accountTransport.js";
import { sanitizeClientError } from "../utils/clientErrors.js";
import { completeErrorFraming, MAX_UPSTREAM_ACCOUNTING_BYTES } from "../utils/error.js";
import { readMediaBody } from "../utils/mediaBody.js";
import { canonicalizeUsage, mergeUsageSnapshot } from "../utils/usageTracking.js";
import { hasIncurredUsage } from "../utils/incurredUsage.js";
import { mergeClaudeUsage, toOpenAIUsage } from "../translator/concerns/usage.js";
import { OPENAI_BLOCK, ROLE } from "../translator/schema/index.js";

export function agentPolicy({ credentials, proxyOptions }) {
  return proxyOptions && Object.isFrozen(proxyOptions) ? proxyOptions : getAccountRoutingPolicy(credentials, proxyOptions);
}

export async function checkAgentDispatch({ attemptBudget, signal, checkAdmission }) {
  checkAttemptWindow(attemptBudget, signal);
  if (!checkAdmission) return;
  const admitted = await checkAdmission();
  checkAttemptWindow(attemptBudget, signal);
  if (!admitted) throw Object.assign(new Error("The selected connection changed before dispatch"), { code: "STALE_CONNECTION_WRITE" });
}

// These text-only adapters have no client function declaration or execution
// channel. A forced call, tool history or media cannot silently become prose.
export function textAgentMessages(body, toolReplies = false) {
  function unsupported(param) {
    throw Object.assign(new Error(`This destination accepts text conversations only; it cannot represent ${param}.`),
      { code: "unsupported_parameter", param });
  }
  if (body?.tool_choice != null && !["none", "auto"].includes(body.tool_choice)) unsupported("tool_choice");
  if (body?.tool_choice !== "none" && body?.tools != null && (!Array.isArray(body.tools) || body.tools.length)) unsupported("tools");
  if (body?.functions?.length || body?.function_call != null) unsupported("functions");
  if (!Array.isArray(body?.messages) || !body.messages.length) unsupported("messages");
  return body.messages.map((message, index) => {
    const tool = toolReplies && message?.role === ROLE.TOOL;
    if (tool && (typeof message.tool_call_id !== "string" || !message.tool_call_id.trim())) unsupported(`messages.${index}.tool_call_id`);
    if (!tool && ![ROLE.SYSTEM, ROLE.DEVELOPER, ROLE.USER, ROLE.ASSISTANT].includes(message?.role) ||
        message.tool_calls?.length || message.function_call != null) unsupported(`messages.${index}`);
    const { content, role } = message;
    const result = tool ? { role, content, toolCallId: message.tool_call_id } : { role, content };
    if (typeof content === "string") return result;
    if (!Array.isArray(content)) unsupported(`messages.${index}.content`);
    const text = content.map((part, position) => {
      if (typeof part === "string") return part;
      if (part?.type === OPENAI_BLOCK.TEXT && typeof part.text === "string") return part.text;
      unsupported(`messages.${index}.content.${position}`);
    });
    result.content = text.join("");
    return result;
  });
}

export async function fetchAgentRequest(url, init, policy, signal, timeoutMs = STREAM_HEADERS_TIMEOUT_MS) {
  signal?.throwIfAborted();
  const deadline = new AbortController();
  const combined = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  const timer = setTimeout(() => deadline.abort(new UpstreamHeadersTimeout(timeoutMs)), timeoutMs);
  let abort;
  try {
    // fetchWithAccountPolicy also discards a late response when an adapter
    // ignores the signal. Do not make caller cancellation wait for headers.
    const cancelled = new Promise((_, reject) => {
      abort = () => reject(combined.reason);
      combined.addEventListener("abort", abort, { once: true });
    });
    const request = fetchWithAccountPolicy(url, { ...init, signal: combined, upstreamHeadersTimeoutMs: timeoutMs }, policy);
    const response = await Promise.race([request, cancelled]);
    if (combined.aborted || (response.ok && (response.status === 206 || response.headers.has("content-range")))) {
      discardAccountResponse(response);
      throw unconfirmedDelivery();
    }
    return response;
  } catch (error) {
    signal?.throwIfAborted();
    if (isAccountRoutingFailure(error)) throw error;
    // A dropped POST or a failed follow-up GET cannot authorize another turn.
    throw unconfirmedDelivery();
  } finally {
    clearTimeout(timer);
    combined.removeEventListener("abort", abort);
  }
}

// Only a complete, bounded document may supply a session ID or a policy code.
export async function readAgentDocument(response, signal) {
  try {
    const bytes = await readMediaBody(response, { signal, maxBytes: MAX_UPSTREAM_ACCOUNTING_BYTES, timeoutMs: UPSTREAM_ERROR_BODY_TIMEOUT_MS });
    signal?.throwIfAborted();
    if (!completeErrorFraming(response, bytes.byteLength)) return null;
    const value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return value && typeof value === "object" && !Array.isArray(value) ? value : null;
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

// Keep the exclusive counters off the Chat wire. Folding cache into an
// already normalized prompt again on the next sparse report would overbill.
const exclusiveSnapshots = new WeakMap();

export function agentUsage(previous, raw, onUsageObserved) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return previous;
  const prior = exclusiveSnapshots.get(previous);
  let usage;
  if (raw.prompt_tokens === undefined && (prior || raw.input_tokens !== undefined &&
      (raw.cache_read_input_tokens !== undefined || raw.cache_creation_input_tokens !== undefined || raw.cache_creation))) {
    const native = mergeClaudeUsage(prior, raw.completion_tokens !== undefined && raw.output_tokens === undefined
      ? { ...raw, output_tokens: raw.completion_tokens } : raw);
    usage = toOpenAIUsage(native, "claude");
    if (!usage) return previous;
    exclusiveSnapshots.set(usage, native);
  } else {
    // The shared normalizer selects numeric breakdowns (including cached
    // modalities and cache-write lifetimes) without copying private details.
    usage = mergeUsageSnapshot(previous, { usage: raw });
    if (!usage || usage === previous) return previous;
    if (usage.prompt_tokens != null && usage.completion_tokens != null && usage.total_tokens === undefined) {
      const total = usage.prompt_tokens + usage.completion_tokens;
      if (Number.isSafeInteger(total)) usage.total_tokens = total;
    }
  }
  // Core owns the one accounting event. This is only an observation for a
  // caller abort or exception before the response can transfer its snapshot.
  if (onUsageObserved && !usage.estimated && (hasIncurredUsage(usage) || usage.prompt_tokens === 0 ||
      usage.completion_tokens === 0 || usage.total_tokens === 0 || usage.cost === 0)) {
    onUsageObserved(canonicalizeUsage(usage));
  }
  return usage;
}

// A JSON response in place of the negotiated agent stream must contain an
// explicit error. A bare code on an unrelated object cannot authorize a hold.
export function agentDocumentFailure(provider, document, previousUsage, onUsageObserved) {
  if (document?.error || document?.response?.error || document?.type === "error") return agentFailure(provider, document, previousUsage, onUsageObserved);
  return agentFailure(provider, null, agentUsage(previousUsage, document?.usage, onUsageObserved));
}

// Call only for a native error envelope, never a tool, prompt or text delta.
// Retain a verified provider code (not a private decision object) across the
// internal JSON/SSE hop so Core can independently bind it to this attempt.
export function agentFailure(provider, body, previousUsage, onUsageObserved) {
  const native = body?.response?.error ?? (body?.error && typeof body.error === "object" ? body.error : body);
  const outerStatus = body?.status_code ?? body?.statusCode ?? body?.status;
  const detail = native && typeof native === "object" ? native : {};
  const failure = extractResponseError({ error: outerStatus != null && detail.status == null
    ? { ...detail, status: outerStatus } : detail }, provider);
  const { status } = failure;
  const decision = failure.error[ACCESS_DECISION] || failure.requestScoped;
  const code = native?.code ?? native?.error_code ?? (typeof native?.error === "string" ? native.error : native?.type);
  const error = sanitizeClientError({ code: decision ? code : failure.error.code,
    type: failure.error.type, message: decision ? failure.error.message : undefined }, { status });
  let usage = previousUsage;
  if (native !== body) usage = agentUsage(usage, native?.usage, onUsageObserved);
  usage = agentUsage(usage, body?.response?.usage, onUsageObserved);
  usage = agentUsage(usage, body?.usage, onUsageObserved);
  return { status, noRetry: true, payload: usage ? { error, usage } : { error } };
}
