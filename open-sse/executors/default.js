import { randomUUID } from "node:crypto";
import { BaseExecutor } from "./base.js";
import { PROVIDERS, PROVIDER_OAUTH } from "../config/providers.js";
import { ANTHROPIC_API_VERSION, ANTHROPIC_MESSAGES_API_VERSIONS, selectAnthropicBeta, parseRejectedAnthropicBetaFlags, parseAnthropicBetaFlags, requiredAnthropicBetaFlags } from "../providers/shared.js";
import { resolveOpenAICompatibleApiType } from "../services/provider.js";
import { OAUTH_ENDPOINTS, buildKimiHeaders } from "../config/appConstants.js";
import { buildClineHeaders } from "../shared/clineAuth.js";
import { applyCommandCodeProviderSession } from "../shared/commandCodeHeaders.js";
import { discardAccountResponse, fetchWithAccountPolicy, isAccountRoutingFailure } from "../utils/accountTransport.js";
import { readClaudeOAuthError, safeRefreshErrorType } from "../utils/oauthDiagnostics.js";
import { isAnthropicMessages } from "../utils/anthropicRateLimits.js";
import { injectReasoningContent } from "../utils/reasoningContentInjector.js";
import { HTTP_STATUS } from "../config/runtimeConfig.js";
import { KIRO_CLI_USER_AGENT, KITSUNE_API_USER_AGENT, PUBLIC_API_ORIGINS } from "../config/clientVersions.js";
import { CLAUDE_FEATURE_BETAS } from "../config/claudeBetaCapabilities.js";
import { allowsClaudeManualInterleaving, getThinkingContext, setThinkingContext, reconcileClaudeThinkingBudget } from "../translator/concerns/thinking.js";
import { setBounded, CACHE_LIMITS } from "../utils/boundedCache.js";
import { prepareServiceTierRequest } from "../providers/serviceTiers.js";
import { FORMATS } from "../translator/formats.js";
import { normalizeSessionId } from "../utils/sessionManager.js";
import { validateGoogleThoughtSignatures } from "../translator/concerns/thoughtSignature.js";

// Per-connection set of `anthropic-beta` flags the upstream rejected for that
// account. Process-local by design: getProviderCredentials() rebuilds
// providerSpecificData per request, so this cannot live on the credential.
const rejectedBetaByConnection = new Map();

// Bounded: keys are connection ids / credentials, and a pooled account that is
// removed or rotated leaves an entry nothing will ever read again. Without a
// cap this grows for the life of the process.

// Stable identity for the denylist: connection id when present, else the
// credential itself. Distinct pooled accounts hold distinct tokens, so they
// never share a denylist entry.
function betaDenylistKey(credentials) {
  if (!credentials) return null;
  return credentials.connectionId
    || credentials.apiKey
    || credentials.accessToken
    || null;
}

// Flags already rejected for this connection (never null, so callers can pass
// it straight to selectAnthropicBeta's `unsupported` argument).
function rejectedBetaFlags(credentials) {
  return rejectedBetaByConnection.get(betaDenylistKey(credentials)) || null;
}

function rememberRejectedBeta(credentials, flags) {
  const key = betaDenylistKey(credentials);
  if (!key) return;
  const known = rejectedBetaByConnection.get(key) || new Set();
  for (const flag of flags) known.add(flag);
  setBounded(rejectedBetaByConnection, key, known, CACHE_LIMITS.rejectedBeta);
}
// Auth header descriptors — derived from registry transport.auth, fallback to hardcoded defaults.
const BEARER = { combined: true, header: "Authorization", scheme: "bearer" };
const XAPIKEY = { combined: true, header: "x-api-key", scheme: "raw" };
const AUTH_DESCRIPTORS = Object.fromEntries(
  Object.entries(PROVIDERS)
    .filter(([, t]) => t.auth)
    .map(([id, t]) => [id, t.auth])
);

// Apply a token to a header per scheme (matches legacy: combined always sets, even when undefined).
function setAuth(headers, spec, token) {
  headers[spec.header] = spec.scheme === "bearer" ? `Bearer ${token}` : token;
}

