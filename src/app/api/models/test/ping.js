import { requiresOfficialAgent } from "open-sse/services/antigravityAccess.js";
import { getApiKeys, getProviderNodes } from "@/lib/localDb";
import { discardProbe, probeSignal, readProbeJson, timedOut, waitForProbe } from "@/lib/network/probeResponse.js";
import { isOpenAICompatibleProvider, isAnthropicCompatibleProvider, isCustomEmbeddingProvider } from "@/shared/constants/providerNodeTypes.js";
import { providerPrefixError } from "@/shared/utils/providerNodePrefix.js";
import {
  DEFAULT_ERROR_MESSAGES, GOOGLE_RPC_HTTP, OPENCODE_FREE_COOLDOWN_MESSAGE, OPENCODE_OVERLOAD_CODE,
  OPENCODE_QUOTA_CODES, OPENCODE_QUOTA_PROVIDERS, UPSTREAM_REQUEST_BLOCKED,
} from "open-sse/config/errorConfig.js";
import { KITSUNE_API_USER_AGENT } from "open-sse/config/clientVersions.js";
import { openCodeRetryAt } from "open-sse/utils/opencodeQuota.js";
import { UPDATER_CONFIG } from "@/shared/constants/config";
import { getConsistentMachineId } from "@/shared/utils/machineId";
import { parseModel } from "open-sse/services/model.js";
import { getCapabilitiesForModel } from "open-sse/providers/capabilities.js";
import { stripThinkingSuffix } from "open-sse/translator/concerns/thinkingUnified.js";
import { ANTIGRAVITY_MAX_OUTPUT_TOKENS } from "open-sse/config/antigravity.js";

const CLI_TOKEN_SALT = "zen-cli-auth";

function chatProbeOutputCap(model) {
  const parsed = parseModel(model);
  const nativeModel = stripThinkingSuffix(parsed.model);
  if (parsed.provider !== "antigravity" || !/(^|\/)claude[-.]/i.test(nativeModel || "")) return 1024;

  // Claude thinking shares the bridge's output allowance and alone needs at
  // least 1024 tokens. This internal probe must leave room for the selected
  // thinking preset, not force every model into an impossible 1024-token total.
  // Ordinary client requests still retain their explicit output-cap validation.
  const maxOutput = getCapabilitiesForModel(parsed.provider, nativeModel).maxOutput;
  return Math.min(maxOutput || ANTIGRAVITY_MAX_OUTPUT_TOKENS, ANTIGRAVITY_MAX_OUTPUT_TOKENS);
}

function createSilentWavFile() {
  const sampleRate = 16000;
  const channels = 1;
  const bitsPerSample = 16;
  const durationMs = 250;
  const sampleCount = Math.max(1, Math.floor((sampleRate * durationMs) / 1000));
  const dataSize = sampleCount * channels * (bitsPerSample / 8);
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeAscii = (offset, value) => {
    for (let i = 0; i < value.length; i += 1) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };

  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels * (bitsPerSample / 8), true);
  view.setUint16(32, channels * (bitsPerSample / 8), true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(36, "data");
  view.setUint32(40, dataSize, true);

  return new Blob([buffer], { type: "audio/wav" });
}

const MAX_MODEL_REPLY_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_REPLY_BYTES = 16 * 1024 * 1024;
// Allow the Free executor's bounded overload backoff (~20 s) to finish.
const FREE_PROBE_TIMEOUT_MS = 40_000;
const OPENCODE_PROBE_LIMITS = new Map([
  [OPENCODE_QUOTA_CODES.free, "OpenCode Free usage limit reached."],
  [OPENCODE_QUOTA_CODES.freeGoActive, "OpenCode Go is active. Select a model covered by the subscription."],
  [OPENCODE_QUOTA_CODES.go, "OpenCode Go plan usage limit reached. Check subscription usage."],
  [OPENCODE_QUOTA_CODES.modelBudget, "The workspace spend limit for this model was reached."],
  [OPENCODE_QUOTA_CODES.workspaceBudget, "The workspace spend limit was reached."],
  [OPENCODE_OVERLOAD_CODE, "The inference service is temporarily overloaded."],
]);

