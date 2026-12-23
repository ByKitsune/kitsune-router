import crypto from "crypto";
import { BaseExecutor, DEFER_RETRY_TO_ROUTER } from "./base.js";
import { PROVIDERS } from "../config/providers.js";
import {
  ANTIGRAVITY_HEADERS,
  ANTIGRAVITY_PROMPT_REWRITES,
  ANTIGRAVITY_TELEMETRY_KEYS,
} from "../config/appConstants.js";
import { CLAUDE_MIN_THINKING_BUDGET, FETCH_CONNECT_TIMEOUT_MS, HTTP_STATUS } from "../config/runtimeConfig.js";
import { ANTIGRAVITY_MAX_OUTPUT_TOKENS } from "../config/antigravity.js";
import { GOOGLE_QUOTA_RESET_HINTS } from "../config/errorConfig.js";
import { isGemini4Model } from "../config/models.js";
import { readOutputTokenCap } from "../translator/formats/maxTokens.js";
import { resolveSessionId } from "../utils/sessionManager.js";
import { refreshGoogleToken } from "../services/tokenRefresh/providers.js";
import { readCloudCodeProjectId, requireCloudCodeProjectId } from "../utils/cloudCodeProject.js";
import { cleanJSONSchemaForAntigravity, normalizeAntigravityToolAliases, normalizeGeminiContents } from "../translator/formats/gemini.js";
import { FORMATS } from "../translator/formats.js";
import { GEMINI_ROLE } from "../translator/schema/index.js";
import { applyThinking, captureThinking } from "../translator/concerns/thinkingUnified.js";
import { getThinkingContext, setThinkingContext, thinkingBudgetError } from "../translator/concerns/thinking.js";
import { validateSupportedParams } from "../translator/concerns/paramSupport.js";
import { sanitizeAntigravitySystemPrompt } from "../translator/request/openai-to-gemini.js";
import { normalizeThoughtSignaturePart, validateGoogleThoughtSignatures } from "../translator/concerns/thoughtSignature.js";
import { retryAfterDateMs } from "../services/accountFallback.js";
import { MAX_UPSTREAM_ERROR_BYTES, parseAntigravityIndividualQuotaDeadline, parseGoogleRetryDeadline } from "../utils/error.js";
import { readMediaBody } from "../utils/mediaBody.js";

// Sanitize function name: Gemini requires [a-zA-Z_][a-zA-Z0-9_.:\-]{0,63}
function sanitizeFunctionName(name) {
  let s = name.replace(/[^a-zA-Z0-9_.:\-]/g, "_");
  if (!/^[a-zA-Z_]/.test(s)) s = "_" + s;
  return s.substring(0, 64);
}

const MAX_RETRY_AFTER_MS = 10000;
const ANTIGRAVITY_TRANSIENT_RETRY_MAX_MS = 15000;
const ANTIGRAVITY_IDE_REQUEST_ID_RE = /^agent\/[^/]+\/\d+\/[^/]+\/\d+$/;

const ANTIGRAVITY_TRANSIENT_ERROR_PATTERNS = [
  /high\s+traffic/i,
  /agent\s+(execution\s+)?terminated\s+due\s+to\s+error/i,
  /capacity/i,
  /temporarily\s+unavailable/i,
  /timeout/i,
  /stream\s+(ended|closed|terminated|interrupted)/i,
  /empty\s+response/i,
];

const ANTIGRAVITY_TRANSIENT_STATUSES = new Set([
  HTTP_STATUS.SERVER_ERROR,
  HTTP_STATUS.BAD_GATEWAY,
  HTTP_STATUS.SERVICE_UNAVAILABLE,
  HTTP_STATUS.GATEWAY_TIMEOUT,
]);

// Fields Google generateContent rejects (Claude/OpenAI/Qwen thinking fields set at body root by thinkingUnified.js)
const ANTIGRAVITY_REQUEST_BLACKLIST = [
  "output_config",
  "thinking",
  "reasoning_effort",
  "reasoning",
  "enable_thinking",
  "thinking_budget",
  "thinkingConfig",
  "budget_tokens",
];

// Strip blacklisted fields from an object (used for both body.request and top-level body)
const stripBlacklisted = obj => {
  for (const key of ANTIGRAVITY_REQUEST_BLACKLIST) delete obj[key];
};

