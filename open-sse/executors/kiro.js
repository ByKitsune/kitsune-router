import { BaseExecutor } from "./base.js";
import { PROVIDERS } from "../config/providers.js";
import {
  KIRO_CODEWHISPERER_TARGET,
  KIRO_ENDPOINT_FALLBACK_STATUSES,
  KIRO_UNSUPPORTED_THINKING_FIELDS,
  resolveKiroModel,
} from "../config/kiroConstants.js";
import { v4 as uuidv4 } from "uuid";
import { ManagedRelayConfigurationError } from "../config/managedRelay.js";
import { retryVetoed } from "../config/accountTransport.js";
import { refreshKiroToken } from "../services/tokenRefresh.js";
import { SSE_DONE, SSE_HEADERS } from "../utils/sseConstants.js";
import { getCapabilitiesForModel } from "../providers/capabilities.js";
import { STREAM_FIRST_CHUNK_TIMEOUT_MS } from "../config/runtimeConfig.js";
import { assertValidAwsRegion } from "../config/awsRegions.js";
import { captureKiroUsage, createKiroTextFilter, finishKiroUsage } from "../translator/concerns/kiroEvents.js";
import { ROLE, OPENAI_BLOCK } from "../translator/schema/index.js";

const KIRO_REPAIR_BUFFER_MAX_BYTES = 8 * 1024 * 1024;
const KIRO_REPAIR_HEARTBEAT_MS = 10_000;
const KIRO_SHORT_FINAL_MAX_CHARS = 800;
const EVENTSTREAM_MAX_MESSAGE_BYTES = 24 * 1024 * 1024;
const EVENTSTREAM_MAX_HEADERS_BYTES = 128 * 1024;
const KIRO_EVENT_TYPES = new Set([
  "assistantResponseEvent",
  "reasoningContentEvent",
  "codeEvent",
  "toolUseEvent",
  "messageStopEvent",
  "metadataEvent",
  "MetadataEvent",
  "contextUsageEvent",
  "meteringEvent",
  "metricsEvent",
  "usageEvent"
]);
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const CRC32_TABLE = Uint32Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) {
    value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  }
  return value >>> 0;
});