// The dashboard needs to distinguish a local cooldown from a new upstream
// rejection. Project known codes to fixed text; never echo a diagnostic body.
function openCodeProbeFailure(provider, status, body, response) {
  const error = body?.error;
  if (status === 403 && provider === "opencode" && error?.code === UPSTREAM_REQUEST_BLOCKED) {
    return { code: error.code, error: "HTTP 403: OpenCode Free declined this request. Test the model from an eligible OpenCode session." };
  }
  if (status === 400 && provider === "opencode-go" && error?.code === "missing_session_id") {
    return { code: error.code, error: "HTTP 400: OpenCode Go requires a conversation session ID." };
  }
  if (status !== 429) return null;
  const known = OPENCODE_PROBE_LIMITS.get(error?.code);
  const code = known ? error.code : "rate_limit_exceeded";
  const cached = code === OPENCODE_QUOTA_CODES.free && error.message === OPENCODE_FREE_COOLDOWN_MESSAGE;
  const reason = cached ? OPENCODE_FREE_COOLDOWN_MESSAGE : known ?? "This model test was rate limited.";
  const now = Date.now();
  const reset = openCodeRetryAt(response, now);
  const seconds = reset ? Math.ceil((reset - now) / 1000) : null;
  const timing = seconds ? ` Retry after ${seconds}s.` : code === OPENCODE_QUOTA_CODES.freeGoActive ? "" : " No reset time was provided.";
  return { code, error: `HTTP 429: ${reason}${timing}`, ...(seconds && { retryAfterSeconds: seconds }) };
}
const PROBE_PATHS = {
  llm: "/api/v1/chat/completions",
  image: "/api/v1/images/generations",
  embedding: "/api/v1/embeddings",
  stt: "/api/v1/audio/transcriptions",
};

// Compatible model buttons can supply the storage ID. Match discovery's public
// route only when that exact node owns the prefix. Never resolve a collision to
// a built-in or a sibling, and keep the entire native model namespace intact.
async function publicModelName(model) {
  const slash = model.indexOf("/");
  const id = model.slice(0, slash);
  if (slash < 1 || !(isOpenAICompatibleProvider(id) || isAnthropicCompatibleProvider(id) || isCustomEmbeddingProvider(id))) return model;
  const nodes = await getProviderNodes();
  const prefix = nodes.find(node => node.id === id)?.prefix;
  if (providerPrefixError(prefix) || prefix !== prefix.trim() ||
    nodes.some(node => node.id !== id && (node.id === prefix || node.prefix === prefix))) return model;
  return prefix + model.slice(slash);
}

async function scopedProbe(request, kind, requiredConnectionId) {
  const options = { requiredConnectionId };
  // Use the ordinary inference handlers, including authorization, admission,
  // quota, usage and accounting. The account pin is never an HTTP header.
  if (kind === "llm") {
    const { handleChat } = await import("@/sse/handlers/chat.js");
    return handleChat(request, null, undefined, options);
  }
  if (kind === "image") {
    const { handleImageGeneration } = await import("@/sse/handlers/imageGeneration.js");
    return handleImageGeneration(request, options);
  }
  if (kind === "embedding") {
    const { handleEmbeddings } = await import("@/sse/handlers/embeddings.js");
    return handleEmbeddings(request, options);
  }
  const { handleStt } = await import("@/sse/handlers/stt.js");
  return handleStt(request, options);
}

function payload(model, kind, controls) {
  if (kind === "stt") {
    const form = new FormData();
    form.append("file", createSilentWavFile(), "test.wav");
    form.append("model", model);
    return form;
  }
  if (kind === "embedding") return JSON.stringify({ model, input: "test" });
  if (kind === "image") return JSON.stringify({ model, prompt: "test" });
  return JSON.stringify({
    model,
    ...(Object.hasOwn(controls, "service_tier") ? { service_tier: controls.service_tier } : {}),
    max_tokens: chatProbeOutputCap(model),
    stream: false,
    messages: [{ role: "user", content: "hi" }],
  });
}

const text = value => typeof value === "string" && !!value.trim();

function checkReply(body, kind) {
  if (!body || body.error || body.success === false ||
    (body.status != null && ![0, "0", 200, "200", "completed"].includes(body.status))) {
    return { error: "Provider returned an error instead of model output." };
  }
  if (kind === "embedding") {
    const vector = body.data?.[0]?.embedding;
    return Array.isArray(body.data) && Array.isArray(vector) && vector.length && vector.every(Number.isFinite)
      ? {} : { error: "Provider returned no embedding data" };
  }
  if (kind === "image") {
    return Array.isArray(body.data) && body.data.some(item => text(item?.b64_json) || text(item?.url))
      ? {} : { error: "Provider returned no image data for this model" };
  }
  if (kind === "stt") return text(body.text) ? {} : { error: "Provider returned no transcription text for this model" };
  const choice = Array.isArray(body.choices) && body.choices[0];
  if (!choice) return { error: "Provider returned no completion choices for this model" };
  const message = choice.message;
  if (!choice.error && !message?.error && !message?.refusal && !["error", "content_filter"].includes(choice.finish_reason)) {
    if (text(message?.content) || (Array.isArray(message?.content) &&
      message.content.some(part => (part?.type === "text" || part?.type === "output_text") && text(part.text)))) return {};
    if (choice.finish_reason === "length" && [message?.reasoning, message?.reasoning_content,
      message?.thinking, message?.thinking_content].some(text)) return { note: "reasoning-only response (length-limited)" };
  }
  return { error: "Provider returned no completion text for this model" };
}