function stripHarnessTelemetry(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;

  let changed = false;
  const cleaned = { ...value };
  for (const key of ANTIGRAVITY_TELEMETRY_KEYS) {
    if (Object.prototype.hasOwnProperty.call(cleaned, key)) {
      delete cleaned[key];
      changed = true;
    }
  }

  const labels = cleaned.labels;
  if (labels && typeof labels === "object" && !Array.isArray(labels)) {
    let labelsChanged = false;
    const cleanedLabels = { ...labels };
    for (const key of ANTIGRAVITY_TELEMETRY_KEYS) {
      if (Object.prototype.hasOwnProperty.call(cleanedLabels, key)) {
        delete cleanedLabels[key];
        labelsChanged = true;
      }
    }
    if (labelsChanged) {
      cleaned.labels = cleanedLabels;
      changed = true;
    }
  }

  return changed ? cleaned : value;
}

function hasClaudeText(part) {
  return typeof part?.text === "string" && /\S/.test(part.text);
}

// Cloud Code can send a thought as several text fragments and a final signed
// fragment. Work on one original turn, after signature/tool alias validation
// but before empty parts disappear or adjacent same-role turns are combined.
function normalizeClaudeParts(parts) {
  const cleaned = [];
  let start = 0;
  // The end of the turn also flushes any unsigned fragments, without signing them.
  for (let i = 0; i <= parts.length; i++) {
    const part = parts[i];
    const payload = part?.functionCall || part?.functionResponse ||
      part?.inlineData || part?.inline_data || part?.fileData || part?.file_data ||
      part?.executableCode || part?.executable_code || part?.codeExecutionResult || part?.code_execution_result;
    const thought = !payload && part?.thought === true && (part.text == null || typeof part.text === "string");
    if (thought && !part.thoughtSignature) continue;

    if (thought && start < i) {
      const fragments = [];
      for (let j = start; j <= i; j++) fragments.push(parts[j].text);
      const text = fragments.join("");
      if (/\S/.test(text)) cleaned.push({ ...part, text });
    } else {
      for (let j = start; j < i; j++) {
        if (hasClaudeText(parts[j])) cleaned.push(parts[j]);
      }
      if (payload || hasClaudeText(part)) cleaned.push(part);
    }
    start = i + 1;
  }
  return cleaned;
}

// Image generation model name patterns
const IMAGE_MODEL_PATTERNS = [
  /image/i,
  /imagen/i,
  /image-generation/i,
];

// Exposed for callers preparing a pure request snapshot; dispatch below requires
// an account-provisioned value and never substitutes generated project data.
export const resolveAntigravityProjectId = readCloudCodeProjectId;

// Detect if a model is an image generation model
function isImageModel(model) {
  if (!model) return false;
  return IMAGE_MODEL_PATTERNS.some(p => p.test(model));
}

// Parse aspect ratio / resolution from model name suffixes
// e.g. "gemini-3.1-flash-image-16x9" -> { aspectRatio: "16:9" }
// e.g. "gemini-3.1-flash-image-1024x768" -> { aspectRatio: "4:3" }
function parseImageConfig(model) {
  const config = { aspectRatio: "1:1" };
  const resMatch = model.match(/(\d+)x(\d+)$/);
  if (resMatch) {
    const w = parseInt(resMatch[1]);
    const h = parseInt(resMatch[2]);
    if (w <= 16 && h <= 16) {
      config.aspectRatio = `${w}:${h}`;
    } else {
      // Resolution like 1024x768 — derive aspect ratio
      const gcd = (a, b) => b ? gcd(b, a % b) : a;
      const d = gcd(w, h);
      config.aspectRatio = `${w/d}:${h/d}`;
    }
  }
  return config;
}

