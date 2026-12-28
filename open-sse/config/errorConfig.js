// OpenAI-compatible error types mapping (client-facing)
export const ERROR_TYPES = {
  400: { type: "invalid_request_error", code: "bad_request" },
  401: { type: "authentication_error", code: "invalid_api_key" },
  402: { type: "billing_error", code: "payment_required" },
  403: { type: "permission_error", code: "permission_denied" },
  404: { type: "invalid_request_error", code: "model_not_found" },
  410: { type: "invalid_request_error", code: "model_retired" },
  406: { type: "invalid_request_error", code: "model_not_supported" },
  429: { type: "rate_limit_error", code: "rate_limit_exceeded" },
  500: { type: "server_error", code: "internal_server_error" },
  502: { type: "server_error", code: "bad_gateway" },
  503: { type: "server_error", code: "service_unavailable" },
  504: { type: "server_error", code: "gateway_timeout" }
};

// Default error messages per status code (client-facing)
export const DEFAULT_ERROR_MESSAGES = {
  400: "Bad request",
  401: "Invalid API key provided",
  402: "Payment required",
  403: "Permission denied",
  404: "Model not found",
  410: "Model has been retired",
  406: "Model not supported",
  429: "Rate limit exceeded",
  500: "Internal server error",
  502: "Bad gateway - upstream provider error",
  503: "Service temporarily unavailable",
  504: "Gateway timeout"
};

