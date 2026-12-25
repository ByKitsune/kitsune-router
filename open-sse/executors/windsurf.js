import { BaseExecutor } from "./base.js";
import { agentDocumentFailure, agentPolicy, agentUsage, checkAgentDispatch, fetchAgentRequest, readAgentDocument } from "./agentTransport.js";
import { envelopeErrorResponse, wrapChatEnvelopeStream } from "./chatEnvelopeStream.js";
import { checkAttemptWindow } from "../services/attemptBudget.js";
import { discardAccountResponse } from "../utils/accountTransport.js";
import { decodeMessage, cursorField, cursorString } from "../utils/cursorProtobuf.js";
import { GOOGLE_RPC_HTTP, GOOGLE_RPC_STATUSES, DEFAULT_ERROR_MESSAGES } from "../config/errorConfig.js";
import { HTTP_STATUS, UPSTREAM_JSON_MAX_BYTES } from "../config/runtimeConfig.js";
import { MAX_UPSTREAM_ACCOUNTING_BYTES } from "../utils/error.js";
import { OPENAI_FINISH, ROLE } from "../translator/schema/index.js";
import { SSE_LIMITS } from "../utils/sse.js";
import { PROVIDERS } from "../config/providers.js";
import { WINDSURF_IDE_VERSION, WINDSURF_EXTENSION_VERSION } from "../config/clientVersions.js";
import { randomUUID } from "node:crypto";

// WindsurfExecutor — Codeium gRPC-web chat.
//
// Wire protocol: gRPC-web over HTTPS (Content-Type: application/grpc-web+proto).
// Service:  exa.language_server_pb.LanguageServerService
// Method:   GetChatMessage (unary request → streamed CompletionChunk frames)
//
// Auth: credentials.accessToken = Codeium apiKey (sk-ws-... or Firebase-derived)
//       — placed in Metadata.api_key protobuf field of every request + Bearer header.

const WS_BASE_URL = "https://server.codeium.com";
const WS_SERVICE = "exa.language_server_pb.LanguageServerService";
const WS_METHOD_CHAT = "GetChatMessage";
const WS_CHAT_URL = `${WS_BASE_URL}/${WS_SERVICE}/${WS_METHOD_CHAT}`;

const WS_IDE_NAME = "windsurf";
const WS_IDE_VERSION = WINDSURF_IDE_VERSION;
const WS_EXT_VERSION = WINDSURF_EXTENSION_VERSION;
const WS_LOCALE = "en-US";