function uuidFromSeed(seed) {
  const bytes = crypto.createHash("sha256").update(String(seed || "antigravity")).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function buildIdeRequestId({ body, request, credentials, model, requestType }) {
  if (ANTIGRAVITY_IDE_REQUEST_ID_RE.test(body?.requestId || "")) {
    return body.requestId;
  }

  const sessionId = request?.sessionId || body?.request?.sessionId || credentials?._clientSessionId || credentials?.connectionId || credentials?.email || "anonymous";
  const conversationId = uuidFromSeed(`antigravity:conversation:${sessionId}`);
  const trajectoryId = uuidFromSeed(`antigravity:trajectory:${sessionId}:${model}:${requestType}`);
  const contentCount = Array.isArray(request?.contents) ? request.contents.length : 1;
  const step = Math.max(1, contentCount * 2 - 1);
  return `agent/${conversationId}/${Date.now()}/${trajectoryId}/${step}`;
}

export class AntigravityExecutor extends BaseExecutor {
  constructor() {
    super("antigravity", PROVIDERS.antigravity);
  }

  buildUrl(model, stream, urlIndex = 0) {
    const baseUrls = this.getBaseUrls();
    const baseUrl = baseUrls[urlIndex] || baseUrls[0];
    // Image generation MUST use non-streaming generateContent
    const forceNonStream = isImageModel(model);
    const action = (stream && !forceNonStream) ? "streamGenerateContent?alt=sse" : "generateContent";
    return `${baseUrl}/v1internal:${action}`;
  }

  buildHeaders(credentials, stream = true) {
    const headers = {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${credentials.accessToken}`,
      "User-Agent": this.config.headers?.["User-Agent"] || ANTIGRAVITY_HEADERS["User-Agent"],
    };
    // NEVER send x-goog-user-project on chat requests. Google interprets its
    // presence as "bill/attribute to this project" and enforces
    // serviceusage.services.use on it — the shared free-tier project
    // (aicode-consumers) rejects third-party OAuth callers with 403
    // PERMISSION_DENIED. Without the header Google attributes the request to
    // the user's own onboarded binding and the call succeeds (verified live:
    // same envelope 403s with the header, 200s without). The project still
    // travels in the body envelope (`project` field). Mirrors
    // opencode-antigravity-auth, which strips this header for the same reason.
    return headers;
  }

  transformRequest(model, body, stream, credentials) {
    if (!Object.isExtensible(body)) {
      const context = getThinkingContext(body);
      body = { ...body };
      if (context) setThinkingContext(body, context);
    }
    // The final dispatch requires the provisioned account project; translation
    // itself never invents a binding when preparing a request without credentials.
    const projectId = resolveAntigravityProjectId(credentials);
    const cleanModel = String(model || "").replace(/-(\d+)x(\d+)$/, "");
    validateSupportedParams(this.provider, cleanModel, body, FORMATS.ANTIGRAVITY);

    // ─── Image generation: completely different request structure ───
    if (isImageModel(model)) {
      const imageConfig = parseImageConfig(model);

      // Build simplified contents — text + inline images (image models accept
      // inlineData for edit/img2img; dropping them silently degrades to text2img)
      const contents = [];
      const srcContents = body.request?.contents || body.contents || [];
      for (const c of srcContents) {
        const parts = (c.parts || [])
          .filter(p => p.text !== undefined || p.inlineData?.data || p.inline_data?.data || p.thoughtSignature !== undefined || p.thought_signature !== undefined)
          .map((p, index) => {
            const part = normalizeThoughtSignaturePart(p, `contents[${contents.length}].parts[${index}]`);
            const data = part.inlineData || part.inline_data;
            if (!data) return part;
            const normalized = { ...part, inlineData: { mimeType: data.mimeType || data.mime_type || "image/png", data: data.data } };
            delete normalized.inline_data;
            return normalized;
          });
        if (parts.length > 0) {
          contents.push({ role: c.role || "user", parts });
        }
      }

      validateGoogleThoughtSignatures(contents, cleanModel);
      const sessionId = resolveSessionId({
        headers: credentials?.rawHeaders,
        body,
        connectionId: credentials?.email || credentials?.connectionId,
        scope: "antigravity",
      });

      const request = {
        contents,
        generationConfig: {
          temperature: 1.0,
          topP: 0.95,
          topK: 40,
          maxOutputTokens: Math.min(readOutputTokenCap(body.request?.generationConfig || body.generationConfig, ["maxOutputTokens"]) ?? 8192, ANTIGRAVITY_MAX_OUTPUT_TOKENS),
          responseModalities: ["TEXT", "IMAGE"],
          imageConfig,
        },
        sessionId,
        // No tools, no systemInstruction, no safetySettings for image gen
      };

      return {
        project: projectId,
        model: cleanModel,
        userAgent: "antigravity",
        requestType: "image_gen",
        requestId: buildIdeRequestId({ body, request, credentials, model: cleanModel, requestType: "image_gen" }),
        request,
      };
    }

    // A native Google passthrough can be a bare GenerateContent request or
    // a Cloud Code envelope. Only the latter has fields outside `request`.
    const source = body.request || body;
    const rawContents = validateGoogleThoughtSignatures(source.contents || [], cleanModel);
    const isClaude = /(?:^|\/)claude(?:-|$)/i.test(body.model || model);
    const cleanedContents = [];

    // Google Antigravity wire protocol:
    //   - In Google Gemini API, tool results (functionResponse) are provided by the client/user.
    //   - functionResponse turns MUST use role: "user". Setting role: "model" collapses
    //     multi-turn tool histories and causes Google to reject with:
    //     "Requests ending with a model turn are not supported." (INVALID_ARGUMENT 400).
    for (const c of rawContents) {
      let role = c.role;
      if (c.parts?.some(p => p?.functionResponse)) {
        role = GEMINI_ROLE.USER;
      } else if (!role) {
        // Bare GenerateContent prompts may omit the role.
        role = c.parts?.some(p => p?.functionCall || p?.thought === true) ? GEMINI_ROLE.MODEL : GEMINI_ROLE.USER;
      }

      const validParts = isClaude
        ? normalizeClaudeParts(c.parts || [])
        : (c.parts || []).filter(part => part && !(part.text === "" && Object.keys(part).length === 1));

      if (validParts.length > 0) {
        cleanedContents.push({ role, parts: validParts });
      }
    }

    const mergedContents = normalizeGeminiContents(cleanedContents, cleanModel, { ensureUserTurns: false });
    if (mergedContents.length === 0) {
      mergedContents.push({ role: "user", parts: [{ text: "..." }] });
    }

    // Legacy routes keep their terminal-user compatibility guard. Gemini 4
    // retains the caller's pending tool handoff instead of inventing success.
    if (!isGemini4Model(cleanModel) && mergedContents.length > 0 && mergedContents.at(-1).role === "model") {
      const fnCalls = (mergedContents.at(-1).parts || []).filter(p => p && p.functionCall);
      if (fnCalls.length > 0) {
        const responses = fnCalls.map(p => {
          const call = p.functionCall || {};
          const fr = {
            name: call.name || "tool",
            response: { result: "Continue." }
          };
          if (call.id) fr.id = call.id;
          return { functionResponse: fr };
        });
        mergedContents.push({ role: "user", parts: responses });
      } else {
        mergedContents.push({ role: "user", parts: [{ text: "Continue." }] });
      }
    }

    const contents = mergedContents;

    // Keep one declaration per group for Antigravity's prefix cache.
    const groups = normalizeAntigravityToolAliases(source.tools);
    const tools = groups?.length ? [] : groups;
    if (groups?.length) {
      const seenToolNames = new Map();
      for (const group of groups) {
        for (const fn of group.functionDeclarations || []) {
          const name = sanitizeFunctionName(fn.name);
          const previous = seenToolNames.get(name);
          if (previous) {
            if (previous === fn || JSON.stringify(previous) === JSON.stringify(fn)) continue;
            throw Object.assign(new Error("Ambiguous Google function declarations"), { code: "unsupported_parameter", param: "tools" });
          }
          seenToolNames.set(name, fn);
          // As on the Google → Chat bridge, a JSON Schema supersedes a
          // shadowed legacy schema. Cloud Code only gets the projected field.
          const { parametersJsonSchema, parameters, ...declaration } = fn;
          const schema = parametersJsonSchema ?? parameters;
          declaration.name = name;
          declaration.parameters = schema == null
            ? { type: "object", properties: {} }
            : cleanJSONSchemaForAntigravity(structuredClone(schema));
          tools.push({ functionDeclarations: [declaration] });
        }
      }
    }

    // Strip tools/toolConfig (handled separately) and blacklisted fields that Google rejects
    const { tools: _originalTools, toolConfig: _originalToolConfig, ...requestWithoutTools } = source;
    const outboundBody = body.request ? { ...body } : {};
    if (!body.request) {
      for (const key of ["model", "project", "userAgent", "requestType", "requestId", "stream", "stream_options"]) {
        if (!Object.hasOwn(requestWithoutTools, key)) continue;
        outboundBody[key] = requestWithoutTools[key];
        delete requestWithoutTools[key];
      }
    }
    stripBlacklisted(requestWithoutTools);

    const systemParts = requestWithoutTools.systemInstruction?.parts;
    if (systemParts !== undefined && (!Array.isArray(systemParts) || systemParts.some(part =>
      !part || typeof part !== "object" || Array.isArray(part)))) {
      throw Object.assign(new Error("systemInstruction.parts must be an array of objects"), {
        code: "unsupported_parameter", param: "request.systemInstruction.parts",
      });
    }
    // Rewrite competing-client branding in system prompts (e.g. Zed's Claude prompt,
    // OpenCode naming) so Antigravity doesn't flag the request with a 429 Quota Exhausted.
    if (systemParts) {
      let rewritten = systemParts;
      for (let i = 0; i < systemParts.length; i++) {
        const part = systemParts[i];
        if (typeof part.text !== "string") continue;
        let text = part.text;
        for (const { from, to } of ANTIGRAVITY_PROMPT_REWRITES) text = text.replaceAll(from, to);
        text = sanitizeAntigravitySystemPrompt(text);
        if (text === part.text) continue;
        if (rewritten === systemParts) rewritten = systemParts.slice();
        rewritten[i] = { ...part, text };
      }
      if (rewritten !== systemParts) {
        requestWithoutTools.systemInstruction = { ...requestWithoutTools.systemInstruction, parts: rewritten };
      }
    }

    const generationConfig = { ...(requestWithoutTools.generationConfig || {}) };
    const outputCap = readOutputTokenCap(generationConfig, ["maxOutputTokens"]);
    if (outputCap !== undefined) {
      generationConfig.maxOutputTokens = Math.min(outputCap, ANTIGRAVITY_MAX_OUTPUT_TOKENS);
    }

    const nativeThinking = generationConfig.thinkingConfig;
    if (nativeThinking?.thinkingBudget === undefined && nativeThinking?.thinkingLevel === undefined) {
      const thinkingIntent = captureThinking(body) || captureThinking(body.request);
      if (thinkingIntent) {
        const thinkingBody = { generationConfig: { ...generationConfig } };
        const context = getThinkingContext(body);
        if (context) thinkingIntent.requestedModel = context.requestedModel;
        applyThinking(FORMATS.ANTIGRAVITY, cleanModel, thinkingBody, this.provider, thinkingIntent);
        const appliedContext = getThinkingContext(thinkingBody);
        if (appliedContext) setThinkingContext(body, appliedContext);
        // Keep this executor's output defaults and final budget/cap reconciliation.
        if (thinkingBody.generationConfig.thinkingConfig) {
          generationConfig.thinkingConfig = thinkingBody.generationConfig.thinkingConfig;
        }
      }
    }

    // A normalized native config wins over compatibility effort fields. Levels
    // are qualitative; dynamic (-1) and disabled (0) are not positive budgets.
    const thinkingConfig = generationConfig.thinkingConfig;
    let thinkingBudget = thinkingConfig?.thinkingBudget ?? body?.thinking?.budget_tokens ?? body?.thinking_budget;
    const thinkingContext = getThinkingContext(body);
    const explicitBudget = thinkingContext?.explicitBudget ?? (thinkingBudget !== undefined);
    const capParam = thinkingContext?.outputParam || "request.generationConfig.maxOutputTokens";

    if (thinkingConfig?.thinkingLevel === undefined && thinkingBudget !== undefined) {
      if (!Number.isSafeInteger(thinkingBudget) || thinkingBudget < -1) {
        const error = new Error("thinkingBudget must be an integer at least -1");
        error.code = "invalid_thinking_budget";
        error.param = "request.generationConfig.thinkingConfig.thinkingBudget";
        throw error;
      }
      if (thinkingBudget > 0) {
        // Headroom is an omitted-cap default, never permission to raise a cap.
        if (outputCap === undefined) {
          generationConfig.maxOutputTokens = Math.min(ANTIGRAVITY_MAX_OUTPUT_TOKENS, thinkingBudget + 8192);
        }
        const minimumBudget = /(^|\/)claude/.test(cleanModel) ? CLAUDE_MIN_THINKING_BUDGET : 1;
        if (thinkingBudget < minimumBudget) {
          const error = new Error(`The selected thinking budget must be at least ${minimumBudget} tokens; increase it or set thinkingBudget to 0 to disable thinking.`);
          error.code = "invalid_thinking_budget";
          error.param = "request.generationConfig.thinkingConfig.thinkingBudget";
          throw error;
        }
        const selectedMinimum = explicitBudget ? thinkingBudget : minimumBudget;
        if (generationConfig.maxOutputTokens <= selectedMinimum) {
          throw thinkingBudgetError(selectedMinimum, generationConfig.maxOutputTokens, capParam, "set thinkingBudget to 0 to disable thinking");
        }
        if (!explicitBudget) thinkingBudget = Math.min(thinkingBudget, generationConfig.maxOutputTokens - 1);
      }
      generationConfig.thinkingConfig = {
        ...thinkingConfig,
        thinkingBudget,
        includeThoughts: thinkingConfig?.includeThoughts ?? true,
      };
    }

    const transformedRequest = {
      ...requestWithoutTools,
      generationConfig,
      ...(contents && { contents }),
      ...(tools && { tools }),
      sessionId: source.sessionId || resolveSessionId({ headers: credentials?.rawHeaders, body, connectionId: credentials?.email || credentials?.connectionId, scope: "antigravity" }),
      safetySettings: undefined,
      ...(tools?.length > 0 && { toolConfig: { functionCallingConfig: { mode: "VALIDATED" } } })
    };

    // Strip outbound-only fields without erasing intent reused on retries/refresh.
    delete outboundBody.tools;
    if (stream !== true) delete outboundBody.stream_options;
    // Native chat envelopes may carry a legacy bucket; image/search use separate paths.
    delete outboundBody.requestType;
    stripBlacklisted(outboundBody);

    const cleanedBody = stripHarnessTelemetry(outboundBody);
    const cleanedRequest = stripHarnessTelemetry(transformedRequest);

    // Omit top-level requestType="agent" to prevent false upstream 429 quota exhaustion (#3986)
    const result = {
      ...cleanedBody,
      project: projectId,
      model: cleanedBody.model || model,
      userAgent: "antigravity",
      requestId: buildIdeRequestId({ body: cleanedBody, request: cleanedRequest, credentials, model, requestType: "agent" }),
      request: cleanedRequest
    };
    if (thinkingContext) setThinkingContext(result, thinkingContext);
    return result;
  }

  async refreshCredentials(credentials, log, proxyOptions = null, signal = null) {
    const refreshed = await refreshGoogleToken(credentials.refreshToken, this.config.clientId,
      this.config.clientSecret, log, proxyOptions, signal);
    return refreshed ? { ...refreshed, projectId: credentials.projectId } : null;
  }

  async execute(args) {
    args.signal?.throwIfAborted();
    requireCloudCodeProjectId(args.credentials);
    return super.execute(args);
  }

  // An HTTP rejection is authoritative for this request. Do not retry
  // the same rejected request on a second Code Assist host.
  shouldRetry() { return false; }

  generateSessionId() {
    return crypto.randomUUID() + Date.now().toString();
  }

  parseRetryHeaders(headers) {
    if (!headers?.get) return null;

    const now = Date.now();
    const retryAt = retryAfterDateMs(headers.get("retry-after"), now);
    if (retryAt != null) return Math.ceil(retryAt - now);

    const numeric = value => /^\d+(?:\.\d+)?$/.test(value || "") ? Number(value) : NaN;
    const resetAfter = numeric(headers.get("x-ratelimit-reset-after")) * 1000;
    if (Number.isFinite(resetAfter) && resetAfter > 0) return Math.ceil(resetAfter);

    const resetAt = numeric(headers.get("x-ratelimit-reset")) * 1000;
    return Number.isFinite(resetAt) && resetAt > now ? Math.ceil(resetAt - now) : null;
  }

  // Parse retry time from Antigravity error message body
  // Format: "Your quota will reset after 2h7m23s" or "1h30m" or "45m" or "30s"
  parseRetryFromErrorMessage(errorMessage) {
    if (!errorMessage || typeof errorMessage !== "string") return null;

    const match = errorMessage.match(/reset after (\d+h)?(\d+m)?(\d+s)?/i);
    if (!match) return null;

    let totalMs = 0;
    if (match[1]) totalMs += parseInt(match[1]) * 3600 * 1000; // hours
    if (match[2]) totalMs += parseInt(match[2]) * 60 * 1000; // minutes
    if (match[3]) totalMs += parseInt(match[3]) * 1000; // seconds

    return totalMs > 0 ? totalMs : null;
  }

  extractErrorMessage(errorJson, bodyText = "") {
    return [
      errorJson?.error?.message,
      errorJson?.message,
      errorJson?.error,
      bodyText,
    ].filter(Boolean).map(v => typeof v === "string" ? v : JSON.stringify(v)).join("\n");
  }

  isTransientAntigravityError(status, message) {
    if (status >= 400 && status < 500 && status !== HTTP_STATUS.RATE_LIMITED) return false;
    if (status === HTTP_STATUS.RATE_LIMITED) return true;
    if (ANTIGRAVITY_TRANSIENT_STATUSES.has(status)) return true;
    return ANTIGRAVITY_TRANSIENT_ERROR_PATTERNS.some(pattern => pattern.test(message || ""));
  }

  // Keep the retry hook and router on the same header precedence.
  parseError(response, bodyText, generic, structuredReset) {
    const parsed = super.parseError(response, bodyText, generic);
    if (![HTTP_STATUS.RATE_LIMITED, HTTP_STATUS.CONFLICT, HTTP_STATUS.FORBIDDEN, HTTP_STATUS.SERVICE_UNAVAILABLE].includes(response.status)) return parsed;
    const now = Date.now();
    const headerDelay = this.parseRetryHeaders(response.headers);
    if (structuredReset?.individualQuota && (headerDelay === null || now + headerDelay <= structuredReset.resetsAtMs)) return parsed;
    const retryMs = headerDelay
      || (!structuredReset && this.parseRetryFromErrorMessage(parsed.message));
    return retryMs ? { ...parsed, resetsAtMs: now + retryMs } : parsed;
  }

  // BaseExecutor waits for short explicit delays. Longer deadlines are
  // surfaced to routing instead of replaying the same request early.
  // Return false to veto (fallback URL / final error).
  async computeRetryDelay(response, attempt, _delayMs, { signal, withinBudget = true } = {}) {
    // Retry hints and ambiguous words in an auth/policy denial never authorize
    // repeating the rejected request. Preserve the provider's explicit failure.
    if (response.status >= 400 && response.status < 500 && response.status !== HTTP_STATUS.RATE_LIMITED) return false;
    const headerDelay = this.parseRetryHeaders(response.headers);
    if (headerDelay && (!withinBudget || headerDelay > MAX_RETRY_AFTER_MS)) return DEFER_RETRY_TO_ROUTER;
    if (headerDelay && response.status !== HTTP_STATUS.RATE_LIMITED) return headerDelay;

    let bodyText;
    try {
      bodyText = (await readMediaBody(response.clone(), {
        signal, maxBytes: MAX_UPSTREAM_ERROR_BYTES,
        timeoutMs: headerDelay ? GOOGLE_QUOTA_RESET_HINTS.retryMessageBudgetMs : FETCH_CONNECT_TIMEOUT_MS,
      })).toString("utf8");
    } catch {
      signal?.throwIfAborted();
      return headerDelay || false;
    }
    let errorJson = null;
    try { errorJson = JSON.parse(bodyText); } catch { /* Keep plain text errors. */ }

    const now = Date.now();
    const individualQuota = parseAntigravityIndividualQuotaDeadline(response.status, errorJson?.error, now);
    if (individualQuota) {
      const quotaDelay = Math.max(headerDelay || 0, individualQuota.resetsAtMs - now);
      return withinBudget && quotaDelay <= MAX_RETRY_AFTER_MS ? quotaDelay : DEFER_RETRY_TO_ROUTER;
    }
    if (headerDelay) return headerDelay;
    const errorMessage = this.extractErrorMessage(errorJson, bodyText);
    const structuredReset = parseGoogleRetryDeadline(response.status, errorJson?.error, now);
    const retryMs = structuredReset ? structuredReset.resetsAtMs - now : this.parseRetryFromErrorMessage(errorMessage);
    if (retryMs) return withinBudget && retryMs <= MAX_RETRY_AFTER_MS ? retryMs : DEFER_RETRY_TO_ROUTER;

    if (!this.isTransientAntigravityError(response.status, errorMessage)) return false;

    const cap = response.status === HTTP_STATUS.RATE_LIMITED
      ? MAX_RETRY_AFTER_MS
      : ANTIGRAVITY_TRANSIENT_RETRY_MAX_MS;
    return Math.min(1000 * (2 ** attempt), cap); // exponential backoff
  }

}

export default AntigravityExecutor;