// Resolve auth onto headers from a descriptor.
function applyAuth(headers, desc, credentials) {
  if (desc.combined) {
    // combined providers always set the header (legacy behavior, incl. noAuth → "Bearer undefined")
    setAuth(headers, desc, credentials.apiKey || credentials.accessToken);
    if (desc.anthropicVersion && !headers["anthropic-version"]) headers["anthropic-version"] = ANTHROPIC_API_VERSION;
    return;
  }
  // split apiKey/oauth: set only the matching branch (legacy: anthropic-compatible skips when both absent)
  if (credentials.apiKey) setAuth(headers, desc.apiKey, credentials.apiKey);
  else if (credentials.accessToken) setAuth(headers, desc.oauth, credentials.accessToken);
  if (desc.anthropicVersion && !headers["anthropic-version"]) headers["anthropic-version"] = ANTHROPIC_API_VERSION;
}

// Provider-specific header quirks kept as small hooks (not pure auth).
const HEADER_HOOKS = {
  // The CodeBuddy gateways require the plugin's per-request channel IDs.
  codebuddyHeaders: (headers) => {
    const requestId = randomUUID();
    headers["X-Request-ID"] = requestId;
    headers["X-Conversation-ID"] = randomUUID();
    headers["X-Conversation-Request-ID"] = requestId;
    headers["X-Conversation-Message-ID"] = requestId;
  },
  // Stable device_id from OAuth connection (CLIProxyAPI KimiTokenStorage.DeviceID)
  kimiHeaders: (h, c) => Object.assign(h, buildKimiHeaders(c?.providerSpecificData?.deviceId)),
  clineHeaders: (h, c) => Object.assign(h, buildClineHeaders(c.apiKey || c.accessToken)),
  kilocodeOrg: (h, c) => { if (c.providerSpecificData?.orgId) h["X-Kilocode-OrganizationID"] = c.providerSpecificData.orgId; },
};

// Config-driven OAuth refresh grants — derived from registry oauth.refresh.
// Providers with a bespoke refresher in refreshCredentials() below (the
// rest go through REFRESH_GRANTS). Mirrors the refreshers map keys.
const DEFAULT_REFRESHABLE_PROVIDERS = new Set(["iflow", "kiro", "cline", "clinepass", "kimi", "kimi-coding", "kilocode"]);

const REFRESH_GRANTS = Object.fromEntries(
  Object.entries(PROVIDER_OAUTH)
    .filter(([, o]) => o.refresh)
    .map(([id, o]) => {
      const tokenUrl = o.tokenUrl;
      const encoding = o.refresh.encoding;
      const extraParams = o.refresh.scope ? { scope: o.refresh.scope } : {};
      return [id, {
        encoding,
        url: () => tokenUrl,
        params: (ex) => id === "gemini"
          ? { client_id: ex.config.clientId, client_secret: ex.config.clientSecret, ...extraParams }
          : { client_id: o.clientId, ...extraParams },
      }];
    })
);

export class DefaultExecutor extends BaseExecutor {
  constructor(provider) {
    super(provider, PROVIDERS[provider] || PROVIDERS.openai);
    this.compatible = provider?.startsWith?.("openai-compatible-") || provider?.startsWith?.("anthropic-compatible-");
  }