// ─── Model alias map (catalog name → Windsurf wire name) ─────────────────────
const MODEL_ALIAS_MAP = {
  // ── Cognition SWE ───────────────────────────────────────────────────────
  "swe-1.6-fast": "swe-1-6-fast",
  "swe-1.6": "swe-1-6",
  "swe-1.5-fast": "swe-1-5-fast",
  "swe-1.5": "swe-1-5",
  // ── Claude Opus 4.7 — effort-tiered ─────────────────────────────────────
  "claude-opus-4.7-max": "claude-opus-4-7-max",
  "claude-opus-4.7-xhigh": "claude-opus-4-7-xhigh",
  "claude-opus-4.7-high": "claude-opus-4-7-high",
  "claude-opus-4.7-medium": "claude-opus-4-7-medium",
  "claude-opus-4.7-low": "claude-opus-4-7-low",
  "claude-opus-4.7-review": "opus-4-7-review",
  // ── Claude Opus/Sonnet 4.6 ──────────────────────────────────────────────
  "claude-sonnet-4.6-thinking-1m": "claude-sonnet-4-6-thinking-1m",
  "claude-sonnet-4.6-1m": "claude-sonnet-4-6-1m",
  "claude-sonnet-4.6-thinking": "claude-sonnet-4-6-thinking",
  "claude-sonnet-4.6": "claude-sonnet-4-6",
  "claude-opus-4.6-thinking": "claude-opus-4-6-thinking",
  "claude-opus-4.6": "claude-opus-4-6",
  // ── Claude 4.5 ──────────────────────────────────────────────────────────
  "claude-opus-4.5-thinking": "MODEL_CLAUDE_4_5_OPUS_THINKING",
  "claude-opus-4.5": "MODEL_CLAUDE_4_5_OPUS",
  "claude-sonnet-4.5-thinking": "MODEL_PRIVATE_3",
  "claude-sonnet-4.5": "MODEL_PRIVATE_2",
  "claude-haiku-4.5": "MODEL_PRIVATE_11",
  // ── GPT-5.5 ─────────────────────────────────────────────────────────────
  "gpt-5.5-xhigh-fast": "gpt-5-5-xhigh-priority",
  "gpt-5.5-high-fast": "gpt-5-5-high-priority",
  "gpt-5.5-medium-fast": "gpt-5-5-medium-priority",
  "gpt-5.5-low-fast": "gpt-5-5-low-priority",
  "gpt-5.5-none-fast": "gpt-5-5-none-priority",
  "gpt-5.5-xhigh": "gpt-5-5-xhigh",
  "gpt-5.5-high": "gpt-5-5-high",
  "gpt-5.5-medium": "gpt-5-5-medium",
  "gpt-5.5-low": "gpt-5-5-low",
  "gpt-5.5-none": "gpt-5-5-none",
  "gpt-5.5-review": "gpt-5-5-review",
  "gpt-5.5": "gpt-5-5-medium",
  // ── GPT-5.4 ─────────────────────────────────────────────────────────────
  "gpt-5.4-xhigh-fast": "gpt-5-4-xhigh-priority",
  "gpt-5.4-high-fast": "gpt-5-4-high-priority",
  "gpt-5.4-medium-fast": "gpt-5-4-medium-priority",
  "gpt-5.4-low-fast": "gpt-5-4-low-priority",
  "gpt-5.4-none-fast": "gpt-5-4-none-priority",
  "gpt-5.4-xhigh": "gpt-5-4-xhigh",
  "gpt-5.4-high": "gpt-5-4-high",
  "gpt-5.4-medium": "gpt-5-4-medium",
  "gpt-5.4-low": "gpt-5-4-low",
  "gpt-5.4-none": "gpt-5-4-none",
  "gpt-5.4-mini-xhigh": "gpt-5-4-mini-xhigh",
  "gpt-5.4-mini-high": "gpt-5-4-mini-high",
  "gpt-5.4-mini-medium": "gpt-5-4-mini-medium",
  "gpt-5.4-mini-low": "gpt-5-4-mini-low",
  "gpt-5.4": "gpt-5-4-medium",
  // ── GPT-5.3-Codex ───────────────────────────────────────────────────────
  "gpt-5.3-codex-xhigh-fast": "gpt-5-3-codex-xhigh-priority",
  "gpt-5.3-codex-high-fast": "gpt-5-3-codex-high-priority",
  "gpt-5.3-codex-medium-fast": "gpt-5-3-codex-medium-priority",
  "gpt-5.3-codex-low-fast": "gpt-5-3-codex-low-priority",
  "gpt-5.3-codex-xhigh": "gpt-5-3-codex-xhigh",
  "gpt-5.3-codex-high": "gpt-5-3-codex-high",
  "gpt-5.3-codex-medium": "gpt-5-3-codex-medium",
  "gpt-5.3-codex-low": "gpt-5-3-codex-low",
  "gpt-5.3-codex": "gpt-5-3-codex-medium",
  // ── GPT-5.2 ─────────────────────────────────────────────────────────────
  "gpt-5.2-xhigh": "MODEL_GPT_5_2_XHIGH",
  "gpt-5.2-high": "MODEL_GPT_5_2_HIGH",
  "gpt-5.2-medium": "MODEL_GPT_5_2_MEDIUM",
  "gpt-5.2-low": "MODEL_GPT_5_2_LOW",
  "gpt-5.2-none": "MODEL_GPT_5_2_NONE",
  "gpt-5.2": "MODEL_GPT_5_2_MEDIUM",
  // ── GPT-5 ───────────────────────────────────────────────────────────────
  "gpt-5": "gpt-5",
  // ── GPT-4.1 / 4o ────────────────────────────────────────────────────────
  "gpt-4.1": "MODEL_CHAT_GPT_4_1_2025_04_14",
  "gpt-4.1-mini": "gpt-4.1-mini",
  "gpt-4o": "MODEL_CHAT_GPT_4O_2024_08_06",
  // ── Gemini ──────────────────────────────────────────────────────────────
  "gemini-3.1-pro-high": "gemini-3-1-pro-high",
  "gemini-3.1-pro-low": "gemini-3-1-pro-low",
  "gemini-3.1-pro": "gemini-3-1-pro-high",
  "gemini-3.0-flash-high": "MODEL_GOOGLE_GEMINI_3_0_FLASH_HIGH",
  "gemini-3.0-flash-medium": "MODEL_GOOGLE_GEMINI_3_0_FLASH_MEDIUM",
  "gemini-3.0-flash-low": "MODEL_GOOGLE_GEMINI_3_0_FLASH_LOW",
  "gemini-3.0-flash-minimal": "MODEL_GOOGLE_GEMINI_3_0_FLASH_MINIMAL",
  "gemini-3.0-flash": "MODEL_GOOGLE_GEMINI_3_0_FLASH_HIGH",
  "gemini-2.5-pro": "MODEL_GOOGLE_GEMINI_2_5_PRO",
  // ── Others ──────────────────────────────────────────────────────────────
  "deepseek-v4": "deepseek-v4",
  "kimi-k2.6": "kimi-k2-6",
  "kimi-k2.5": "kimi-k2-5",
  "glm-5.1": "glm-5-1",
};