export const FALLBACK_SCOPE = { ACCOUNT: "account", COMBO: "combo" };
export const OPENCODE_QUOTA_PROVIDERS = new Set(["opencode", "opencode-go", "opencode-zen"]);
export const OPENCODE_QUOTA_CODES = {
  free: "free_usage_limit",
  freeGoActive: "free_limit_go_active",
  go: "plan_usage_limit",
  modelBudget: "model_budget_limit",
  workspaceBudget: "workspace_budget_limit",
};
export const OPENCODE_FREE_LIMIT_ERROR = "FreeUsageLimitError";
export const OPENCODE_FREE_LIMIT_PREFIX = "Free usage limit reached.";
export const OPENCODE_FREE_LIMIT_MESSAGE = `${OPENCODE_FREE_LIMIT_PREFIX} Wait for the allowance to reset or choose another provider.`;
export const OPENCODE_FREE_LIMIT_NO_RESET_MESSAGE = `${OPENCODE_FREE_LIMIT_PREFIX} No reset time was provided. Check free access in the official client.`;
export const OPENCODE_FREE_COOLDOWN_MESSAGE = `${OPENCODE_FREE_LIMIT_PREFIX} Free requests are temporarily paused. No new request was sent upstream.`;
// 9Router v0.6.5: one initial send and up to seven same-session overload retries.
export const OPENCODE_FREE_OVERLOAD = Object.freeze({ attempts: 7, delayMs: 800, maxDelayMs: 4000, jitterMs: 250 });
export const OPENCODE_OVERLOAD_CODE = "inference_overloaded";
export const OPENCODE_LIMIT_CODES = new Set([...Object.values(OPENCODE_QUOTA_CODES), OPENCODE_OVERLOAD_CODE]);
// Preserve metadata from the failure event across Responses normalization.
// response.metadata is caller-controlled and must never supply a retry time.
export const ERROR_EVENT_METADATA = Symbol("errorEventMetadata");
// Internal witness only. Provider JSON and a long Retry-After by itself
// cannot turn an ordinary throttle into a final usage-limit decision.
export const EXHAUSTED_QUOTA = Symbol("exhaustedQuota");
// The longest documented billing window is a calendar month. Reject epochs
// mislabelled as relative delays instead of persisting a multi-year lock.
export const OPENCODE_MAX_RESET_MS = 32 * 24 * 60 * 60 * 1000;
// Missing authentic continuity/account binding cannot be repaired by replaying
// the same history on another credential or silently generating replacement data.
export const REQUEST_SAFETY_ERROR_MESSAGES = {
  invalid_thought_signature: "The supplied thought signature is malformed or incomplete. Resend the complete original assistant response unchanged or start a new conversation.",
  missing_thought_signature: "This tool-result continuation is missing its original signed thinking. Resend the complete original assistant response unchanged or start a new conversation.",
  provider_project_required: "The selected connection is missing a required project binding. Reconnect the account or complete project setup before retrying.",
};
export const REQUEST_SAFETY_ERROR_CODES = new Set(Object.keys(REQUEST_SAFETY_ERROR_MESSAGES));
// The upstream refused the content of one request. The caller has to change the
// prompt; no other account, retry or cooldown can change the verdict.
export const REQUEST_REFUSAL_CODES = new Set([
  "invalid_prompt", "bio_policy", "cyber_policy", "misalignment_policy_violation",
  "content_policy_violation", "image_content_policy_violation", "moderation_blocked", "content_filter",
]);
// Used only when the error has no code. The subject must be the request, so a
// notice about a flagged or limited account never matches.
export const REQUEST_REFUSAL_PATTERN = /^(?:\[\d{3}\]:\s*)?(?:invalid prompt:\s*)?(?:(?:your|this|the) (?:prompt|request|content) (?:was|has been) flagged (?:as|for) (?:possibl[ey]|potential(?:ly)?) (?:violat(?:ing|ion of) (?:our |the )?(?:usage |safety |content )?polic(?:y|ies)|(?:cybersecurity|biological|safety) risk|(?:usage |safety |content )?policy violation)\b|we['’]ve limited access to this content for safety reasons\b)/i;
export const UPSTREAM_ACCOUNT_POLICY_DENIED = "upstream_account_policy_denied";
export const MIXED_COOLDOWN_MESSAGE = "Temporary capacity and usage limits are both blocking requests. Please try again shortly.";
export const UPSTREAM_REQUEST_BLOCKED = "upstream_request_blocked";
export const IMAGE_PREFETCH_FAILURE = {
  code: "image_prefetch_failed",
  message: "A remote image could not be loaded. Supply a supported inline image.",
};
export const NON_RETRYABLE_ROUTER_CODES = new Set([
  "usage_acceptance_failed", "usage_accounting_uncertain", "upstream_incomplete_choices",
  UPSTREAM_ACCOUNT_POLICY_DENIED, UPSTREAM_REQUEST_BLOCKED, IMAGE_PREFETCH_FAILURE.code,
  ...REQUEST_SAFETY_ERROR_CODES, ...REQUEST_REFUSAL_CODES,
]);
export const UPSTREAM_ERROR_BODY_TIMEOUT_MS = 10_000;
// Bounds for validation-style `detail` lists and for the operator-only shape of
// an error body without a readable message.
export const UPSTREAM_ERROR_DETAIL_LIMITS = { entries: 5, pathSegments: 6, keys: 12 };
export const NONFINAL_CHAT_FINISH_REASONS = new Set([null, undefined, "in_progress", "incomplete"]);

// Exponential backoff config for rate limits
export const BACKOFF_CONFIG = {
  base: 2000,
  max: 5 * 60 * 1000,
  maxLevel: 15
};

// Default cooldown for transient/unknown errors
export const TRANSIENT_COOLDOWN_MS = 30 * 1000;

// Hard cap for provider-reported rate limit cooldown (e.g. codex resets_at can be 5-6h)
export const MAX_RATE_LIMIT_COOLDOWN_MS = 6 * 60 * 60 * 1000;

// Google AI Ultra monthly allowance exhaustion is account-wide with no reset
// timestamp in the 429 body. Kitsune has no getUsagePerUserQuota derivation
// yet, so the credential-wide lock uses this bounded daily re-probe cadence
// instead of per-model exponential backoff capped at 5 minutes
// (router-for-me/CLIProxyAPI#9104).
export const GOOGLE_MONTHLY_ALLOWANCE_COOLDOWN_MS = 24 * 60 * 60 * 1000;

// An unclassified dispatch 403 is not evidence of a permanent account ban.
// Escalate only repeated failures of this exact wire model and account.
export const GOOGLE_MODEL_DENIAL_BACKOFF = {
  initialMs: 30 * 60 * 1000,
  windowMs: 24 * 60 * 60 * 1000,
};

// Numeric google.rpc.Code values (array index) are not HTTP status codes.
// In-band responses may carry only the numeric or the symbolic form.
export const GOOGLE_RPC_HTTP = new Map([
  ["CANCELLED", 499], ["UNKNOWN", 500], ["INVALID_ARGUMENT", 400], ["DEADLINE_EXCEEDED", 504],
  ["NOT_FOUND", 404], ["ALREADY_EXISTS", 409], ["PERMISSION_DENIED", 403], ["RESOURCE_EXHAUSTED", 429],
  ["FAILED_PRECONDITION", 400], ["ABORTED", 409], ["OUT_OF_RANGE", 400], ["UNIMPLEMENTED", 501],
  ["INTERNAL", 500], ["UNAVAILABLE", 503], ["DATA_LOSS", 500], ["UNAUTHENTICATED", 401],
]);
export const GOOGLE_RPC_STATUSES = ["OK", ...GOOGLE_RPC_HTTP.keys()];

// New Google structured reset hints remain untrusted/bounded. This does not
// change separately authenticated quota windows or provider-specific resets.
export const GOOGLE_QUOTA_RESET_HINTS = {
  providers: new Set(["antigravity", "gemini", "gemini-cli", "vertex"]),
  statuses: new Set([403, 409, 429]),
  errorInfoType: "type.googleapis.com/google.rpc.ErrorInfo",
  retryInfoType: "type.googleapis.com/google.rpc.RetryInfo",
  localizedMessageType: "type.googleapis.com/google.rpc.LocalizedMessage",
  retryMessageBudgetMs: 1000,
  domains: new Set(["cloudcode-pa.googleapis.com", "daily-cloudcode-pa.googleapis.com", "googleapis.com"]),
  reasons: new Set([
    "QUOTA_EXHAUSTED", "QUOTA_ENDPOINT_EXHAUSTED", "QUOTA_PRODUCT_EXHAUSTED",
    "QUOTA_RECIPE_EXHAUSTED", "QUOTA_EXCEEDED", "RATE_LIMIT_EXCEEDED",
  ]),
  billingReasons: new Set([
    "INSUFFICIENT_G1_CREDITS_BALANCE", "PREPAID_BALANCE_EXHAUSTED", "PREPAID_BALANCE_EXCEEDED",
    "INSUFFICIENT_CREDITS", "CREDITS_EXHAUSTED",
  ]),
  maxDetails: 32,
};

export const GROQ_REQUEST_TOKEN_BUDGET_CODE = "request_token_budget_exceeded";

// Some endpoints report the destination's context ceiling as a generic
// invalid_request_error. Only whole diagnostics are evidence, never substrings
// inside rejected request values or user-supplied examples.
export const CONTEXT_OVERFLOW = {
  counted: /^(?:\[400\]:\s*)?prompt is too long:\s*(\d+) tokens\s*>\s*(\d+) maximum\.?$/i,
  exceeded: /^(?:\[400\]:\s*)?the request exceeds the available context size\.?$/i,
  inputLimit: /^(?:\[400\]:\s*)?input token exceed the limit\.?$/i,
};

// Claude subscription billing returns invalid_request_error, not HTTP 402.
// Only the complete denial is evidence; extra-usage policy notices are not.
export const CLAUDE_EXTRA_USAGE_DENIAL = {
  pattern: /^You['’]re out of extra usage(?:\. Add more at claude\.ai\/(?:admin-)?settings\/usage and keep going)?\.?$/,
  message: "You're out of extra usage.",
};

export const ANTIGRAVITY_TOS_DENIAL = {
  domains: new Set([...GOOGLE_QUOTA_RESET_HINTS.domains, "aicode.googleapis.com"]),
  reasons: new Set(["TOS_VIOLATION", "TOS_VIOLATION_CONTACT_SUPPORT", "WORKSPACE_TOS_VIOLATION_CONTACT_SUPPORT"]),
  message: "The upstream service denied access under its usage policy. Check the account with the service administrator or support.",
};

// Cooldown durations (ms)
const COOLDOWN = {
  extended: 15 * 60 * 1000, // 15m for zero balance / quota exhausted across accounts
  revoked: 60 * 60 * 1000,  // 1h for a revoked/invalidated OAuth token (see below)
  long: 2 * 60 * 1000,
  short: 5 * 1000,
};

// Cooldown for a provider-revoked OAuth token, exported for the regression test.
// Rationale: a revoked token does NOT heal on its own — only a human re-auth
// fixes it, and the retry budget is otherwise wasted every `COOLDOWN.long`
// (observed: one account retried 16x across 8h). 1h is deliberately bounded so
// a credential that starts working again (operator re-auth, provider-side
// reinstatement) returns to rotation within the hour without operator action,
// while cutting the wasted retry rate by ~30x. The refresh path still runs
// first, so a token that a refresh CAN heal never reaches this cooldown.
export const REVOKED_TOKEN_COOLDOWN_MS = COOLDOWN.revoked;

// A ChatGPT plan that does not include a Codex model rejects every request for
// it ("The '<model>' model is not supported when using Codex with a ChatGPT
// account."). The router keeps that account+model pair out of selection for
// this window instead of re-asking on every request. It is process-local and
// writes no account health: the credential still serves its other models, and
// a plan upgrade takes effect once the window ends.
export const CODEX_ENTITLEMENT_DENIAL_MS = 30 * 60 * 1000;
export const CODEX_ENTITLEMENT_DENIAL_TEXT = "not supported when using codex with a chatgpt account";
export const CODEX_SUBSCRIPTION_SHARING_QUOTA_CODE = "subscription_sharing_usage_limit_exceeded";

// A runtime guardrail or official-client refusal concerns the submitted
// request, regardless of any cooldown headers a proxy appends to the 403.
export const CLIENT_REFUSAL_TEXTS = [
  "request blocked:", "client_not_allowed", "仅支持最新版官方编程客户端",
  "仅支持最新交互式官方编程客户端", "official clients only",
];

/**
 * Unified error classification rules.
 * Checked top-to-bottom: text rules first (by order), then status rules.
 * Each rule: { text?, status?, cooldownMs?, backoff?, accountFault?, comboFallback? }
 *   - text: substring match (case-insensitive) on error message
 *   - status: HTTP status code match
 *   - cooldownMs: fixed cooldown duration
 *   - accountFault: false prevents request-only failures from locking credentials
 *   - comboFallback: true allows a different model to serve that request
 *   - backoff: true = use exponential backoff (rate limit)
 *   - accountModelRestriction: true cannot override explicit quota/billing evidence
 */
export const ERROR_RULES = [
  // --- Terminal billing rules (checked first, order = priority) (#4147) ---
  { text: "余额不足",                 cooldownMs: COOLDOWN.extended, terminal: true },
  { text: "请充值",                   cooldownMs: COOLDOWN.extended, terminal: true },
  { text: "balance is at $0",         cooldownMs: COOLDOWN.extended, terminal: true },
  { text: "balance_zero",             cooldownMs: COOLDOWN.extended, terminal: true },
  { text: "insufficient balance",     cooldownMs: COOLDOWN.extended, terminal: true },
  { text: "insufficient funds",       cooldownMs: COOLDOWN.extended, terminal: true },
  { text: "no credentials",           cooldownMs: COOLDOWN.long, terminal: true },
  { text: "request not allowed",      cooldownMs: COOLDOWN.short },
  { text: "improperly formed request", cooldownMs: COOLDOWN.long },
  { text: "rate limit",               backoff: true },
  { text: "too many requests",        backoff: true },
  { text: "quota exceeded",           backoff: true },
  // SenseNova Token Plan exhaustion rides HTTP 429 but is plan quota, not a
  // per-minute rate limit: terminal extended cooldown instead of backoff
  // (cheaper-inference/OmniRoute#22816). Reset cadence is plan-defined;
  // the extended window mirrors other terminal quota rules.
  { text: "token plan entitlement exhausted", cooldownMs: COOLDOWN.extended, terminal: true },
  // Credit exhaustion can ride on HTTP 400 (upstream reports it as a bad
  // request instead of 402). The account is out of credits for this model but
  // the combo should advance to the next member rather than fail the request
  // (9router #4715/#4713).
  { text: "insufficient credit",      backoff: true },
  { text: "capacity",                 backoff: true },
  { text: "overloaded",               backoff: true },
  // Model-scoped permanent failures (9router #4271/#4263): the account cannot
  // serve THIS model (unentitled slug, retired/EOL id, client too old) but is
  // otherwise healthy. Fall through to the next combo member / account WITHOUT
  // cooling the account down — a cooldown here would lock a healthy credential
  // for an unrelated model's problem. Cooldown 0 = no lock, still fallback.
  { text: "unentitled",                 cooldownMs: 0 },
  { text: "not entitled",               cooldownMs: 0 },
  { text: "model_not_found",            cooldownMs: 0 },
  { text: "no such model",              cooldownMs: 0 },
  { text: "unknown model",              cooldownMs: 0 },
  { text: "unsupported model",          cooldownMs: 0 },
  { text: "version_too_old",            cooldownMs: 0 },
  { text: "model has been retired",     cooldownMs: 0 },
  { text: "has been retired",           cooldownMs: 0 },
  { text: "end of life",                cooldownMs: 0 },
  { text: "no longer supported",        cooldownMs: 0 },
  { text: "model is unavailable",       cooldownMs: COOLDOWN.long },
  // Model/schema incompatibility failures (9router #4447): specific upstream schema
  // rejections (e.g. Gemini INVALID_ARGUMENT on unsupported schema forms) that should
  // allow the combo to advance to the next model without cooling down the healthy account.
  // 404 "Requested entity was not found." (Antigravity/Cloud Code) is a
  // resource/model-scoped miss, not a credential fault: the project or the
  // requested model does not exist for this call. Cooling the account down
  // removes a healthy connection from rotation and, with a paged provider,
  // locks the whole pool at once for the same unavailable model. Route around
  // it instead, like the 410 retired-model rule below.
  {
    text: "requested entity was not found",
    cooldownMs: 0,
  },
  { text: "function_declarations",      cooldownMs: 0 },
  { text: "unsupported schema",         cooldownMs: 0 },
  // A larger-context combo member may serve the same prompt. Another account
  // for the rejected model cannot; its credentials must remain healthy.
  { text: "context_length_exceeded",    cooldownMs: 0, accountFault: false, comboFallback: true },
  { text: "context_window_exceeded",    cooldownMs: 0, accountFault: false, comboFallback: true },
  { text: "exceeds the context window", cooldownMs: 0, accountFault: false, comboFallback: true },
  { text: "maximum context length",     cooldownMs: 0, accountFault: false, comboFallback: true },
  { text: "context length exceeded",    cooldownMs: 0, accountFault: false, comboFallback: true },
  { text: "input token count exceeds", cooldownMs: 0, accountFault: false, comboFallback: true },
  { text: "unsupported_parameter",     cooldownMs: 0, accountFault: false, comboFallback: true },
  // Capability rejections (cheaper-inference/OmniRoute#22558): the selected
  // model cannot accept this request's media, but the credential is healthy
  // and a vision-capable combo member may serve it. Advance the combo
  // without any account cooldown; single-account requests keep the 400.
  { text: "does not support image input",  cooldownMs: 0, accountFault: false, comboFallback: true },
  { text: "does not support image output", cooldownMs: 0, accountFault: false, comboFallback: true },
  { text: "image input is not supported",  cooldownMs: 0, accountFault: false, comboFallback: true },
  { text: "image output is not supported", cooldownMs: 0, accountFault: false, comboFallback: true },
  { text: "does not support vision",       cooldownMs: 0, accountFault: false, comboFallback: true },
  { text: "does not support images",       cooldownMs: 0, accountFault: false, comboFallback: true },
  { text: "empty nonterminal completion", cooldownMs: 0, accountFault: false },
  // Request-scoped reasoning exhaustion: a different combo model may fit the
  // budget, but the upstream account is healthy and must never be locked.
  { text: "output budget exhausted before any text or tool calls", cooldownMs: 0 },
  // Client-identity refusals (cheaper-inference/OmniRoute#22950/#22785):
  // OpenRouter runtime guardrail blocks ("Request blocked: ..." 403,
  // documented prefix) and relay official-client-only refusals target the
  // request/client, never the credential. Retrying sibling accounts
  // replays the same refusal; cooling down additionally breaks later
  // benign requests. Return the refusal untouched: no fallback, no lock.
  ...CLIENT_REFUSAL_TEXTS.map(text => ({ text, cooldownMs: 0, accountFault: false })),
  // ChatGPT account model restriction on Codex (9router #4369). Cooldown 0
  // keeps the credential healthy; auth.js separately remembers the
  // account+model denial for CODEX_ENTITLEMENT_DENIAL_MS.
  { text: CODEX_ENTITLEMENT_DENIAL_TEXT, cooldownMs: 0, accountModelRestriction: true },
  { text: "chatgpt account",            cooldownMs: 0, accountModelRestriction: true },
  { text: "response.failed",            cooldownMs: 0 },
  // AiHubMix free-tier abuse gate (#3602): "Sorry, to prevent abuse of free resources..."
  { text: "prevent abuse",            cooldownMs: COOLDOWN.extended },
  { text: "can only try",             cooldownMs: COOLDOWN.extended },
  // CommandCode stream error interception (#3636)
  { text: "[commandcode error",        cooldownMs: COOLDOWN.short },
  { text: "commandcode error",         cooldownMs: COOLDOWN.short },
  // Permanent OAuth/org-policy denials (Anthropic `oauth_not_allowed_for_organization`,
  // Claude Code `oauth_org_not_allowed`). Server-side org policy — token refresh
  // can never heal it, so mark terminal with a long cooldown and never retry
  // aggressively. Fallback to the next account is still allowed (different org
  // credentials may work), but the failing account stays locked.
  { text: "oauth_not_allowed",          cooldownMs: COOLDOWN.extended, terminal: true },
  { text: "oauth_org_not_allowed",      cooldownMs: COOLDOWN.extended, terminal: true },
  { text: "oauth authentication is currently not allowed", cooldownMs: COOLDOWN.extended, terminal: true },
  { text: "organization has disabled",  cooldownMs: COOLDOWN.extended, terminal: true },
  // Account-state denials (ModelScope/Alibaba real-name verification, account
  // binding): every model on the connection fails identically, so auth.js
  // records a credential-wide lock (isAccountStateDenial), never a per-model
  // one. Genuine model-access 403s keep the per-model path
  // (cheaper-inference/OmniRoute#22817).
  { text: "real-name verified",         cooldownMs: COOLDOWN.extended, terminal: true },
  { text: "real-name verification",     cooldownMs: COOLDOWN.extended, terminal: true },
  { text: "bind your alibaba cloud account", cooldownMs: COOLDOWN.extended, terminal: true },

  // Permanently revoked / invalidated OAuth credentials. A revoked token cannot
  // be healed by refreshing it, so the generic 401 rule (2 min) turned a dead
  // account into an endless retry loop — production observed one account
  // retried 16x across 8h and 31 `token_revoked` events total, each burning a
  // refresh round-trip plus upstream rate-limit budget. These are marked
  // terminal with the dedicated 1h cooldown (see REVOKED_TOKEN_COOLDOWN_MS):
  // long enough to stop the storm, short enough that a human re-auth returns
  // the account to rotation within the hour. Checked BEFORE the generic 401
  // status rule, which otherwise matches first.
  //   - OpenAI/Codex: {"code":"token_revoked","message":"Encountered invalidated oauth token for user"}
  //   - xAI/Grok CLI: "invalid_grant"/"refresh token has been revoked"
  //   - generic OAuth: "token has been revoked", "token revoked", "credentials revoked"
  { text: "token_revoked",              cooldownMs: COOLDOWN.revoked, terminal: true },
  { text: "token revoked",              cooldownMs: COOLDOWN.revoked, terminal: true },
  { text: "token has been revoked",     cooldownMs: COOLDOWN.revoked, terminal: true },
  { text: "revoked token",              cooldownMs: COOLDOWN.revoked, terminal: true },
  { text: "invalidated oauth token",    cooldownMs: COOLDOWN.revoked, terminal: true },
  { text: "invalidated token",          cooldownMs: COOLDOWN.revoked, terminal: true },
  { text: "credentials revoked",        cooldownMs: COOLDOWN.revoked, terminal: true },
  { text: "refresh token has been revoked", cooldownMs: COOLDOWN.revoked, terminal: true },
  { text: "refresh_token_reused",       cooldownMs: COOLDOWN.revoked, terminal: true },

  // --- Status-based rules (fallback when text doesn't match) ---
  { status: 401, cooldownMs: COOLDOWN.long, terminal: true },
  { status: 402, cooldownMs: COOLDOWN.extended, terminal: true },
  { status: 403, cooldownMs: COOLDOWN.long },
  { status: 404, cooldownMs: COOLDOWN.long },
  // 410 Gone = retired/EOL model id: route around it, don't lock the account.
  { status: 410, cooldownMs: 0 },
  { status: 429, backoff: true },
];

// Backward compat: COOLDOWN_MS object (used by index.js re-export)
export const COOLDOWN_MS = {
  unauthorized: COOLDOWN.long,
  paymentRequired: COOLDOWN.long,
  notFound: COOLDOWN.long,
  transient: TRANSIENT_COOLDOWN_MS,
  requestNotAllowed: COOLDOWN.short,
};