  transformRequest(model, body, stream = false, credentials = null) {
    if (this.provider === "openai") {
      const tier = prepareServiceTierRequest(this.provider, model, body, null, credentials);
      if (tier.requiresResponses && credentials?.runtimeTransport?.format !== FORMATS.OPENAI_RESPONSES) {
        if (tier.wireServiceTier !== "ultrafast") {
          throw Object.assign(new Error("These prompt cache options require the Responses API transport."),
            { code: "unsupported_parameter", param: "prompt_cache_options" });
        }
        throw Object.assign(new Error("Ultrafast requires the Responses API transport, not Chat Completions."), { code: "unsupported_service_tier", param: "service_tier" });
      }
    }
    // Final thinking reconciliation is request-local; retries/accounts reuse body.
    const requestBody = /^claude-/.test(model || "") && body?.thinking?.type === "enabled" ? { ...body } : body;
    let transformed = this.applyJsonSchemaFallback(requestBody);

    if (transformed && typeof transformed === "object") {
      // quirk: some openai-compatible providers reject Anthropic's client_metadata field
      const quirks = this.config.quirks;
      if (quirks?.dropClientMetadata && transformed.client_metadata !== undefined) {
        if (transformed === body) transformed = { ...body };
        delete transformed.client_metadata;
      }
      // NIM Lightning can return reasoning without visible content. Respect
      // caller overrides and keep template options local to this attempt.
      const template = transformed.chat_template_kwargs;
      if (quirks?.forceNonEmptyContentModels?.includes(transformed.model || model)
          && (template == null || (typeof template === "object" && !Array.isArray(template)))
          && template?.force_nonempty_content === undefined) {
        transformed = { ...transformed, chat_template_kwargs: { ...template, force_nonempty_content: true } };
      }
      // Ask the upstream for usage on SSE. Without include_usage OpenAI-compatible
      // gateways (Alibaba MaaS etc.) omit the final usage chunk, and the stream
      // path falls back to chars/4 estimation — inflating prompt_tokens and
      // dropping cached_tokens entirely, so cache hits get billed at full rate
      // (9router #4633, verified live on kimi-k3: estimated {prompt 50116, no
      // cache} became real {prompt 34349, cached 32256}). Custom executors that
      // reject the field (codex, grok-cli, antigravity) delete it themselves;
      // only the OpenAI-compatible chat path is touched.
      if (stream === true && this.provider?.startsWith?.("openai-compatible-")
        && resolveOpenAICompatibleApiType(this.provider, credentials) === "chat"
        && Array.isArray(transformed.messages)) {
        const options = transformed.stream_options;
        if (options == null || (typeof options === "object" && !Array.isArray(options)
            && options.include_usage === undefined)) {
          transformed = { ...transformed, stream_options: { ...options, include_usage: true } };
        }
      }
    }

    if ((credentials?.runtimeTransport?.format || this.config.format) === FORMATS.GEMINI) {
      // The public API selects streaming in the URL method. GenerateContentRequest has no stream field.
      if (this.provider === "gemini" && transformed && Object.hasOwn(transformed, "stream")) {
        transformed = { ...transformed };
        delete transformed.stream;
      }
      const contents = validateGoogleThoughtSignatures(transformed?.contents, model);
      if (contents !== transformed?.contents) transformed = { ...transformed, contents };
    }
    const result = injectReasoningContent({ provider: this.provider, model, body: transformed });
    const thinkingContext = getThinkingContext(body);
    if (result !== body && thinkingContext) setThinkingContext(result, thinkingContext);
    return result;
  }

  // Fallback json_schema → json_object for openai-compatible providers without native Structured Output.
  applyJsonSchemaFallback(body) {
    if (!this.provider?.startsWith?.("openai-compatible-")) return body;
    const rf = body?.response_format;
    if (rf?.type !== "json_schema" || !rf.json_schema?.schema) return body;

    const schemaJson = JSON.stringify(rf.json_schema.schema, null, 2);
    const prompt = `You must respond with valid JSON that strictly follows this JSON schema:\n\`\`\`json\n${schemaJson}\n\`\`\`\nRespond ONLY with the JSON object, no other text.`;

    const messages = Array.isArray(body.messages) ? body.messages.map(m => ({ ...m })) : [];
    const sys = messages.find(m => m.role === "system");
    if (sys) {
      if (typeof sys.content === "string") sys.content = `${sys.content}\n\n${prompt}`;
      else if (Array.isArray(sys.content)) sys.content = [...sys.content, { type: "text", text: `\n\n${prompt}` }];
    } else {
      messages.unshift({ role: "system", content: prompt });
    }
    return { ...body, messages, response_format: { type: "json_object" } };
  }

  buildUrl(model, stream, urlIndex = 0, credentials = null) {
    // Regional serverless routes have a publisher-specified endpoint for each literal ID.
    if (this.config.modelUrls && Object.hasOwn(this.config.modelUrls, model)) return this.config.modelUrls[model];
    // Runtime transport (multi-endpoint providers): use the sourceFormat-matched endpoint
    const rt = credentials?.runtimeTransport;
    const runtimeFormat = rt?.format || this.config.format;
    if (runtimeFormat === FORMATS.GEMINI) {
      const baseUrl = rt?.baseUrl || this.config.baseUrl;
      return `${baseUrl}/${model}:${stream ? "streamGenerateContent?alt=sse" : "generateContent"}`;
    }
    if (rt?.baseUrl) {
      return rt.urlSuffix ? `${rt.baseUrl}${rt.urlSuffix}` : rt.baseUrl;
    }
    if (this.compatible) return super.buildUrl(model, stream, urlIndex, credentials);
    // urlSuffix (e.g. ?beta=true) declared per-provider in registry
    if (this.config.urlSuffix) {
      return `${this.config.baseUrl}${this.config.urlSuffix}`;
    }
    const url = this.config.baseUrl;
    if (url?.includes("{accountId}")) {
      const accountId = credentials?.providerSpecificData?.accountId;
      if (!accountId) throw new Error(`${this.provider} requires accountId in providerSpecificData`);
      return url.replace("{accountId}", accountId);
    }
    return url;
  }