const REPAIR_INSTRUCTIONS = Object.freeze({
  tool: "Retry the previous response because its Kiro tool_call wrapper was malformed. If you use the wrapper tool named tool_call, its input must contain a non-empty name and an arguments field.",
  ellipsis: "Retry the previous response because it ended with only an ellipsis. Return the complete final answer, not only ... or ….",
  short_final: "Retry the previous response because its final only announced a future action. Complete the check now and return the result or a concrete blocker."
});
const SHORT_FUTURE_ACTION = /^(?:(?:(?:現在|接著|接下來|下一步)[，,:：\s]*(?:我(?:只)?(?:會|要|將|再)?\s*)?|我只再)(?:補|查|確認|驗證|追(?:查|蹤)?|繼續|檢查|測試)|我(?:會|要|將)(?:再|重新)?(?:補(?:齊|查)?|抓取|查(?:詢)?|確認|驗證|追(?:查|蹤)?|繼續|檢查|測試)|(?:(?:next|now|then)\b[\s,:-]*)?(?:i(?:'ll| will| am going to| need to)|let me)\s+(?:verify|check|confirm|validate|investigate|trace|continue|follow up|test)\b)/iu;
// Keep this tied to the observed whole-response signature. Broader Chinese
// result/progress heuristics create false positives for completed findings.
const OBSERVED_TRAILING_FUTURE_ACTION = /^目前證據顯示[\s\S]{1,700}[。.!?；;]\s*最後補查\s+504\s+access\s+log[，,]\s*確認\s+host[／/]路徑與是否為集中流量[。.!]?$/iu;
const ENGLISH_FUTURE_ACTION = /^(?:(?:next|now|then)\b[\s,:-]*)?(?:i(?:'ll| will| am going to| need to)|let me)\s+(?:verify|check|confirm|validate|investigate|trace|continue|follow up|test)\b/iu;
const ENGLISH_RESULT_CLAUSE = /(?:[:;\n]|[.!?]\s+\S|\b(?:status|checksum|response|deployment)\s+(?:is|are|was|were|matches?|equals?|returned)\b)/iu;
const CHINESE_FUTURE_ACTION = /^(?:(?:現在|接著|接下來|下一步)[，,:：\s]*(?:我(?:只)?(?:會|要|將|再)?\s*)?|我只再|我(?:會|要|將)(?:再|重新)?)(?:補|抓取|查|確認|驗證|追|繼續|檢查|測試)/u;
const CHINESE_RESULT_CLAUSE = /(?:[。！？]\s*\S|(?:版本|狀態|回應|結果|部署|校驗碼)(?:是|為|等於|顯示))/u;
const USER_WAIT = /(?:請(?:你|先)|你(?:先|需要|可以|提供|確認|批准|允許)|等待(?:你|使用者)|等你|核准|同意|授權|\b(?:after|when|once)\s+you\b|\byour\s+(?:approval|confirmation|permission|input)\b|\bwait(?:ing)?\s+for\s+you\b|\bplease\s+(?:approve|confirm|provide|send)\b)/iu;
const COMPLETED_FINAL = /(?:已(?:經)?完成|完成(?:了|驗證|確認)|修復完成|確認無誤|驗證(?:完成|通過)|測試(?:均)?通過|結論|總結|\b(?:done|completed|fixed|verified|confirmed|passed|in conclusion|summary)\b|\b(?:is|are) complete\b)/iu;
const RESULT_EVIDENCE = /(?:顯示|發現|因此|成功|失敗|正常|無錯誤|沒有錯誤|\b(?:found|shows?|showed|because|therefore|succeeded|failed|healthy|green|no errors?)\b)/iu;

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC32_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function envPositiveInt(name, fallback) {
  const parsed = Number.parseInt(process.env?.[name] || "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function concatChunks(chunks, totalBytes) {
  const output = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

function makeAbortError(reason) {
  const error = new Error(reason?.message || reason || "Request aborted");
  error.name = "AbortError";
  return error;
}

async function readWithTimeout(reader, signal, timeoutMs, message) {
  if (signal?.aborted) throw makeAbortError(signal.reason);
  let timeout;
  let abortHandler;
  const timeoutPromise = new Promise((_, reject) => {
    timeout = setTimeout(() => reject(new Error(message)), timeoutMs);
  });
  const abortPromise = new Promise((_, reject) => {
    abortHandler = () => reject(makeAbortError(signal.reason));
    signal?.addEventListener("abort", abortHandler, { once: true });
  });
  try {
    return await Promise.race([reader.read(), timeoutPromise, abortPromise]);
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener?.("abort", abortHandler);
  }
}

async function readResponsePrefix(response, signal, maxBytes, timeoutMs) {
  const reader = response?.body?.getReader?.();
  if (!reader) return "";
  const chunks = [];
  let totalBytes = 0;
  try {
    while (totalBytes < maxBytes) {
      const { done, value } = await readWithTimeout(
        reader,
        signal,
        timeoutMs,
        "Kiro retry error body stalled"
      );
      if (done) break;
      const remaining = maxBytes - totalBytes;
      const chunk = value.byteLength > remaining ? value.slice(0, remaining) : value;
      chunks.push(chunk);
      totalBytes += chunk.byteLength;
      if (value.byteLength > remaining) break;
    }
  } finally {
    void reader.cancel("bounded Kiro retry error body").catch(() => {});
  }
  return decoder.decode(concatChunks(chunks, totalBytes));
}

// The instruction goes into the current user turn, never into a top-level
// `systemPrompt`: kiro.dev answers any body carrying that field with
// 400 REQUEST_BODY_INVALID, so writing it here turned every repair retry into
// a hard failure.
function appendRepairInstruction(body, kind) {
  const repaired = structuredClone(body || {});
  const instruction = REPAIR_INSTRUCTIONS[kind] || "Retry the previous incomplete Kiro response.";
  const msg = repaired?.conversationState?.currentMessage?.userInputMessage;
  if (msg) {
    const content = typeof msg.content === "string" ? msg.content : "";
    msg.content = content ? `${content}\n\n${instruction}` : instruction;
  }
  return repaired;
}

function normalizeStopReason(value) {
  const reason = String(value || "").trim().replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase().replace(/[\s-]+/g, "_");
  if (["endturn", "end_turn", "stop", "stop_sequence"].includes(reason)) return "end_turn";
  if (["tooluse", "tool_use", "tool_calls"].includes(reason)) return "tool_use";
  if (["maxtokens", "max_tokens", "max_output_tokens", "length"].includes(reason)) return "max_tokens";
  return reason || null;
}

// Of the reasons stopDisposition() folds into "terminal_incomplete", only these
// mean "usable as far as it got, then the budget ran out" -- the case
// finish_reason "length" exists for. cancelled / pause_turn are abandoned turns
// whose partial content must stay private, so they are deliberately absent.
const KIRO_TRUNCATION_STOP_REASONS = new Set(["model_context_window_exceeded", "max_tokens"]);

function stopDisposition(stopReason, hasToolCalls) {
  if (["malformed_model_output", "invalid_model_output"].includes(stopReason)) return "retryable_protocol_failure";
  if (["cancelled", "pause_turn", "model_context_window_exceeded"].includes(stopReason)) return "terminal_incomplete";
  if (stopReason === "refusal" || /(?:content.*filter|guardrail|safety|policy|blocked)/u.test(stopReason)) return "terminal_refusal";
  if (stopReason === "max_tokens") return hasToolCalls ? "terminal_incomplete" : "length";
  if (stopReason && !["end_turn", "tool_use"].includes(stopReason)) return "unknown_failure";
  if (hasToolCalls || stopReason === "tool_use") return "tool_use";
  if (!stopReason || stopReason === "end_turn") return "complete";
  return "unknown_failure";
}

function mergeStopReason(current, incoming) {
  if (!incoming) return current;
  if (!current) return incoming;
  const severity = (reason) => {
    // Context truncation can still release text. A later cancellation or
    // unknown failure must outrank it, regardless of terminal frame order.
    if (KIRO_TRUNCATION_STOP_REASONS.has(reason)) return 2;
    const disposition = stopDisposition(reason, false);
    if (disposition === "terminal_refusal") return 6;
    if (disposition === "terminal_incomplete") return 5;
    if (disposition === "unknown_failure") return 4;
    if (disposition === "retryable_protocol_failure") return 3;
    return 1;
  };
  return severity(incoming) > severity(current) ? incoming : current;
}

function isEllipsisOnly(value) {
  return ["...", "…"].includes(String(value || "").trim());
}

function isShortFutureAction(value) {
  const text = String(value || "").trim().replaceAll("’", "'");
  if (OBSERVED_TRAILING_FUTURE_ACTION.test(text)) return true;
  if (ENGLISH_FUTURE_ACTION.test(text) && ENGLISH_RESULT_CLAUSE.test(text)) return false;
  if (CHINESE_FUTURE_ACTION.test(text) && CHINESE_RESULT_CLAUSE.test(text)) return false;
  return text.length > 0 && text.length <= KIRO_SHORT_FINAL_MAX_CHARS &&
    SHORT_FUTURE_ACTION.test(text) && !USER_WAIT.test(text) &&
    !COMPLETED_FINAL.test(text) && !RESULT_EVIDENCE.test(text);
}

function encodeSSEError(code, message, details, usage) {
  return encoder.encode(`data: ${JSON.stringify({
    error: { message, type: "upstream_error", code, ...(details ? { details } : {}) },
    ...(usage ? { usage } : {}),
  })}\n\ndata: [DONE]\n\n`);
}

/**
 * KiroExecutor - Executor for Kiro AI (AWS CodeWhisperer)
 * Uses AWS CodeWhisperer streaming API with AWS EventStream binary format
 */
export class KiroExecutor extends BaseExecutor {
  constructor() {
    super("kiro", PROVIDERS.kiro);
  }

  buildHeaders(credentials, stream = true, url = "") {
    const headers = {
      ...this.config.headers,
      "Amz-Sdk-Request": "attempt=1; max=3",
      "Amz-Sdk-Invocation-Id": uuidv4()
    };
    if (url.includes("://codewhisperer.")) {
      headers["X-Amz-Target"] = KIRO_CODEWHISPERER_TARGET;
    } else {
      delete headers["X-Amz-Target"];
    }

    // API-key auth: the key is stored as accessToken and sent as a bearer token
    // exactly like an OAuth access token, but with an extra `tokentype: API_KEY`
    // header so CodeWhisperer treats it as a long-lived API key rather than an
    // OIDC/social access token. Mirrors the Kiro IDE headless-auth behavior.
    // Enterprise / Microsoft Entra (external_idp) tokens are OAuth access tokens,
    // but CodeWhisperer requires TokenType=EXTERNAL_IDP to bind them to profiles.
    const authMethod = credentials?.providerSpecificData?.authMethod;
    const isApiKey = authMethod === "api_key";
    const isExternalIdp = authMethod === "external_idp";

    const apiKey = credentials?.apiKey || (isApiKey ? credentials?.accessToken : null);
    if (isApiKey && apiKey) {
      headers["Authorization"] = `Bearer ${apiKey}`;
      headers["TokenType"] = "API_KEY";
    } else if (credentials?.accessToken) {
      headers["Authorization"] = `Bearer ${credentials.accessToken}`;
      if (isExternalIdp) {
        headers["TokenType"] = "EXTERNAL_IDP";
      }
    }

    return headers;
  }

  /**
   * Auth-aware endpoint ordering.
   *
   * API-key Kiro connections use the Amazon Q surface. The legacy
   * codewhisperer.* GenerateAssistantResponse endpoint can authenticate the key
   * but rejects the same valid payload with REQUEST_BODY_INVALID. Since a 400
   * is terminal in BaseExecutor, putting CodeWhisperer first prevents the working
   * q.* endpoint from ever being tried. Keep q.* first only for api_key accounts.
   *
   * The Kiro IDE gateway (runtime.*.kiro.dev) expects Kiro OIDC/social tokens
   * and rejects TokenType=API_KEY. External IdP enterprise tokens instead
   * use the CodeWhisperer surface, with the `TokenType: EXTERNAL_IDP` header.
   * Other OAuth methods keep the default order (kiro.dev first) since their
   * tokens are what that gateway accepts.
   */
  getOrderedBaseUrls(credentials) {
    const baseUrls = this.getBaseUrls();
    const authMethod = credentials?.providerSpecificData?.authMethod;
    // IAM Identity Center (idc) tokens are AWS SSO access tokens — the same
    // family as external_idp/api_key. The kiro.dev gateway rejects them with
    // 403 "bearer token invalid", so they must hit the CodeWhisperer
    // *.amazonaws.com surface, and in the region the token was minted in
    // (the baseUrls are hardcoded us-east-1).
    const isCodeWhispererSurface =
      authMethod === "api_key" || authMethod === "external_idp" || authMethod === "idc";
    if (!isCodeWhispererSurface) return baseUrls;

    const configuredRegion = credentials?.providerSpecificData?.region;
    const region = assertValidAwsRegion(typeof configuredRegion === "string"
      ? configuredRegion.trim() || "us-east-1" : configuredRegion ?? "us-east-1");
    const regionalize = (u) =>
      region && region !== "us-east-1" && u.includes("amazonaws.com")
        ? u.replace(/([a-z]+)\.[a-z0-9-]+\.amazonaws\.com/, `$1.${region}.amazonaws.com`)
        : u;

    const amazon = baseUrls.filter((u) => u.includes("amazonaws.com")).map(regionalize);
    const others = baseUrls.filter((u) => !u.includes("amazonaws.com"));
    if (authMethod === "api_key") {
      const q = amazon.filter((u) => u.includes("://q."));
      const remaining = amazon.filter((u) => !u.includes("://q."));
      return q.length > 0
        ? [...q, ...remaining, ...others]
        : [...amazon, ...others];
    }

    return amazon.length > 0 ? [...amazon, ...others] : baseUrls;
  }

  buildUrl(model, stream, urlIndex = 0, credentials = null) {
    const baseUrls = this.getOrderedBaseUrls(credentials);
    return baseUrls[urlIndex] || baseUrls[0] || this.config.baseUrl;
  }

  // Retry only endpoint/auth-surface failures. Payload-invalid HTTP 400 must be
  // terminal: sending the same malformed body to every surface cannot repair it.
  shouldRetry(status, urlIndex) {
    const hasFallback = urlIndex + 1 < this.getFallbackCount();
    return super.shouldRetry(status, urlIndex)
      || (hasFallback && KIRO_ENDPOINT_FALLBACK_STATUSES.has(status));
  }

  transformRequest(model, body, stream, credentials) {
    // Last gate before generateAssistantResponse. Drops stray generic thinking
    // members from Responses (Codex), Gemini or Ollama clients that cause Kiro to
    // return 400 {"reason":"REQUEST_BODY_INVALID"} (#3641, #2716, #3749).
    // Nested additionalModelRequestFields.output_config is preserved.
    if (!body || typeof body !== "object") return body;
    let wire = body;
    for (const field of KIRO_UNSUPPORTED_THINKING_FIELDS) {
      if (!Object.hasOwn(body, field)) continue;
      if (wire === body) wire = { ...body };
      delete wire[field];
    }
    return wire;
  }

  /**
   * Kiro execute — delegate to BaseExecutor for endpoint fallback + retry, then
   * transform the binary AWS EventStream into OpenAI-shaped SSE on success.
   *
   * BaseExecutor.execute() walks config.baseUrls (runtime.us-east-1.kiro.dev →
   * codewhisperer → q) advancing to the next host on 429 (shouldRetry) and on
   * network/5xx errors, while tryRetry handles in-place retries per `retry: {429: 2}`.
   * Note: api-key connections reorder these so the *.amazonaws.com hosts come
   * first — see getOrderedBaseUrls/buildUrl above.
   * Note: the baseUrls are alternate surfaces of one regional service, so rotation
   * is edge-level failover — it does not grant fresh 429 quota. Per-account 429
   * spreading is handled upstream by account rotation in sse/handlers/chat.js.
   *
   * Errors are returned untransformed so the upstream handler can read the body,
   * classify the status, and trigger account fallback/cooldown.
   */
  async execute(args) {
    const result = await super.execute(args);
    if (result?.response?.ok) this.attachIntegrityGate(result, args);
    return result;
  }

  attachIntegrityGate(result, args) {
    const abortController = new AbortController();
    const maxBytes = envPositiveInt("KIRO_TOOL_CALL_REPAIR_BUFFER_MAX_BYTES", KIRO_REPAIR_BUFFER_MAX_BYTES);
    const legacyTimeout = envPositiveInt("KIRO_TOOL_CALL_REPAIR_TIMEOUT_MS", STREAM_FIRST_CHUNK_TIMEOUT_MS);
    const ttftTimeoutMs = envPositiveInt("KIRO_TOOL_CALL_REPAIR_TTFT_TIMEOUT_MS", legacyTimeout);
    const stallTimeoutMs = envPositiveInt("KIRO_TOOL_CALL_REPAIR_STALL_TIMEOUT_MS", legacyTimeout);
    const vetoReplay = retryVetoed(result.response);
    const repairEnabled = !vetoReplay && args.credentials?.providerSpecificData?.kiroToolCallRepair !== false &&
      process.env.KIRO_TOOL_CALL_REPAIR !== "false";
    const forwardAbort = () => abortController.abort(args.signal?.reason);
    if (args.signal?.aborted) forwardAbort();
    else args.signal?.addEventListener("abort", forwardAbort, { once: true });
    let open = true;
    let heartbeatTimer;
    let validated;
    let next = 0;

    const stream = new ReadableStream({
      start: async (controller) => {
        const heartbeat = () => {
          if (!open || controller.desiredSize <= 0) return;
          try {
            controller.enqueue(encoder.encode(": kiro-validation\n\n"));
          } catch {
            open = false;
          }
        };
        heartbeat();
        heartbeatTimer = setInterval(heartbeat, KIRO_REPAIR_HEARTBEAT_MS);

        try {
          const resultBytes = await this.runIntegrityRecovery(result.response, args, {
            signal: abortController.signal,
            maxBytes,
            ttftTimeoutMs,
            stallTimeoutMs,
            repairEnabled
          });
          if (abortController.signal.aborted) throw makeAbortError(abortController.signal.reason);
          // A late refusal, corrupt frame or repair must stay private. After
          // validation, release the original deltas with consumer backpressure
          // rather than allocating a second full-response byte buffer.
          validated = Array.isArray(resultBytes) ? resultBytes : [resultBytes];
        } catch (error) {
          if (open && error.name === "AbortError") {
            controller.error(error);
          } else if (open && error.name !== "AbortError") {
            controller.enqueue(encodeSSEError(
              "kiro_integrity_gate_failed",
              error.message || "Kiro integrity validation failed"
            ));
            controller.close();
          }
        } finally {
          open = false;
          clearInterval(heartbeatTimer);
          args.signal?.removeEventListener?.("abort", forwardAbort);
        }
      },
      pull(controller) {
        if (args.signal?.aborted) {
          validated = null;
          controller.error(makeAbortError(args.signal.reason));
          return;
        }
        controller.enqueue(validated[next]);
        validated[next++] = null;
        if (next === validated.length) controller.close();
      },
      cancel(reason) {
        open = false;
        validated = null;
        clearInterval(heartbeatTimer);
        abortController.abort(reason || "client cancelled");
      }
    });

    result.response = new Response(stream, {
      status: result.response.status,
      statusText: result.response.statusText,
      headers: { ...SSE_HEADERS, ...(vetoReplay ? { "x-should-retry": "false" } : {}) }
    });
  }

  async runIntegrityRecovery(rawResponse, args, options) {
    const first = await this.readRecoverableIntegrityAttempt(
      rawResponse,
      args.model,
      options,
      "initial"
    );
    if (first.kind === "complete") return first.chunks;
    if (first.kind === "terminal_stop" || first.kind === "upstream_error") {
      return this.integrityFailureSSE(first);
    }
    if (!options.repairEnabled) {
      const code = first.kind === "invalid_tool" ? "invalid_kiro_tool_call" : "kiro_missing_terminal";
      return encodeSSEError(code, first.message || "Kiro response was incomplete", first.diagnostics, first.usage);
    }
    if (options.signal.aborted) throw makeAbortError(options.signal.reason);

    const repairKind = ["ellipsis", "short_final", "invalid_tool"].includes(first.kind)
      ? first.kind
      : null;
    const repairBody = repairKind
      ? appendRepairInstruction(args.body, repairKind === "invalid_tool" ? "tool" : repairKind)
      : structuredClone(args.body || {});

    const retry = await BaseExecutor.prototype.execute.call(this, {
      ...args,
      body: repairBody,
      signal: options.signal
    });
    if (!retry?.response?.ok) {
      let body = "";
      try {
        body = await readResponsePrefix(
          retry?.response,
          options.signal,
          Math.min(options.maxBytes, 4096),
          options.stallTimeoutMs
        );
      } catch (error) {
        if (error.name === "AbortError") throw error;
      }
      return encodeSSEError(
        "kiro_integrity_retry_upstream_error",
        body || `Kiro integrity retry failed with HTTP ${retry?.response?.status || 502}`,
        { status: retry?.response?.status || 502 }
      );
    }

    const second = await this.readRecoverableIntegrityAttempt(
      retry.response,
      args.model,
      options,
      "retry"
    );
    if (second.kind === "complete") return second.chunks;
    if (second.kind === "terminal_stop" || second.kind === "upstream_error") {
      return this.integrityFailureSSE(second);
    }
    const code = second.kind === "ellipsis"
      ? "kiro_ellipsis_retry_failed"
      : second.kind === "short_final"
        ? "kiro_short_final_retry_failed"
        : second.kind === "invalid_tool"
          ? "kiro_tool_call_repair_retry_failed"
          : "kiro_missing_terminal_retry_failed";
    return encodeSSEError(
      code,
      `Kiro integrity validation failed after one bounded retry: ${second.message || second.kind}`,
      { attempts: [first.diagnostics, second.diagnostics].filter(Boolean) },
      second.usage
    );
  }

  integrityFailureSSE(attempt) {
    const disposition = attempt.diagnostics?.stop_disposition;
    const code = attempt.diagnostics?.terminal_provenance === "integrity_buffer_exceeded"
      ? "kiro_integrity_buffer_exceeded"
      : attempt.kind === "upstream_error"
      ? "kiro_upstream_eventstream_error"
      : disposition === "terminal_refusal"
        ? "kiro_terminal_refusal"
        : disposition === "terminal_incomplete"
          ? "kiro_terminal_incomplete"
          : "kiro_unknown_stop_reason";
    return encodeSSEError(code, attempt.message || "Kiro stream ended with a terminal failure", attempt.diagnostics, attempt.usage);
  }

  async readRecoverableIntegrityAttempt(rawResponse, model, options, attempt) {
    try {
      return await this.readIntegrityAttempt(rawResponse, model, options, attempt);
    } catch (error) {
      if (options.signal.aborted) throw makeAbortError(options.signal.reason);
      if (error.name === "AbortError") throw error;
      return {
        kind: "missing_terminal",
        message: error.message || "Kiro transport read failed",
        diagnostics: {
          attempt,
          terminal_provenance: "transport_read_error",
          transport_state: "upstream_error",
          stop_reason: null,
          stop_disposition: "terminal_incomplete",
          response_state: "no_semantic_output",
          event_counts: {},
          incomplete_frame_bytes: 0
        }
      };
    }
  }

  async readIntegrityAttempt(rawResponse, model, options, attempt) {
    let diagnostics;
    let failure;
    const content = [];
    const reasoning = [];
    let contentLength = 0;
    let reasoningLength = 0;
    const transformed = this.transformEventStreamToSSE(rawResponse, model, {
      maxToolBytes: Math.max(1, Math.floor(options.maxBytes / 2)),
      onDelta(delta) {
        // Repair heuristics only inspect short answers and exact ellipses.
        // Do not keep a second copy of a long completion beside its SSE.
        if (delta.content && (contentLength += delta.content.length) <= KIRO_SHORT_FINAL_MAX_CHARS) content.push(delta.content);
        if (delta.reasoning_content && (reasoningLength += delta.reasoning_content.length) <= KIRO_SHORT_FINAL_MAX_CHARS) reasoning.push(delta.reasoning_content);
      },
      onTerminalState(value, error) {
        diagnostics = value;
        failure = error;
      }
    });
    const reader = transformed.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    let sawChunk = false;

    try {
      while (true) {
        const timeoutMs = sawChunk ? options.stallTimeoutMs : options.ttftTimeoutMs;
        const phase = sawChunk ? "stalled" : "timed out before first chunk";
        const { done, value } = await readWithTimeout(
          reader,
          options.signal,
          timeoutMs,
          `Kiro integrity validation ${phase}`
        );
        if (done) break;
        sawChunk = true;
        totalBytes += value.byteLength;
        if (totalBytes > options.maxBytes) {
          void reader.cancel("kiro_integrity_buffer_exceeded").catch(() => {});
          return {
            kind: "terminal_stop",
            message: `Kiro integrity buffer exceeded ${options.maxBytes} bytes`,
            diagnostics: { terminal_provenance: "integrity_buffer_exceeded" }
          };
        }
        // Internal activity comments feed the watchdog, not the output queue.
        if (value[0] !== 58) chunks.push(value);
      }
    } catch (error) {
      void reader.cancel(error.message).catch(() => {});
      throw error;
    }

    const safeDiagnostics = {
      attempt,
      terminal_provenance: diagnostics?.terminal_provenance || "missing_terminal_diagnostics",
      transport_state: diagnostics?.transport_state || "unknown",
      stop_reason: diagnostics?.stop_reason || null,
      stop_disposition: diagnostics?.stop_disposition || "terminal_incomplete",
      response_state: diagnostics?.response_state || "no_semantic_output",
      event_counts: diagnostics?.event_counts || {},
      incomplete_frame_bytes: diagnostics?.incomplete_frame_bytes || 0
    };
    if (safeDiagnostics.stop_disposition === "retryable_protocol_failure") {
      const kind = safeDiagnostics.terminal_provenance === "invalid_tool_call"
        ? "invalid_tool"
        : "retryable_stop";
      return { kind, message: failure?.message, usage: failure?.usage, diagnostics: safeDiagnostics };
    }
    if (safeDiagnostics.stop_disposition === "terminal_incomplete" ||
        safeDiagnostics.stop_disposition === "terminal_refusal" ||
        safeDiagnostics.stop_disposition === "unknown_failure") {
      const kind = safeDiagnostics.terminal_provenance === "upstream_eventstream_error"
        ? "upstream_error"
        : safeDiagnostics.terminal_provenance === "integrity_buffer_exceeded"
          ? "terminal_stop"
        : ["metadata_stop_reason", "message_stop_event", "private_reasoning_only"].includes(safeDiagnostics.terminal_provenance)
          ? "terminal_stop"
          : "missing_terminal";
      return { kind, message: failure?.message, usage: failure?.usage, diagnostics: safeDiagnostics };
    }
    if (contentLength <= KIRO_SHORT_FINAL_MAX_CHARS && safeDiagnostics.response_state !== "valid_tool" && safeDiagnostics.stop_disposition !== "length") {
      const text = content.join("");
      if (isEllipsisOnly(text) || (!text.trim() && reasoningLength <= KIRO_SHORT_FINAL_MAX_CHARS && isEllipsisOnly(reasoning.join("")))) {
        return { kind: "ellipsis", diagnostics: safeDiagnostics };
      }
      if (isShortFutureAction(text)) {
        return { kind: "short_final", diagnostics: safeDiagnostics };
      }
    }
    return { kind: "complete", chunks, diagnostics: safeDiagnostics };
  }

  transformEventStreamToSSE(response, model, options = {}) {
    const responseId = `chatcmpl-${uuidv4()}`;
    const created = Math.floor(Date.now() / 1000);
    const capabilityModel = resolveKiroModel(model).upstream;
    const contextWindow = getCapabilitiesForModel("kiro", capabilityModel).contextWindow;
    const filterText = createKiroTextFilter();
    const eventCounts = {};
    const state = {
      buffer: new Uint8Array(0),
      chunkIndex: 0,
      toolCounter: 0,
      tools: new Map(),
      deferred: [],
      bufferedToolBytes: 0,
      hasText: false,
      hasReasoning: false,
      hasCode: false,
      hasToolCalls: false,
      sawToolUse: false,
      explicitStop: false,
      stopReason: null,
      terminalProvenance: null,
      transportState: "consuming_response",
      totalContentLength: 0,
      usage: null,
      sawAssistantContent: false,
      toolValidationError: null,
      validatedFrames: 0,
      finished: false
    };

    const diagnostics = (overrides = {}) => ({
      terminal_provenance: state.terminalProvenance || "clean_eventstream_eof",
      transport_state: state.transportState,
      stop_reason: state.stopReason,
      stop_disposition: stopDisposition(state.stopReason, state.hasToolCalls),
      response_state: state.hasToolCalls
        ? "valid_tool"
        : state.hasText || state.hasReasoning || state.hasCode
          ? "text_reasoning"
          : state.explicitStop
            ? "explicit_stop"
            : "no_semantic_output",
      event_counts: { ...eventCounts },
      incomplete_frame_bytes: state.buffer.byteLength,
      ...overrides
    });
    const sseChunk = (delta, finishReason = null, usage) => encoder.encode(`data: ${JSON.stringify({
      id: responseId,
      object: "chat.completion.chunk",
      created,
      model,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      ...(usage ? { usage } : {})
    })}\n\n`);
    const emitDelta = (controller, delta) => {
      if (state.chunkIndex === 0) delta = { role: ROLE.ASSISTANT, ...delta };
      state.chunkIndex++;
      options.onDelta?.(delta);
      controller.enqueue(sseChunk(delta));
    };
    const fail = (controller, provenance, code, message, extra = {}) => {
      state.finished = true;
      state.terminalProvenance = provenance;
      state.transportState = extra.transport_state || "corrupt_frame";
      const detail = diagnostics({
        stop_disposition: extra.stop_disposition || "terminal_incomplete",
        ...extra
      });
      const usage = finishKiroUsage(state, contextWindow);
      options.onTerminalState?.(detail, { message, usage });
      controller.enqueue(encodeSSEError(code, message, detail, usage));
    };
    const assertToolBufferBound = () => {
      if (state.bufferedToolBytes <= (options.maxToolBytes || KIRO_REPAIR_BUFFER_MAX_BYTES / 2)) return;
      const error = new Error("Kiro buffered tool input exceeded the integrity memory bound");
      error.code = "KIRO_BUFFER_EXCEEDED";
      throw error;
    };
    const emitText = (controller, content, reasoning = false) => {
      if (!content) return;
      const delta = reasoning ? { reasoning_content: content } : { content };
      if (reasoning) state.hasReasoning = true;
      else state.hasText = true;
      state.totalContentLength += content.length;
      if (!state.tools.size) return emitDelta(controller, delta);
      // Tools are validated only at EOF. Later text must not overtake a
      // tool opener, nor may it evade the bounded private buffer.
      state.bufferedToolBytes += Buffer.byteLength(content) + 32;
      assertToolBufferBound();
      state.deferred.push({ delta });
    };
    const appendToolInput = (tool, input) => {
      if (input === undefined) return;
      if (typeof input === "string") {
        if (tool.inputKind && tool.inputKind !== "string") throw new Error("Kiro tool input changed fragment type");
        tool.inputKind = "string";
        tool.inputChunks ||= [];
        if (input) tool.inputChunks.push(input);
        state.bufferedToolBytes += Buffer.byteLength(input);
      } else if (input && typeof input === "object" && !Array.isArray(input)) {
        if (tool.inputKind && tool.inputKind !== "object") throw new Error("Kiro tool input changed fragment type");
        tool.inputKind = "object";
        state.bufferedToolBytes -= tool.inputBytes || 0;
        tool.inputObject = input;
        tool.inputBytes = Buffer.byteLength(JSON.stringify(input));
        state.bufferedToolBytes += tool.inputBytes;
      } else {
        throw new Error("Kiro tool input must be a JSON object");
      }
      assertToolBufferBound();
    };
    const parsedToolInput = (tool) => {
      if (!tool.inputKind) throw new Error("Kiro tool call is missing input");
      if (tool.inputKind === "object") return tool.inputObject;
      try {
        const input = JSON.parse(tool.inputChunks.join(""));
        if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("not an object");
        return input;
      } catch (error) {
        throw new Error(`Kiro tool input must be valid object JSON (${error.message})`);
      }
    };
    const collectTool = value => {
      const id = value?.toolUseId ?? `call_${uuidv4()}`;
      if (typeof id !== "string" || !id.trim()) throw new Error("Kiro toolUseEvent has an invalid toolUseId");
      let tool = state.tools.get(id);
      const name = value?.name == null && tool ? tool.name
        : typeof value?.name === "string" ? value.name.trim() : "";
      if (!name) throw new Error("Kiro toolUseEvent is missing a tool name");
      if (!tool) {
        tool = { id, name };
        state.tools.set(id, tool);
        state.deferred.push({ tool });
        state.bufferedToolBytes += Buffer.byteLength(id) + Buffer.byteLength(name) + 32;
        assertToolBufferBound();
      } else if (tool.name !== name) {
        throw new Error("Kiro tool name changed between fragments");
      }
      if (!tool.invalid) appendToolInput(tool, value.input);
    };
    const emitDeferred = (controller) => {
      for (const { tool, delta } of state.deferred) {
        if (delta) {
          emitDelta(controller, delta);
          continue;
        }
        if (tool.invalid) continue;
        // Validate per tool, not per turn: one unusable fragment used to throw out
        // of validation and take every other complete tool call in the same turn
        // with it, which the client saw as a turn that answered nothing.
        let input;
        try {
          input = parsedToolInput(tool);
          if (tool.name === "tool_call") {
            if (typeof input.name !== "string" || !input.name.trim()) {
              throw new Error("Invalid Kiro tool_call payload: missing nested MCP tool name");
            }
            if (!Object.prototype.hasOwnProperty.call(input, "arguments")) {
              throw new Error("Invalid Kiro tool_call payload: missing nested MCP tool arguments");
            }
          }
        } catch (error) {
          state.droppedTools = (state.droppedTools || 0) + 1;
          state.toolValidationError ||= error.message;
          console.error(`[Kiro] dropping unusable tool call ${tool.id} (${tool.name}): ${error.message}`);
          continue;
        }
        const index = state.toolCounter++;
        emitDelta(controller, {
          tool_calls: [{
            index,
            id: tool.id,
            type: OPENAI_BLOCK.FUNCTION,
            function: { name: tool.name, arguments: "" }
          }]
        });
        const serializedInput = JSON.stringify(input);
        emitDelta(controller, {
          tool_calls: [{ index, function: { arguments: serializedInput } }]
        });
        // Tool arguments are billed output like any other completion bytes. They
        // were never added to totalContentLength, so the /4 estimator in finish()
        // reported OUT 0 -- or the Math.max floor of 1 -- for every turn whose
        // entire answer was a tool call.
        state.totalContentLength += tool.name.length + serializedInput.length;
        state.hasToolCalls = true;
      }
      state.tools.clear();
      state.deferred.length = 0;
      state.bufferedToolBytes = 0;
      // A declared tool turn that emitted no usable call is only fatal when the
      // turn produced nothing else. Throwing unconditionally here escaped
      // emitDeferred() with provenance "invalid_tool_call", which the integrity gate
      // re-derived into a repair retry -- discarding text the client had already
      // been promised.
      if (state.stopReason === "tool_use" && !state.hasToolCalls &&
          !state.hasText && !state.hasReasoning && !state.hasCode) {
        throw new Error("Kiro tool_use stop reason did not include a complete tool call");
      }
    };
    const processEvent = (event, controller) => {
      const messageType = event.headers[":message-type"];
      if (messageType === "error" || messageType === "exception") {
        fail(
          controller,
          "upstream_eventstream_error",
          "kiro_upstream_eventstream_error",
          event.payload?.message || `Kiro upstream sent an EventStream ${messageType}`,
          { transport_state: "upstream_error" }
        );
        return false;
      }

      const eventType = event.headers[":event-type"] || "";
      const eventCountKey = KIRO_EVENT_TYPES.has(eventType) ? eventType : "other";
      eventCounts[eventCountKey] = (eventCounts[eventCountKey] || 0) + 1;
      const payload = event.payload?.[eventType] ?? event.payload;
      if (eventType === "assistantResponseEvent" || eventType === "codeEvent") {
        if (typeof payload?.content === "string" && payload.content) {
          state.sawAssistantContent = true;
          const content = filterText(payload.content);
          if (eventType === "codeEvent" && content) state.hasCode = true;
          emitText(controller, content);
        }
      } else if (eventType === "reasoningContentEvent") {
        const content = typeof payload === "string" ? payload : payload?.text ?? payload?.content;
        if (typeof content === "string") emitText(controller, content, true);
      } else if (eventType === "toolUseEvent") {
        state.sawToolUse = true;
        const values = Array.isArray(payload) ? payload : [payload];
        if (!values.length) state.toolValidationError ||= "Kiro toolUseEvent is empty";
        for (const value of values) {
          try {
            collectTool(value);
          } catch (error) {
            if (error.code === "KIRO_BUFFER_EXCEEDED") throw error;
            // Reject just this identity, including fragments collected before
            // a conflicting name/type. Continue through siblings in the frame.
            const tool = state.tools.get(value?.toolUseId);
            if (tool) tool.invalid = true;
            state.toolValidationError ||= error.message;
            console.error(`[Kiro] tool fragment rejected, keeping ${state.tools.size} buffered tool(s): ${error.message}`);
          }
        }
      } else if (eventType === "messageStopEvent") {
        state.explicitStop = true;
        const reason = normalizeStopReason(
          payload?.stopReason ?? payload?.stop_reason
        ) || (state.sawToolUse ? "tool_use" : "end_turn");
        const merged = mergeStopReason(state.stopReason, reason);
        if (merged !== state.stopReason) state.terminalProvenance = "message_stop_event";
        state.stopReason = merged;
      } else if (eventType === "metadataEvent" || eventType === "MetadataEvent") {
        const metadata = payload?.metadataEvent || payload?.metadata || payload;
        if (metadata?.usage) captureKiroUsage(state, "usageEvent", metadata.usage);
        if (metadata?.metrics) captureKiroUsage(state, "metricsEvent", metadata.metrics);
        const reason = normalizeStopReason(metadata?.stopReason ?? metadata?.stop_reason);
        if (reason) {
          state.explicitStop = true;
          const merged = mergeStopReason(state.stopReason, reason);
          if (merged !== state.stopReason) state.terminalProvenance = "metadata_stop_reason";
          state.stopReason = merged;
        }
      } else if (eventType === "contextUsageEvent" || eventType === "meteringEvent" ||
          eventType === "usageEvent" || eventType === "metricsEvent") {
        captureKiroUsage(state, eventType, payload);
      }
      return true;
    };
    let ownedBuffer;
    const appendBytes = (chunk, controller) => {
      const combinedLength = state.buffer.byteLength + chunk.byteLength;
      if (combinedLength > (options.maxRawBytes || EVENTSTREAM_MAX_MESSAGE_BYTES)) {
        fail(
          controller,
          "corrupt_eventstream_frame",
          "kiro_missing_terminal",
          "Kiro EventStream buffered bytes exceed the protocol bound"
        );
        return false;
      }
      if (!state.buffer.byteLength) {
        state.buffer = chunk;
      } else {
        // Only split frames need copying. Grow geometrically rather than
        // reallocating the entire partial frame for every transport fragment.
        if (!ownedBuffer || ownedBuffer.byteLength < combinedLength) {
          const capacity = Math.min(options.maxRawBytes || EVENTSTREAM_MAX_MESSAGE_BYTES,
            Math.max(combinedLength, state.buffer.byteLength * 2));
          ownedBuffer = new Uint8Array(capacity);
        }
        if (state.buffer.buffer !== ownedBuffer.buffer || state.buffer.byteOffset) ownedBuffer.set(state.buffer);
        ownedBuffer.set(chunk, state.buffer.byteLength);
        state.buffer = ownedBuffer.subarray(0, combinedLength);
      }
      return true;
    };
    const processBytes = (controller) => {
      while (state.buffer.byteLength >= 12) {
        const view = new DataView(state.buffer.buffer, state.buffer.byteOffset);
        if (view.getUint32(8, false) !== crc32(state.buffer.subarray(0, 8))) {
          fail(controller, "corrupt_eventstream_frame", "kiro_missing_terminal", "Kiro EventStream prelude CRC mismatch");
          return false;
        }
        const totalLength = view.getUint32(0, false);
        const headersLength = view.getUint32(4, false);
        if (totalLength < 16 || totalLength > EVENTSTREAM_MAX_MESSAGE_BYTES ||
            headersLength > EVENTSTREAM_MAX_HEADERS_BYTES || headersLength > totalLength - 16) {
          fail(controller, "corrupt_eventstream_frame", "kiro_missing_terminal", "Kiro EventStream frame bounds are invalid");
          return false;
        }
        if (state.buffer.byteLength < totalLength) break;
        const frame = state.buffer.subarray(0, totalLength);
        state.buffer = state.buffer.subarray(totalLength);
        let event;
        try {
          event = parseEventFrame(frame);
        } catch (error) {
          fail(controller, "corrupt_eventstream_frame", "kiro_missing_terminal", error.message);
          return false;
        }
        state.transportState = "valid_complete_frame";
        state.validatedFrames++;
        try {
          if (!processEvent(event, controller)) return false;
        } catch (error) {
          if (error.code !== "KIRO_BUFFER_EXCEEDED") throw error;
          fail(
            controller,
            "integrity_buffer_exceeded",
            "kiro_integrity_buffer_exceeded",
            error.message,
            {
              transport_state: state.transportState,
              stop_disposition: "terminal_incomplete"
            }
          );
          return false;
        }
        if (controller.desiredSize <= 0) break;
      }
      return true;
    };
    const finish = (controller) => {
      if (state.finished) return;
      if (state.buffer.byteLength) {
        fail(
          controller,
          "incomplete_eventstream_frame",
          "kiro_missing_terminal",
          "Kiro EventStream ended with a truncated frame",
          { transport_state: "incomplete_frame" }
        );
        return;
      }
      state.transportState = "clean_eof";
      emitText(controller, filterText(null));
      const declaredDisposition = stopDisposition(state.stopReason, state.sawToolUse);
      // model_context_window_exceeded / max_tokens map to terminal_incomplete. When
      // they arrive after the model already streamed content, fail() threw away a
      // complete-enough answer; a truncated turn is what finish_reason "length" is
      // for. Text following a still-buffered tool has not been enqueued yet.
      const declaredTruncatedAfterOutput = declaredDisposition === "terminal_incomplete" &&
        KIRO_TRUNCATION_STOP_REASONS.has(state.stopReason) && (state.hasText || state.hasReasoning);
      if (declaredTruncatedAfterOutput) {
        console.error(`[Kiro] truncated after ${state.chunkIndex} chunk(s) (stop_reason=${state.stopReason}); keeping output`);
      }
      if (!declaredTruncatedAfterOutput && ["retryable_protocol_failure", "terminal_incomplete", "terminal_refusal", "unknown_failure"].includes(declaredDisposition)) {
        const code = declaredDisposition === "retryable_protocol_failure"
          ? "kiro_retryable_protocol_failure"
          : declaredDisposition === "terminal_refusal"
            ? "kiro_terminal_refusal"
            : declaredDisposition === "terminal_incomplete"
              ? "kiro_terminal_incomplete"
              : "kiro_unknown_stop_reason";
        fail(
          controller,
          state.terminalProvenance || "metadata_stop_reason",
          code,
          `Kiro ended with non-success stop reason: ${state.stopReason}`,
          { transport_state: state.transportState, stop_disposition: declaredDisposition }
        );
        return;
      }
      try {
        emitDeferred(controller);
      } catch (error) {
        fail(
          controller,
          "invalid_tool_call",
          "invalid_kiro_tool_call",
          error.message,
          { transport_state: state.transportState, stop_disposition: "retryable_protocol_failure" }
        );
        return;
      }
      // Fail only when the turn has nothing usable left. emitDeferred() validates
      // per tool and drops just the unusable ones, so this has to run AFTER it:
      // before, the rejected tool was still buffered and tools.size was never 0.
      // A turn that also produced text keeps that text -- the dropped call is
      // logged, not fatal.
      if (state.toolValidationError && !state.hasToolCalls &&
          !state.hasText && !state.hasReasoning && !state.hasCode) {
        fail(
          controller,
          "invalid_tool_call",
          "invalid_kiro_tool_call",
          state.toolValidationError,
          { transport_state: state.transportState, stop_disposition: "retryable_protocol_failure" }
        );
        return;
      }

      const hasOutput = state.hasText || state.hasReasoning || state.hasCode || state.hasToolCalls;
      if (!hasOutput && !state.explicitStop) {
        fail(
          controller,
          state.sawAssistantContent ? "private_reasoning_only" : "empty_response_eof",
          "kiro_missing_terminal",
          "Kiro EventStream ended without model output",
          { transport_state: state.transportState }
        );
        return;
      }

      const disposition = stopDisposition(state.stopReason, state.hasToolCalls);
      // Same reasoning as declaredTruncatedAfterOutput above.
      const truncatedAfterOutput = disposition === "terminal_incomplete" &&
        KIRO_TRUNCATION_STOP_REASONS.has(state.stopReason) && state.chunkIndex > 0;
      if (truncatedAfterOutput) {
        console.error(`[Kiro] truncated after ${state.chunkIndex} chunk(s) (stop_reason=${state.stopReason}); closing as length`);
      }
      if (!truncatedAfterOutput && ["retryable_protocol_failure", "terminal_incomplete", "terminal_refusal", "unknown_failure"].includes(disposition)) {
        const code = disposition === "retryable_protocol_failure"
          ? "kiro_retryable_protocol_failure"
          : disposition === "terminal_refusal"
            ? "kiro_terminal_refusal"
            : disposition === "terminal_incomplete"
              ? "kiro_terminal_incomplete"
              : "kiro_unknown_stop_reason";
        fail(
          controller,
          state.terminalProvenance || "metadata_stop_reason",
          code,
          `Kiro ended with non-success stop reason: ${state.stopReason}`,
          { transport_state: state.transportState, stop_disposition: disposition }
        );
        return;
      }

      const finishReason = truncatedAfterOutput
        ? "length"
        : state.hasToolCalls
          ? "tool_calls"
          : disposition === "length"
            ? "length"
            : "stop";
      controller.enqueue(sseChunk({}, finishReason, finishKiroUsage(state, contextWindow)));
      controller.enqueue(encoder.encode(SSE_DONE));
      state.finished = true;
      options.onTerminalState?.(diagnostics({
        terminal_provenance: state.terminalProvenance || "clean_eventstream_eof",
        transport_state: state.transportState,
        // Report what this exit actually did, not the raw disposition. The
        // integrity gate re-derives its verdict from stop_disposition, so
        // reporting "terminal_incomplete" for a turn we deliberately kept made
        // it discard the very bytes we just released to the client.
        stop_disposition: truncatedAfterOutput ? "length" : disposition
      }));
    };

    if (!response.body) {
      const detail = diagnostics({
        terminal_provenance: "missing_response_body",
        transport_state: "missing_body",
        stop_disposition: "terminal_incomplete"
      });
      options.onTerminalState?.(detail);
      return new Response(encodeSSEError(
        "kiro_missing_terminal",
        "Kiro response did not include an EventStream body",
        detail
      ), { status: response.status, headers: { ...SSE_HEADERS } });
    }

    const reader = response.body.getReader();
    const stream = new ReadableStream({
      async pull(controller) {
        try {
          while (!state.finished) {
            const chunksBefore = state.chunkIndex;
            const framesBefore = state.validatedFrames;
            if (!processBytes(controller)) break;
            if (state.chunkIndex !== chunksBefore) return;
            if (state.validatedFrames > framesBefore) {
              controller.enqueue(encoder.encode(": kiro-upstream\n\n"));
              return;
            }
            const { done, value } = await reader.read();
            if (state.finished) return; // Cancelled while awaiting the upstream read.
            if (done) {
              finish(controller);
              controller.close();
              return;
            }
            if (!appendBytes(value, controller)) break;
          }
        } catch (error) {
          if (state.finished) return;
          const exceeded = error.code === "KIRO_BUFFER_EXCEEDED";
          fail(
            controller,
            exceeded ? "integrity_buffer_exceeded" : "upstream_read_error",
            exceeded ? "kiro_integrity_buffer_exceeded" : "kiro_missing_terminal",
            error.message || "Kiro EventStream read failed",
            { transport_state: "upstream_error" }
          );
        }
        controller.close();
        await reader.cancel("invalid Kiro EventStream").catch(() => {});
      },
      cancel(reason) {
        state.finished = true;
        return reader.cancel(reason);
      }
    });
    return new Response(stream, {
      status: response.status,
      statusText: response.statusText,
      headers: { ...SSE_HEADERS }
    });
  }

  async refreshCredentials(credentials, log, proxyOptions = null, signal = null) {
    signal?.throwIfAborted();
    if (!credentials.refreshToken) return null;

    try {
      // Use centralized refreshKiroToken function (handles both AWS SSO OIDC and Social Auth)
      const result = await refreshKiroToken(
        credentials.refreshToken,
        credentials.providerSpecificData,
        log,
        proxyOptions,
        signal,
      );

      return result;
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof ManagedRelayConfigurationError) throw error;
      log?.error?.("TOKEN", `Kiro refresh error: ${error.message}`);
      return null;
    }
  }
}

/**
 * Parse AWS EventStream frame
 */

function parseEventFrame(data) {
  if (!(data instanceof Uint8Array) || data.byteLength < 16) {
    throw new Error("AWS EventStream frame is shorter than 16 bytes");
  }
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const totalLength = view.getUint32(0, false);
  const headersLength = view.getUint32(4, false);
  if (totalLength !== data.byteLength) {
    throw new Error("AWS EventStream frame length does not match its prelude");
  }
  if (totalLength > EVENTSTREAM_MAX_MESSAGE_BYTES ||
      headersLength > EVENTSTREAM_MAX_HEADERS_BYTES ||
      headersLength > totalLength - 16) {
    throw new Error("AWS EventStream frame bounds are invalid");
  }
  if (view.getUint32(8, false) !== crc32(data.subarray(0, 8))) {
    throw new Error("AWS EventStream prelude CRC mismatch");
  }
  if (view.getUint32(totalLength - 4, false) !== crc32(data.subarray(0, totalLength - 4))) {
    throw new Error("AWS EventStream message CRC mismatch");
  }

  const headers = Object.create(null);
  const names = new Set();
  let offset = 12;
  const headerEnd = offset + headersLength;
  const requireBytes = (count) => {
    if (offset + count > headerEnd) {
      throw new Error("AWS EventStream header exceeds its declared bounds");
    }
  };

  while (offset < headerEnd) {
    requireBytes(1);
    const nameLength = data[offset++];
    requireBytes(nameLength + 1);
    const name = decoder.decode(data.subarray(offset, offset + nameLength));
    offset += nameLength;
    if (names.has(name)) throw new Error(`AWS EventStream contains duplicate header: ${name}`);
    names.add(name);
    const type = data[offset++];

    if (type === 0 || type === 1) {
      headers[name] = type === 0;
    } else if (type === 2) {
      requireBytes(1);
      headers[name] = view.getInt8(offset);
      offset += 1;
    } else if (type === 3) {
      requireBytes(2);
      headers[name] = view.getInt16(offset, false);
      offset += 2;
    } else if (type === 4) {
      requireBytes(4);
      headers[name] = view.getInt32(offset, false);
      offset += 4;
    } else if (type === 5 || type === 8) {
      requireBytes(8);
      offset += 8;
    } else if (type === 6 || type === 7) {
      requireBytes(2);
      const valueLength = view.getUint16(offset, false);
      offset += 2;
      requireBytes(valueLength);
      const bytes = data.subarray(offset, offset + valueLength);
      headers[name] = type === 7 ? decoder.decode(bytes) : bytes;
      offset += valueLength;
    } else if (type === 9) {
      requireBytes(16);
      offset += 16;
    } else {
      throw new Error(`AWS EventStream header ${name} has unknown type ${type}`);
    }
  }

  const payloadBytes = data.subarray(headerEnd, totalLength - 4);
  if (payloadBytes.byteLength === 0) return { headers, payload: null };
  const payloadText = decoder.decode(payloadBytes);
  if (!payloadText.trim()) return { headers, payload: null };
  try {
    return { headers, payload: JSON.parse(payloadText) };
  } catch (error) {
    throw new Error(`AWS EventStream payload is not valid JSON (${error.message})`);
  }
}

export default KiroExecutor;