export function resolveWsModelId(model) {
  return MODEL_ALIAS_MAP[model] ?? model;
}

// ─── Minimal protobuf encoder ────────────────────────────────────────────────
// Wire types: 0 = varint, 2 = length-delimited.

function encodeVarint(value) {
  const bytes = [];
  let v = value >>> 0;
  while (v > 0x7f) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v & 0x7f);
  return new Uint8Array(bytes);
}

function concatBytes(arrays) {
  const total = arrays.reduce((n, a) => n + a.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrays) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}

const TEXT_ENC = new TextEncoder();
const TEXT_DEC = new TextDecoder("utf-8", { fatal: true });

function encodeField(fieldNum, payload) {
  const tag = encodeVarint((fieldNum << 3) | 2);
  const len = encodeVarint(payload.length);
  return concatBytes([tag, len, payload]);
}

function encodeString(fieldNum, value) {
  return encodeField(fieldNum, TEXT_ENC.encode(value));
}

function encodeMessage(fieldNum, msg) {
  return encodeField(fieldNum, msg);
}

// ─── Protobuf message builders ───────────────────────────────────────────────

function buildMetadata(apiKey, sessionId) {
  return concatBytes([
    encodeString(1, apiKey),
    encodeString(2, WS_IDE_NAME),
    encodeString(3, WS_IDE_VERSION),
    encodeString(4, WS_EXT_VERSION),
    encodeString(5, sessionId),
    encodeString(6, WS_LOCALE),
  ]);
}

function buildModelOrAlias(model) {
  return encodeString(1, model);
}

function buildChatMessage(msg) {
  const parts = [encodeString(1, msg.role), encodeString(2, msg.content)];
  if (msg.toolCallId) parts.push(encodeString(3, msg.toolCallId));
  return concatBytes(parts);
}

export function buildGetChatMessageRequest(apiKey, model, messages) {
  const sessionId = randomUUID();
  const cascadeId = randomUUID();

  const parts = [
    encodeMessage(1, buildMetadata(apiKey, sessionId)), // metadata
    encodeString(2, cascadeId), // cascade_id
    encodeMessage(3, buildModelOrAlias(model)), // model_or_alias
  ];

  for (const msg of messages) {
    parts.push(encodeMessage(4, buildChatMessage(msg))); // repeated messages
  }

  return concatBytes(parts);
}

// ─── gRPC-web framing ────────────────────────────────────────────────────────

export function grpcWebFrame(payload) {
  const frame = new Uint8Array(5 + payload.length);
  frame[0] = 0x00; // no compression
  const view = new DataView(frame.buffer);
  view.setUint32(1, payload.length, false); // big-endian length
  frame.set(payload, 5);
  return frame;
}

// ─── Protobuf response decoder ───────────────────────────────────────────────
// CompletionChunk (oneof):
//   field 1 → ContentChunk { field 1: string text }
//   field 2 → ToolCallChunk (unsupported; cannot report a successful text turn)
//   field 3 → DoneChunk    { field 1: UsageStats{ field1: prompt, field2: completion } }
//   field 4 → ErrorChunk   { field 1: string message }

export function decodeCompletionChunk(buf) {
  // These generic protobuf primitives check lengths, varints, singular fields
  // and UTF-8. No Cursor-specific message or frame layout is used here.
  const fields = decodeMessage(buf);
  const variants = [1, 2, 3, 4].filter(field => fields.has(field));
  if (variants.length !== 1) return { kind: "unknown" };
  const variant = variants[0];
  if (variant === 2) return { kind: "tool" };
  const nested = decodeMessage(cursorField(fields, variant));
  if (variant === 1) return { kind: "content", text: cursorString(nested, 1) };
  if (variant === 4) return { kind: "error", message: cursorString(nested, 1) };
  const usageBytes = cursorField(nested, 1);
  if (!usageBytes) return { kind: "done" };
  const stats = decodeMessage(usageBytes);
  return { kind: "done", promptTokens: cursorField(stats, 1, 0), completionTokens: cursorField(stats, 2, 0) };
}