  // Fallback descriptor for providers without an explicit entry in AUTH_DESCRIPTORS.
  resolveAuthDescriptor() {
    if (this.provider?.startsWith?.("anthropic-compatible-")) {
      return { apiKey: { header: "x-api-key", scheme: "raw" }, oauth: { header: "Authorization", scheme: "bearer" }, anthropicVersion: true };
    }
    if (this.config?.format === "claude") {
      return { ...XAPIKEY, anthropicVersion: true };
    }
    return BEARER;
  }

  // Header forwarding is deliberately allowlisted; never overlay client auth.
  readClientHeader(credentials, name) {
    const raw = credentials?.rawHeaders;
    if (typeof raw?.get === "function") return raw.get(name);
    if (!raw || typeof raw !== "object") return null;
    const key = Object.keys(raw).find(key => key.toLowerCase() === name);
    return key ? raw[key] : null;
  }

  buildHeaders(credentials, stream = true, url, model, body = null, requestContext = null) {
    const rt = credentials?.runtimeTransport;
    const configured = rt ? rt.headers : this.config.headers;
    const headers = { "Content-Type": "application/json", ...configured };
    const desc = rt?.auth || AUTH_DESCRIPTORS[this.provider] || this.resolveAuthDescriptor();
    // Hooks run BEFORE auth so dynamic overlays can't clobber the token.
    for (const hook of desc.hooks || []) HEADER_HOOKS[hook]?.(headers, credentials);
    applyAuth(headers, desc, credentials);

    let endpoint;
    try {
      endpoint = new URL(url || this.buildUrl(model, stream, 0, credentials));
    } catch { /* No valid endpoint: do not forward client identity. */ }
    if (this.compatible || configured) {
      applyCommandCodeProviderSession(headers, this.compatible ? endpoint?.href : null, credentials.rawHeaders, requestContext);
    }
    if (credentials.apiKey && endpoint && endpoint.origin === PUBLIC_API_ORIGINS[this.provider]) {
      // A public API request carries the gateway's identity. Discard SDK and
      // product labels even when a configured transport supplied them.
      for (const name of Object.keys(headers)) {
        const key = name.toLowerCase();
        if (key === "user-agent" || key === "x-goog-api-client" || key === "x-openai-client-user-agent"
          || key.startsWith("x-stainless-") || key.startsWith("x-claude-code-") || key === "x-claude-1p-request-class") delete headers[name];
      }
      headers["User-Agent"] = KITSUNE_API_USER_AGENT;
    }
    const officialMessages = isAnthropicMessages(endpoint);
    const isAnthropicApiKey = this.provider === "anthropic" && credentials.apiKey;
    if (isAnthropicApiKey && officialMessages) {
      const version = this.readClientHeader(credentials, "anthropic-version");
      if (version != null) {
        if (!ANTHROPIC_MESSAGES_API_VERSIONS.includes(version)) {
          throw Object.assign(new Error(`The requested API version must be ${ANTHROPIC_MESSAGES_API_VERSIONS.join(" or ")}.`),
            { code: "unsupported_parameter", param: "anthropic-version" });
        }
        delete headers["Anthropic-Version"];
        headers["anthropic-version"] = version;
      }
    }
    if ((this.provider === "claude" || isAnthropicApiKey) && officialMessages) {
      const blocked = this.provider === "claude" ? rejectedBetaFlags(credentials) : null;
      // Native API keys retain their API feature defaults, without acquiring the
      // OAuth/Claude Code product profile used by selectAnthropicBeta(). Caller
      // capability betas still travel with the body fields that require them.
      const configured = this.provider === "claude" && model ? selectAnthropicBeta(model, body, blocked)
        : headers["Anthropic-Beta"] || headers["anthropic-beta"] || "";
      const incoming = this.readClientHeader(credentials, "anthropic-beta");
      const required = requiredAnthropicBetaFlags(body, incoming);
      const flags = new Set(configured.split(",").map(flag => flag.trim()).filter(flag => flag && (!blocked?.has(flag) || required.has(flag))));
      for (const value of parseAnthropicBetaFlags(incoming)) {
        if (this.provider === "anthropic" && (value.startsWith("claude-code-") || value.startsWith("oauth-"))) continue;
        if (!(body?.thinking?.display === "summarized" && value === "redact-thinking-2026-02-12")) flags.add(value);
      }
      // Fast mode is public on the newer supported models. Anthropic's
      // Messages API still requires this opt-in for the Opus 5 preview.
      if (isAnthropicApiKey && model === "claude-opus-5" && body?.speed === "fast") {
        flags.add(CLAUDE_FEATURE_BETAS.fastMode);
      }
      delete headers["anthropic-beta"];
      headers["Anthropic-Beta"] = [...flags].join(",");

      // Session identity is request-local, never stored on pooled credentials.
      if (this.provider === "claude" && credentials.accessToken && !credentials.apiKey) {
        let sessionId = normalizeSessionId(this.readClientHeader(credentials, "x-claude-code-session-id"));
        if (!sessionId) {
          try { sessionId = normalizeSessionId(JSON.parse(body?.metadata?.user_id || "null")?.session_id); }
          catch { /* Non-JSON user_id is valid metadata, not a session identity. */ }
        }
        if (sessionId) {
          headers["x-claude-code-session-id"] = sessionId;
        }
        // Claude Code 2.1.345+ stamps first-party OAuth traffic with its
        // request class (router-for-me/CLIProxyAPI#9100). Forward a valid
        // client-supplied value; otherwise default to `main`.
        const requestClass = this.readClientHeader(credentials, "x-claude-1p-request-class");
        headers["x-claude-1p-request-class"] = typeof requestClass === "string" && /^[a-z0-9][a-z0-9-]{0,63}$/i.test(requestClass.trim())
          ? requestClass.trim()
          : "main";
      }
    }

    // Strip first-party Claude Code identity headers for non-Anthropic anthropic-compatible upstreams
    if (this.provider?.startsWith?.("anthropic-compatible-")) {
      // Resolve the actual outbound URL, not a substring in configured metadata.
      if (!officialMessages) {
        // Some third-party Anthropic-compatible gateways require Bearer auth in
        // addition to x-api-key. Send both (x-api-key already set above) so
        // gateways that read either header succeed.
        if (credentials.apiKey && !headers["Authorization"]) {
          headers["Authorization"] = `Bearer ${credentials.apiKey}`;
        }
        delete headers["anthropic-dangerous-direct-browser-access"];
        delete headers["Anthropic-Dangerous-Direct-Browser-Access"];
        delete headers["x-app"];
        delete headers["X-App"];
        delete headers["x-claude-code-session-id"];
        delete headers["X-Claude-Code-Session-Id"];
        delete headers["x-claude-1p-request-class"];
        delete headers["X-Claude-1p-Request-Class"];
        // Strip claude-code-20250219 from Anthropic-Beta / anthropic-beta
        for (const betaKey of ["anthropic-beta", "Anthropic-Beta"]) {
          if (headers[betaKey]) {
            const filtered = headers[betaKey]
              .split(",")
              .map(s => s.trim())
              .filter(f => f && f !== "claude-code-20250219")
              .join(",");
            if (filtered) {
              headers[betaKey] = filtered;
            } else {
              delete headers[betaKey];
            }
          }
        }
      }
    }

    // Final wire reconciliation must follow header selection, including the
    // per-account rejected-beta denylist on retries. A reseller beta header is
    // not evidence that it implements Anthropic's manual-interleaving contract.
    if ((rt?.format || this.config.format) === "claude" || this.provider?.startsWith?.("anthropic-compatible-")) {
      const interleaved = this.provider === "claude" && officialMessages &&
        allowsClaudeManualInterleaving(body, model, headers);
      // Other Claude-format vendors (e.g. DeepSeek) have unrelated thinking modes.
      if (/^claude-/.test(model || "")) reconcileClaudeThinkingBudget(body, interleaved);
    }
    if (stream) headers["Accept"] = "text/event-stream";
    return headers;
  }