export async function pingModelByKind(model, kind, baseUrl = `http://127.0.0.1:${process.env.PORT || UPDATER_CONFIG.appPort}`, controls = {}) {
  const start = Date.now();
  const provider = typeof model === "string" ? parseModel(model).provider : null;
  const openCode = kind === "llm" && OPENCODE_QUOTA_PROVIDERS.has(provider);
  const signal = probeSignal(controls.signal, openCode && provider === "opencode" ? FREE_PROBE_TIMEOUT_MS : undefined);
  const failed = (status, error) => ({ ok: false, latencyMs: Date.now() - start, status, error });
  try {
    signal.throwIfAborted();
    if (requiresOfficialAgent(provider)) {
      return { ...failed(403, "Use the official agent."), code: "official_agent_required" };
    }
    if (typeof kind !== "string" || !Object.hasOwn(PROBE_PATHS, kind)) return failed(400, "Unsupported model probe type");
    if (!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(baseUrl)) return failed(400, "Invalid internal probe endpoint");
    const { requiredConnectionId } = controls;
    if (Object.hasOwn(controls, "requiredConnectionId") && !text(requiredConnectionId)) return failed(400, "Invalid probe connection");
    if (!requiredConnectionId) model = await publicModelName(model);
    const keys = await getApiKeys();
    const key = keys.find(row => row.isActive === true && text(row.key))?.key;
    if (keys.length && !key) return failed(401, "No active gateway API key for this test.");
    const headers = {};
    if (kind !== "stt") headers["Content-Type"] = "application/json";
    if (openCode && provider === "opencode-go") {
      // Each user-initiated dashboard test is one conversation, not an
      // existing CLI session. Its ID remains stable across transport retries.
      headers["User-Agent"] = KITSUNE_API_USER_AGENT;
      headers["x-session-id"] = crypto.randomUUID();
    }
    if (key) headers.Authorization = `Bearer ${key}`;
    if (!requiredConnectionId) {
      const cliToken = await getConsistentMachineId(CLI_TOKEN_SALT);
      if (!text(cliToken)) return failed(401, "Unable to authenticate the model probe.");
      headers["x-kitsune-router-cli-token"] = cliToken;
    }
    signal.throwIfAborted();
    const url = baseUrl + PROBE_PATHS[kind];
    const init = { method: "POST", headers, body: payload(model, kind, controls), signal, redirect: "error", cache: "no-store" };
    const response = await waitForProbe(() => requiredConnectionId
      ? scopedProbe(new Request(url, init), kind, requiredConnectionId)
      : fetch(url, init), signal);
    if (response.redirected || response.status !== 200) {
      const status = response.status >= 400 ? response.status : 502;
      if (openCode && !response.redirected && [400, 403, 429].includes(status)) {
        const readSignal = AbortSignal.any([signal, AbortSignal.timeout(1500)]);
        const body = await readProbeJson(response, readSignal, 16 * 1024).catch(() => null);
        signal.throwIfAborted();
        const failure = openCodeProbeFailure(provider, status, body, response);
        if (failure) return { ...failed(status, failure.error), ...failure };
      }
      discardProbe(response);
      return failed(status, `HTTP ${status}: ${DEFAULT_ERROR_MESSAGES[status] || "Model probe failed"}`);
    }
    const body = await readProbeJson(response, signal, kind === "image" ? MAX_IMAGE_REPLY_BYTES : MAX_MODEL_REPLY_BYTES);
    const { error, note } = checkReply(body, kind);
    if (error) {
      const status = GOOGLE_RPC_HTTP.get(body?.error?.status) ?? body?.error?.code ?? body?.status;
      if (openCode && OPENCODE_PROBE_LIMITS.has(body?.error?.code)) {
        const failure = openCodeProbeFailure(provider, 429, body, response);
        return { ...failed(429, failure.error), ...failure };
      }
      if (Number.isInteger(status) && status >= 400 && status <= 599) {
        return failed(status, `HTTP ${status}: ${DEFAULT_ERROR_MESSAGES[status] || "Model probe failed"}`);
      }
      return failed(502, error);
    }
    return { ok: true, latencyMs: Date.now() - start, error: null, status: 200, ...(note && { note }) };
  } catch (error) {
    if (controls.signal?.aborted) return failed(499, "Model probe cancelled");
    if (signal.aborted || timedOut(error)) return failed(504, "Model probe timed out");
    return failed(502, "Model probe failed");
  }
}