// gRPC-web's uncompressed message/trailer flags differ from Connect's. Keep
// one split frame, never concatenate a growing prefix on every network read.
// https://github.com/grpc/grpc/blob/master/doc/PROTOCOL-WEB.md
function grpcWebParser() {
  const header = new Uint8Array(5);
  const view = new DataView(header.buffer);
  let filled = 0, received = 0, length = 0, frames = 0, bytes = 0;
  let pending;
  return {
    *feed(chunk) {
      let offset = 0;
      bytes += chunk.length;
      if (bytes > UPSTREAM_JSON_MAX_BYTES) { yield { error: "Upstream gRPC-web reply exceeds limit." }; return; }
      while (offset < chunk.length) {
        if (filled < header.length) {
          const size = Math.min(header.length - filled, chunk.length - offset);
          header.set(chunk.subarray(offset, offset + size), filled);
          offset += size;
          filled += size;
          if (filled < header.length) return;
          length = view.getUint32(1);
          if (header[0] !== 0 && header[0] !== 0x80) { yield { error: "Unsupported gRPC-web frame." }; return; }
          const limit = header[0] === 0x80 ? MAX_UPSTREAM_ACCOUNTING_BYTES : 4 * 1024 * 1024;
          if (length > limit) { yield { error: "Incomplete gRPC-web frame: declared length exceeds limit." }; return; }
        }
        const size = Math.min(length - received, chunk.length - offset);
        const part = chunk.subarray(offset, offset + size);
        offset += size;
        if (size !== length) {
          if (size === 0) return;
          (pending ??= new Uint8Array(length)).set(part, received);
          received += size;
          if (received < length) return;
        }
        const payload = pending ?? part;
        pending = undefined;
        received = filled = 0;
        if (++frames > SSE_LIMITS.outputItems) { yield { error: "Too many gRPC-web frames." }; return; }
        yield { payload, trailer: header[0] === 0x80, trailing: offset < chunk.length };
      }
    },
    *end() {
      yield { error: filled ? "Incomplete gRPC-web frame" : frames ? "Missing gRPC-web trailer" : "Upstream returned no gRPC-web frames" };
    },
    reset() { pending = undefined; },
  };
}

function rpcFailure(status, usage, message = DEFAULT_ERROR_MESSAGES[status]) {
  return { status, noRetry: true, payload: { error: { message, code: "upstream_error", status }, usage } };
}

function grpcStatus(value) {
  return typeof value === "string" && /^(?:[0-9]|1[0-6])$/.test(value) ? Number(value) : null;
}

function grpcStatusFailure(code, usage) {
  const status = GOOGLE_RPC_HTTP.get(GOOGLE_RPC_STATUSES[code]) ?? HTTP_STATUS.BAD_GATEWAY;
  return rpcFailure(status, usage, DEFAULT_ERROR_MESSAGES[status] ?? "Upstream RPC failed.");
}

// ─── OpenAI messages → Windsurf wire ─────────────────────────────────────────

function openAIMessagesToWs(messages) {
  const out = [];
  for (const m of messages) {
    const role = String(m.role || "user");
    let content = "";
    if (typeof m.content === "string") {
      content = m.content;
    } else if (Array.isArray(m.content)) {
      for (const part of m.content) {
        if (part && typeof part === "object" && part.type === "text") {
          content += String(part.text || "");
        }
      }
    }
    out.push({ role, content, toolCallId: m.tool_call_id });
  }
  return out;
}

// ─── WindsurfExecutor ────────────────────────────────────────────────────────

export class WindsurfExecutor extends BaseExecutor {
  constructor() {
    super("windsurf", PROVIDERS.windsurf || { id: "windsurf", baseUrl: WS_CHAT_URL });
  }

  buildUrl() {
    return WS_CHAT_URL;
  }

  buildHeaders(credentials, stream = true) {
    const token = credentials?.accessToken || credentials?.apiKey || "";
    return {
      "Content-Type": "application/grpc-web+proto",
      Accept: "application/grpc-web+proto",
      // Codeium apiKey also goes in Metadata.api_key (protobuf field) — see request body.
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      "User-Agent": `windsurf/${WS_IDE_VERSION}`,
      "X-Grpc-Web": "1",
    };
  }

  // Request body is built manually in execute() — requires model + messages.
  transformRequest() {
    return null;
  }