  // Anthropic gates some `anthropic-beta` flags per organization. A gateway
  // cannot know an account's entitlements in advance, so the first 400 naming
  // optional default flags is absorbed here: they are recorded for that
  // connection and the same turn is retried once without them. Explicit caller
  // capabilities and beta-dependent request fields retain the original 400.
  // Later turns skip only optional defaults at buildHeaders() time.
  //
  // The denylist is kept in a process-local map rather than on the credential:
  // getProviderCredentials() rebuilds providerSpecificData on every request, so
  // a write there would never be visible to the next call. Keyed by connection
  // id (falling back to the API key / access token) so pooled accounts on
  // different subscriptions don't share each other's entitlements.
  async execute(options) {
    if (this.compatible) {
      // One context per execution: HTTP retries rebuild headers but keep the
      // same ID. A later or concurrent request sharing credentials gets its own.
      return super.execute({ ...options, requestContext: { ...options.requestContext } });
    }
    const result = await super.execute(options);
    // Native API-key callers own explicit capability betas and their matching
    // body fields. Return rejections unchanged so the client can adapt the pair.
    if (this.provider !== "claude" || result.response.status !== HTTP_STATUS.BAD_REQUEST) return result;
    try {
      if (!isAnthropicMessages(new URL(result.url))) return result;
    } catch { return result; }

    let bodyText;
    try {
      bodyText = await result.response.clone().text();
    } catch {
      return result;
    }
    const rejected = parseRejectedAnthropicBetaFlags(bodyText);
    if (rejected.length === 0) return result;

    const sent = new Set(parseAnthropicBetaFlags(new Headers(result.headers).get("anthropic-beta")));
    const required = requiredAnthropicBetaFlags(result.transformedBody,
      this.readClientHeader(options.credentials, "anthropic-beta"));
    if (rejected.some(flag => !sent.has(flag) || required.has(flag))) return result;

    rememberRejectedBeta(options.credentials, rejected);
    options.log?.debug?.("RETRY", `claude rejected beta flag(s) ${rejected.join(", ")} — retrying without them`);
    discardAccountResponse(result.response);
    return super.execute(options);
  }

