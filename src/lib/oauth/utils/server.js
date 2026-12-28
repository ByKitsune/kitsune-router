import http from "node:http";
import { CODEX_CONFIG, OAUTH_TIMEOUT, TRAE_CONFIG, WINDSURF_CONFIG, ZED_HOSTED_CONFIG } from "../constants/oauth.js";
import { XAI_CONFIG } from "../constants/xai.js";
import { generateCodeChallenge } from "./pkce.js";
import { cancelGoogleSignIn, pendingGoogleSignIn } from "./googlePkce.js";

// Only this error class, constructed with local messages, may reach a browser.
// Provider errors can contain raw callback URLs, codes, tokens or account data.
export class OAuthInputError extends Error {
  constructor(message, status = 400, code = "invalid_request") {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function oauthFailure(error) {
  if (error instanceof OAuthInputError) return error;
  if (error?.code === "EADDRINUSE") return new OAuthInputError("Callback port already in use. Close the other listener and try again.", 409);
  if (error?.message === "Invalid or expired Google sign-in. Start a new login.") return notPending();
  if (error?.code === "PROVIDER_ACCESS_RESTRICTED") {
    return new OAuthInputError("This connection remains restricted. Check access with the provider before signing in again.", 409, "access_restricted");
  }

  if (error?.code === "PROVIDER_NAME_CONFLICT") {
    return new OAuthInputError("This login did not return a replacement refresh token. The saved connection was not changed.", 409);
  }
  if (error?.name === "TimeoutError") return new OAuthInputError("Authentication timed out. Start a new login.", 504);
  if (error?.name === "AbortError") return new OAuthInputError("Authentication cancelled.", 409);
  // Preserve actionable stage/status diagnostics, never a provider's prose.
  const stage = /^(Token exchange|User information request|Load Code Assist|Antigravity onboarding|Gemini CLI onboarding) failed \(HTTP [1-5]\d\d\)$/.exec(error?.message);
  return new OAuthInputError(stage?.[0] || "Authentication failed. Start a new login and try again.", 502);
}

const BAD_CALLBACK = "Invalid callback. Paste the complete callback for this sign-in, including its original state.";
const invalidCallback = () => new OAuthInputError(BAD_CALLBACK, 400, "invalid_callback");
const notPending = () => new OAuthInputError("This login has expired or was already used. Start a new login.", 409, "login_unavailable");
const validProof = value => typeof value === "string" && /^[!-~]+$/.test(value);
const loopback = /^http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?$/;
const proxyProfiles = new Map([
  ["codex", { port: CODEX_CONFIG.fixedPort, path: CODEX_CONFIG.callbackPath, host: "localhost" }],
  ["xai", { port: XAI_CONFIG.loopbackPort, path: XAI_CONFIG.callbackPath }],
  ["trae", { path: TRAE_CONFIG.callbackPath, timeout: TRAE_CONFIG.oauthTimeoutMs }],
  ["windsurf", { path: WINDSURF_CONFIG.callbackPath, timeout: WINDSURF_CONFIG.oauthTimeoutMs }],
  ["zed", { port: ZED_HOSTED_CONFIG.defaultNativeAppPort, path: "/", timeout: ZED_HOSTED_CONFIG.oauthTimeoutMs }],
]);

function callbackAddress(profile, port) {
  return `http://${profile.host || "127.0.0.1"}:${port}${profile.path}`;
}

export function defaultOAuthRedirect(provider) {
  const profile = proxyProfiles.get(provider);
  return profile?.port ? callbackAddress(profile, profile.port) : "http://localhost:8080/callback";
}

export function validRedirect(redirectUri) {
  if (typeof redirectUri !== "string" || !/^http:\/\/(?:localhost|127\.0\.0\.1)(?::[1-9]\d{0,4})?\/(?:callback|auth\/callback|windsurf-auth-callback)?$/.test(redirectUri)) return false;
  return URL.canParse(redirectUri);
}

// A bare query may contain '/' in a Google code or 'https://' in a denial.
// Identify the first field before looking for a URL, and decode exactly once.
function callbackFields(input, redirectUri) {
  if (typeof input !== "string" || !input || input.length > 32768 || /[\r\n\t#\\]/.test(input)) throw invalidCallback();
  let query = input;
  if (query.startsWith("?")) query = query.slice(1);
  else if (!/^[a-zA-Z_][\w.-]*=/.test(query)) {
    const delimiter = input.indexOf("?");
    if (delimiter < 0 || (input.slice(0, delimiter) !== redirectUri && input.slice(0, delimiter) !== new URL(redirectUri).href)) throw invalidCallback();
    query = input.slice(delimiter + 1);
  }
  if (!query || query[0] === "?" || /%(?![\da-f]{2})/i.test(query)) throw invalidCallback();
  const fields = new Map();
  for (const [name, value] of new URLSearchParams(query)) {
    if (fields.has(name) || !name || name.includes("\uFFFD") || value.includes("\uFFFD")) throw invalidCallback();
    fields.set(name, value);
  }
  return fields;
}

function pick(fields, names) {
  let value;
  for (const key of names) {
    if (!fields.has(key)) continue;
    if (value !== undefined || !validProof(fields.get(key))) throw invalidCallback();
    value = fields.get(key);
  }
  return value;
}

export function parseOAuthCallback(input, { provider, state, redirectUri }) {
  const fields = callbackFields(input, redirectUri);
  const cbState = pick(fields, ["state"]);
  // Cline does not send state. Trae uses a trace ID and Zed binds its encrypted
  // callback to the key generated at consent. Never ignore a supplied mismatch.
  const optionalState = ["cline", "clinepass", "trae", "zed"].includes(provider);
  if (!validProof(state) || (cbState !== state && (cbState !== undefined || !optionalState))) throw invalidCallback();
  const trace = pick(fields, ["loginTraceID", "login_trace_id"]);
  if (trace !== undefined && (provider !== "trae" || trace !== state)) throw invalidCallback();
  const error = pick(fields, ["error", "error_code", "errorCode"]);
  const code = pick(fields, ["code"]);
  const token = pick(fields, ["token", "access_token", "accessToken", "x-cloudide-token", "xCloudideToken"]);
  const refresh = pick(fields, ["refreshToken", "RefreshToken", "refresh_token"]);
  if (error) {
    if (code || token || refresh) throw invalidCallback();
    throw new OAuthInputError("Authorization was declined. Start a new login to try again.", 400, "access_denied");
  }
  if (fields.has("error_description") || fields.has("error_desc") || fields.has("error_uri")) throw invalidCallback();
  if (provider === "trae") {
    const host = pick(fields, ["loginHost", "login_host", "LoginHost", "host", "consoleHost"]);
    if (code || !refresh || !host) throw invalidCallback();
    return `?${new URLSearchParams({ refreshToken: refresh, loginHost: host, ...(token ? { access_token: token } : {}) })}`;
  }
  if (refresh) throw invalidCallback();
  if (provider === "zed") {
    const userId = pick(fields, ["user_id", "userId"]);
    if (code || !userId || !token || !(fields.has("access_token") || fields.has("accessToken") || fields.has("token"))) throw invalidCallback();
    return `?${new URLSearchParams({ user_id: userId, access_token: token })}`;
  }
  if (provider === "windsurf") {
    if (code || !token || !(fields.has("access_token") || fields.has("token"))) throw invalidCallback();
    return `?${new URLSearchParams({ access_token: token, state })}`;
  }
  if (provider === "kimchi") {
    if (code || !fields.has("token")) throw invalidCallback();
    return token;
  }
  if (!code || token || (provider === "claude" && code.includes("#") && code.slice(code.indexOf("#") + 1) !== state)) throw invalidCallback();
  return code;
}

function sendResult(res, status, message) {
  res.writeHead(status, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "private, no-store",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  });
  // The browser should remain open on rejection so a callback intended for a
  // different local login can still be copied to that login's manual field.
  const title = status === 200 ? "Authorization received" : "Authorization not completed";
  res.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title} | Kitsune Router</title>
<style>body{font-family:system-ui;display:grid;place-items:center;min-height:100dvh;margin:0;background:#fffefa;color:#30241d}main{text-align:center;max-width:32rem;margin:1rem;padding:2rem;background:#f1eee6}p{color:#685647;line-height:1.6}</style></head>
<body><main><p>Kitsune Router</p><h1>${title}</h1><p>${message.replace(/[&<>]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c])}</p></main>
${status === 200 ? "<script>setTimeout(()=>window.close(),3000)</script>" : ""}</body></html>`);
}

function receive(req, res, path, port) {
  if (req.method !== "GET") {
    sendResult(res, 405, "A browser redirect is required.");
    return null;
  }
  if (!["localhost", "127.0.0.1"].some(host => req.headers.host === `${host}:${port}`) ||
      (req.headers.origin !== undefined && !loopback.test(req.headers.origin))) {
    sendResult(res, 403, "Untrusted callback origin.");
    return null;
  }
  if (!req.url?.startsWith(`${path}?`)) {
    sendResult(res, 404, "No callback at this address.");
    return null;
  }
  return req.url.slice(path.length);
}

function listen(port, handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve(server);
    });
  });
}

// Local CLI flows know their state before listening. A malformed or foreign
// callback cannot settle the promise, close the listener, or replace a receipt.
export async function startLocalServer({ state, provider, fixedPort = 0, path = "/callback", timeout = OAUTH_TIMEOUT }) {
  if (!validProof(state)) throw invalidCallback();
  let finish;
  const result = new Promise(resolve => { finish = resolve; });
  let settled = false;
  const close = (params = { error: "Authentication cancelled" }) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    server.close();
    finish(params);
  };
  const server = await listen(fixedPort, (req, res) => {
    const input = receive(req, res, path, port);
    if (!input) return;
    if (settled) return sendResult(res, 409, "Callback already received.");
    try {
      const proof = parseOAuthCallback(input, { state, provider });
      close({ state, [provider === "kimchi" ? "token" : "code"]: proof });
      sendResult(res, 200, "Return to the terminal to finish signing in.");
    } catch (error) {
      const failure = oauthFailure(error);
      if (failure.code === "access_denied") close({ error: failure.message });
      sendResult(res, failure.status, failure.message);
    }
  });
  const { port } = server.address();
  const timer = setTimeout(() => close({ error: "Authentication timeout" }), timeout);
  return { port, result, close };
}

// Login receipts are process-local. A listener belongs to one attempt, never
// to a provider singleton that another window can replace or stop. A busy
// fixed port leaves the same PKCE-bound manual flow available.
const sessions = new Map();
const MAX_LOGINS = 256;
let starting = 0;

function lookup(provider, state) {
  const session = sessions.get(state);
  if (!session || session.provider !== provider) return null;
  if (session.expires <= Date.now()) {
    release(session);
    return null;
  }
  return session;
}

function closeListener(session) {
  session.server?.close();
  session.server = null;
  session.codeVerifier = null;
}

function release(session) {
  if (sessions.get(session.state) !== session) return;
  sessions.delete(session.state);
  clearTimeout(session.timer);
  closeListener(session);
  session.controller.abort();
}

function requireCapacity() {
  if (sessions.size + starting < MAX_LOGINS) return;
  // A caller that received its exchange response may never poll or acknowledge
  // it. Reclaim only terminal receipts, never an active consent or commit.
  for (const session of sessions.values()) {
    if (session.status === "done" || session.status === "error") {
      release(session);
      return;
    }
  }
  throw new OAuthInputError("Too many sign-ins in progress. Try again later.", 429);
}

function register(session) {
  if (!validProof(session.state) || sessions.has(session.state)) throw new OAuthInputError("Could not register this sign-in. Try again.", 409);
  const remaining = session.expires - Date.now();
  if (remaining <= 0) throw notPending();
  session.timer = setTimeout(() => release(session), remaining);
  session.timer.unref?.();
  sessions.set(session.state, session);
}

function matchesOwner(session, proof) {
  return proof.redirectUri === session.redirectUri && validProof(proof.codeVerifier)
    && generateCodeChallenge(proof.codeVerifier) === session.challenge;
}

export function cancelOAuthLogin(provider, state, proof) {
  const session = lookup(provider, state);
  if (!session || session.status === "committing" || (proof && !matchesOwner(session, proof))) return false;
  release(session);
  return true;
}

export function readOAuthStatus(provider, state, proof) {
  const session = lookup(provider, state);
  if (!session || (proof && !matchesOwner(session, proof))) return { status: "unknown" };
  // State appears in a browser URL. It may identify a status, but only a
  // management caller proving ownership of this consent may recover the ID.
  if (session.status === "error") return { status: "error", error: session.error };
  if (session.status === "done") {
    return proof ? { status: "done", connection: { id: session.connectionId, provider } } : { status: "done" };
  }
  return { status: "pending" };
}

async function receiveProxy(session, req, res) {
  const { state, provider, redirectUri, codeVerifier } = session;
  const target = new URL(redirectUri);
  const input = receive(req, res, target.pathname, target.port);
  if (!input) return;
  try {
    await finishOAuthLogin(provider, { state, callbackUrl: input, redirectUri, codeVerifier }, { proxy: true });
    sendResult(res, 200, "Your account has been connected. You can close this window.");
  } catch (error) {
    const failure = oauthFailure(error);
    sendResult(res, failure.status, failure.message);
  }
}

export async function beginOAuthLogin(provider, redirectUri, meta, signal, proxy = false) {
  const profile = proxyProfiles.get(provider);
  if (proxy && !profile) throw new OAuthInputError("Provider does not support a callback listener");
  if (!proxy && !validRedirect(redirectUri)) throw new OAuthInputError("Invalid callback address");
  requireCapacity();
  const session = { provider, status: "pending", controller: new AbortController() };
  const cancelled = () => closeListener(session);
  starting++;
  try {
    signal.throwIfAborted();
    signal.addEventListener("abort", cancelled, { once: true });
    if (proxy) {
      const port = profile.port || 0;
      const handler = (req, res) => {
        if (!session.state) return sendResult(res, 409, "No active login.");
        return receiveProxy(session, req, res);
      };
      try {
        session.server = await listen(port, handler);
      } catch (error) {
        if (error?.code !== "EADDRINUSE" || !port) throw error;
        if (provider === "zed") session.server = await listen(0, handler);
      }
      signal.throwIfAborted();
      const actualPort = session.server?.address().port || port;
      redirectUri = callbackAddress(profile, actualPort);
    }
    if (provider === "zed") meta = { nativeAppPort: new URL(redirectUri).port };
    const { generateAuthData } = await import("../providers.js");
    signal.throwIfAborted();
    const data = await generateAuthData(provider, redirectUri, meta);
    signal.throwIfAborted();
    if (!data.authUrl) throw new OAuthInputError("Provider does not support browser authorization");
    Object.assign(session, {
      state: data.state, redirectUri, expires: Date.now() + (profile?.timeout || OAUTH_TIMEOUT),
      challenge: generateCodeChallenge(data.codeVerifier),
      codeVerifier: session.server || (proxy && provider === "xai") ? data.codeVerifier : null,
      systemId: data.systemId, gitlab: provider === "gitlab" ? meta : undefined,
    });
    register(session);
    return { ...data, serverSide: !!session.server };
  } catch (error) {
    closeListener(session);
    throw error;
  } finally {
    starting--;
    signal.removeEventListener("abort", cancelled);
  }
}

export async function saveOAuthCredentials(provider, tokens, signal) {
  if (!validProof(tokens?.accessToken) || (tokens.refreshToken != null && !validProof(tokens.refreshToken)) ||
      (tokens.email != null && typeof tokens.email !== "string") || (tokens.displayName != null && typeof tokens.displayName !== "string")) {
    throw new OAuthInputError("Sign-in returned invalid credentials. No account was saved.", 502);
  }
  // Record acceptance of a fresh renewable grant even when its mapper does
  // not supply a timestamp. A pasted access token is not a fresh grant.
  const issued = tokens.lastRefreshAt == null ? Date.now() : Date.parse(tokens.lastRefreshAt);
  let expiresAt = null;
  if (tokens.expiresIn != null) {
    const seconds = typeof tokens.expiresIn === "string" && /^\d+$/.test(tokens.expiresIn) ? Number(tokens.expiresIn) : tokens.expiresIn;
    const deadline = Number.isFinite(seconds) ? issued + Math.round(seconds * 1000) : NaN;
    if (!Number.isFinite(deadline) || deadline <= issued || deadline > 8.64e15) {
      throw new OAuthInputError("Sign-in returned an invalid expiration. No account was saved.", 502);
    }
    expiresAt = new Date(deadline).toISOString();
  }
  const { createProviderConnection } = await import("@/models");
  signal.throwIfAborted();
  const connection = await createProviderConnection({
    ...tokens, provider, authType: provider === "windsurf" ? "api_key" : "oauth", expiresAt, testStatus: "active",
    ...(tokens.refreshToken && !tokens.lastRefreshAt ? { lastRefreshAt: new Date(issued).toISOString() } : {}),
    // A provider can omit a refresh proof on a repeat grant. Do not merge
    // undefined/null over a previously working rotating credential.
    ...(!tokens.refreshToken && ["codex", "claude", "xai", "antigravity", "gemini-cli"].includes(provider) ? { allowOverwrite: false } : {}),
  });
  if (connection?.provider !== provider || typeof connection.id !== "string" || !connection.id) {
    throw new OAuthInputError("Could not confirm the saved connection.", 502);
  }
  return { id: connection.id, provider };
}

export async function finishOAuthLogin(provider, body, { signal, proxy = false, manualCode = false, local = false, googleConfig } = {}) {
  const { state, redirectUri, callbackUrl, meta } = body;
  // Google also serves standalone clients. Promote its verified challenge to
  // a management session only on submission, retaining the original deadline.
  const google = googleConfig && pendingGoogleSignIn(googleConfig, redirectUri, body.codeVerifier, state);
  const session = lookup(provider, state) || (google && {
    provider, state, redirectUri, challenge: google.challenge, expires: google.expires,
    status: "pending", controller: new AbortController(),
  });
  if (!session) throw notPending();
  if (session.status !== "pending") throw new OAuthInputError("A callback was already received for this login.", 409, "callback_claimed");
  const verifier = manualCode ? session.codeVerifier : body.codeVerifier;
  if (!matchesOwner(session, manualCode ? session : body) ||
      (body.systemId != null && body.systemId !== session.systemId)) throw invalidCallback();
  if (manualCode && (body.codeVerifier !== undefined || body.redirectUri !== undefined || body.meta !== undefined)) throw invalidCallback();
  if (provider === "gitlab" && (meta?.baseUrl !== session.gitlab.baseUrl || meta?.clientId !== session.gitlab.clientId)) throw invalidCallback();
  let code = body.code;
  if (callbackUrl !== undefined && code !== undefined) throw invalidCallback();
  try {
    if (callbackUrl !== undefined) code = parseOAuthCallback(callbackUrl, session);
    else if (["zed", "trae", "windsurf"].includes(provider) || (typeof code === "string" && /^(?:https?:\/\/|\?|(?:code|token|state|error)=)/i.test(code))) {
      code = parseOAuthCallback(code, session);
    }
    if (!validProof(code) || (google && code.startsWith("eyJ") && code.includes(".")) ||
        (provider === "claude" && code.includes("#") && code.slice(code.indexOf("#") + 1) !== state) ||
        (manualCode && /[?&]|:\/\/|code=/.test(code))) throw invalidCallback();
  } catch (error) {
    if (error?.code === "access_denied") {
      if (google) cancelGoogleSignIn(googleConfig, redirectUri, verifier, state);
      session.status = "error";
      session.error = error.message;
      closeListener(session);
      if (!proxy) release(session);
    }
    throw error;
  }
  // Claim synchronously, before loading a provider or touching the network.
  if (google) {
    requireCapacity();
    register(session);
  }
  session.status = "exchanging";
  const ownedSignal = signal ? AbortSignal.any([signal, session.controller.signal]) : session.controller.signal;
  try {
    const { exchangeTokens } = await import("../providers.js");
    ownedSignal.throwIfAborted();
    const tokens = await exchangeTokens(provider, code, session.redirectUri, verifier, state, meta,
      { signal: ownedSignal, systemId: session.systemId, local });
    ownedSignal.throwIfAborted();
    if (lookup(provider, state) !== session) throw notPending();
    session.status = "committing";
    const connection = await saveOAuthCredentials(provider, tokens, ownedSignal);
    // Use the transaction result, not a caller ID, profile, or list diff.
    session.connectionId = connection.id;
    session.status = "done";
    return connection;
  } catch (error) {
    const failure = oauthFailure(error);
    session.status = "error";
    session.error = failure.message;
    throw failure;
  } finally {
    closeListener(session);
    session.gitlab = null;
    session.systemId = null;
    if (google) cancelGoogleSignIn(googleConfig, redirectUri, verifier, state);
    if (!proxy && session.status !== "done") release(session);
  }
}