  async execute(options) {
    const { model, body, credentials, signal, log, upstreamExtraHeaders, attemptBudget } = options;
    checkAttemptWindow(attemptBudget, signal);
    const policy = agentPolicy(options);
    const apiKey = credentials?.accessToken || credentials?.apiKey || "";
    const wsModel = resolveWsModelId(model);

    const b = body ?? {};
    const rawMessages = Array.isArray(b.messages) ? b.messages : [];
    const wsMessages = openAIMessagesToWs(rawMessages);
    if (wsMessages.length === 0) {
      wsMessages.push({ role: "user", content: "" });
    }

    const protoPayload = buildGetChatMessageRequest(apiKey, wsModel, wsMessages);
    const framedPayload = grpcWebFrame(protoPayload);

    const url = this.buildUrl();
    const headers = this.buildHeaders(credentials);
    if (upstreamExtraHeaders) Object.assign(headers, upstreamExtraHeaders);

    log?.debug?.("WS", `Windsurf → ${wsModel} (${wsMessages.length} messages)`);

    await checkAgentDispatch(options);
    const upstream = await fetchAgentRequest(url, { method: "POST", headers, body: framedPayload }, policy, signal);
    const response = upstream.ok ? await this.transformToSSE(upstream, model, signal, options.onUsageObserved) : upstream;
    signal?.throwIfAborted();
    // Protobuf Metadata contains the verbatim credential. Never retain it as
    // transformedBody in request details, even on an unsuccessful attempt.
    return { response, url, headers, transformedBody: { model: wsModel, messageCount: wsMessages.length } };
  }

  async transformToSSE(upstream, model, signal, onUsageObserved) {
    signal?.throwIfAborted();
    const header = upstream.headers.get("grpc-status");
    if (header !== null) {
      // Trailers-only responses have no data frames. A successful status
      // without completion data must not fabricate an empty answer.
      discardAccountResponse(upstream);
      return envelopeErrorResponse(grpcStatusFailure(grpcStatus(header)), upstream);
    }
    if (/json/i.test(upstream.headers.get("content-type"))) {
      const document = await readAgentDocument(upstream, signal);
      return envelopeErrorResponse(agentDocumentFailure(this.provider, document, undefined, onUsageObserved), upstream);
    }
    const identity = { id: `chatcmpl-ws-${Date.now()}`, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model };
    let content = false;
    let completed = false;
    let rejected = false;
    let usage;
    const invalid = message => ({ failure: rpcFailure(HTTP_STATUS.BAD_GATEWAY, usage, message) });
    function decode(frame) {
      if (frame.error) return invalid(frame.error);
      try {
        if (frame.trailer) {
          const fields = TEXT_DEC.decode(frame.payload).split(/\r?\n/).filter(line => /^grpc-status:/i.test(line));
          const code = fields.length === 1 ? grpcStatus(fields[0].slice("grpc-status:".length).trim()) : null;
          if (code !== 0) return { failure: grpcStatusFailure(code, usage) };
          if (rejected) return invalid("Upstream RPC rejected the request.");
          if (frame.trailing || !content) return invalid("Invalid or empty gRPC-web completion.");
          return { done: true, body: { ...identity, choices: [{ index: 0, delta: {}, finish_reason: OPENAI_FINISH.STOP }] } };
        }
        const part = decodeCompletionChunk(frame.payload);
        // An ErrorChunk has no machine status. Retain the refusal, then
        // prefer the authoritative grpc-status in the terminal trailer.
        if (part.kind === "error") { rejected = true; return null; }
        if (rejected && part.kind !== "done") return invalid("Upstream RPC rejected the request.");
        if (completed || part.kind === "unknown" || part.kind === "tool") return invalid("Unsupported gRPC-web completion.");
        if (part.kind === "done") {
          completed = true;
          usage = agentUsage(usage, { prompt_tokens: part.promptTokens, completion_tokens: part.completionTokens }, onUsageObserved);
          return usage ? { metadata: true, body: { ...identity, choices: [], usage } } : null;
        }
        if (!part.text) return null;
        const delta = { ...(!content && { role: ROLE.ASSISTANT }), content: part.text };
        content = true;
        return { body: { ...identity, choices: [{ index: 0, delta, finish_reason: null }] } };
      } catch {
        return invalid("Invalid gRPC-web completion.");
      }
    }
    return wrapChatEnvelopeStream(upstream, signal, { parser: grpcWebParser(), decode, usage: () => usage, watchReads: true });
  }

  // apiKey is long-lived (Firebase-derived or Devin ide_token); refresh handled out-of-band.
  canRefreshCredentials() {
    return false;
  }

  async refreshCredentials() {
    return null;
  }
}

export default WindsurfExecutor;