  // Generic OAuth refresh for the common {grant_type, refresh_token, client_id[, ...]} shape.
  // grant = REFRESH_GRANTS[provider]; client creds resolved from PROVIDERS or this.config.
  refreshFromGrant(credentials, proxyOptions, signal) {
    const grant = REFRESH_GRANTS[this.provider];
    const params = { grant_type: "refresh_token", refresh_token: credentials.refreshToken, ...grant.params(this) };
    return grant.encoding === "json"
      ? this.refreshWithJSON(grant.url(), params, proxyOptions, signal)
      : this.refreshWithForm(grant.url(), params, proxyOptions, signal);
  }

  canRefreshCredentials(credentials) {
    if (!credentials?.refreshToken) return false;
    return Boolean(REFRESH_GRANTS[this.provider]) || DEFAULT_REFRESHABLE_PROVIDERS.has(this.provider);
  }

  async refreshCredentials(credentials, log, proxyOptions = null, signal = null) {
    signal?.throwIfAborted();
    if (!credentials.refreshToken) return null;

    const refreshers = {
      claude: () => this.refreshFromGrant(credentials, proxyOptions, signal),
      codex: () => this.refreshFromGrant(credentials, proxyOptions, signal),
      iflow: () => this.refreshIflow(credentials.refreshToken, proxyOptions, signal),
      gemini: () => this.refreshFromGrant(credentials, proxyOptions, signal),
      kiro: () => this.refreshKiro(credentials.refreshToken, proxyOptions, signal),
      cline: () => this.refreshCline(credentials.refreshToken, proxyOptions, signal),
      clinepass: () => this.refreshCline(credentials.refreshToken, proxyOptions, signal),
      kimi: () => this.refreshKimi(credentials, proxyOptions, signal),
      "kimi-coding": () => this.refreshKimi(credentials, proxyOptions, signal),
      kilocode: () => this.refreshKilocode(credentials.refreshToken, proxyOptions, signal)
    };

    const refresher = refreshers[this.provider];
    if (!refresher) return null;

    try {
      const result = await refresher();
      signal?.throwIfAborted();
      if (result?.accessToken || result?.apiKey) log?.info?.("TOKEN", `${this.provider} refreshed`);
      return result;
    } catch (error) {
      signal?.throwIfAborted();
      if (isAccountRoutingFailure(error) || error?.code === "ACCOUNT_REDIRECT_REFUSED") throw error;
      log?.error?.("TOKEN", `${this.provider} refresh error: ${safeRefreshErrorType(error)}`);
      return null;
    }
  }

  async refreshWithJSON(url, body, proxyOptions = null, signal = null) {
    const response = await fetchWithAccountPolicy(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify(body),
      signal,
    }, proxyOptions);
    if (!response.ok) {
      if (this.provider === "claude" && url === REFRESH_GRANTS.claude.url() && response.status === HTTP_STATUS.BAD_REQUEST) {
        const failure = await readClaudeOAuthError(response, signal);
        return failure?.claudeAccessFailure ? { claudeAccessFailure: failure.claudeAccessFailure } : null;
      }
      discardAccountResponse(response);
      return null;
    }
    const tokens = await response.json();
    return { accessToken: tokens.access_token, refreshToken: tokens.refresh_token || body.refresh_token, expiresIn: tokens.expires_in };
  }

  async refreshWithForm(url, params, proxyOptions = null, signal = null) {
    const response = await fetchWithAccountPolicy(url, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json" },
      body: new URLSearchParams(params),
      signal,
    }, proxyOptions);
    if (!response.ok) { discardAccountResponse(response); return null; }
    const tokens = await response.json();
    return { accessToken: tokens.access_token, refreshToken: tokens.refresh_token || params.refresh_token, expiresIn: tokens.expires_in };
  }

  async refreshIflow(refreshToken, proxyOptions = null, signal = null) {
    const basicAuth = btoa(`${PROVIDERS.iflow.clientId}:${PROVIDERS.iflow.clientSecret}`);
    const response = await fetchWithAccountPolicy(OAUTH_ENDPOINTS.iflow.token, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json", "Authorization": `Basic ${basicAuth}` },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: PROVIDERS.iflow.clientId, client_secret: PROVIDERS.iflow.clientSecret }),
      signal,
    }, proxyOptions);
    if (!response.ok) { discardAccountResponse(response); return null; }
    const tokens = await response.json();
    return { accessToken: tokens.access_token, refreshToken: tokens.refresh_token || refreshToken, expiresIn: tokens.expires_in };
  }

  async refreshKiro(refreshToken, proxyOptions = null, signal = null) {
    const response = await fetchWithAccountPolicy(PROVIDERS.kiro.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json", "User-Agent": KIRO_CLI_USER_AGENT },
      body: JSON.stringify({ refreshToken }),
      signal,
    }, proxyOptions);
    if (!response.ok) { discardAccountResponse(response); return null; }
    const tokens = await response.json();
    return { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken || refreshToken, expiresIn: tokens.expiresIn };
  }

  async refreshCline(refreshToken, proxyOptions = null, signal = null) {
    const response = await fetchWithAccountPolicy(PROVIDERS.cline.refreshUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Accept": "application/json" },
      body: JSON.stringify({ refreshToken, grantType: "refresh_token", clientType: "extension" }),
      signal,
    }, proxyOptions);
    if (!response.ok) { discardAccountResponse(response); return null; }
    const payload = await response.json();
    const data = payload?.data || payload;
    const expiresAtIso = data?.expiresAt;
    const expiresIn = expiresAtIso ? Math.max(1, Math.floor((new Date(expiresAtIso).getTime() - Date.now()) / 1000)) : undefined;
    let accessToken = data?.accessToken;
    if (accessToken && !accessToken.startsWith("workos:")) {
      accessToken = `workos:${accessToken}`;
    }
    return { accessToken, refreshToken: data?.refreshToken || refreshToken, expiresIn };
  }

  // CLIProxyAPI DeviceFlowClient.RefreshToken — form body + X-Msh-* headers + stable device_id
  async refreshKimi(credentials, proxyOptions = null, signal = null) {
    const refreshToken = credentials.refreshToken;
    const cfg = PROVIDERS.kimi || PROVIDERS["kimi-coding"];
    if (!cfg?.refreshUrl || !cfg?.clientId) return null;
    const kimiHeaders = buildKimiHeaders(credentials?.providerSpecificData?.deviceId);
    const response = await fetchWithAccountPolicy(cfg.refreshUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "Accept": "application/json",
        ...kimiHeaders
      },
      body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: refreshToken, client_id: cfg.clientId }),
      signal,
    }, proxyOptions);
    if (!response.ok) { discardAccountResponse(response); return null; }
    const tokens = await response.json();
    return { accessToken: tokens.access_token, refreshToken: tokens.refresh_token || refreshToken, expiresIn: tokens.expires_in };
  }

  async refreshKilocode(refreshToken, proxyOptions = null) {
    // Kilocode uses device code flow, no refresh token support
    return null;
  }
}

export default DefaultExecutor;
