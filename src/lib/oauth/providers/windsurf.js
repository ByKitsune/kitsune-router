import { WINDSURF_CONFIG } from "../constants/oauth.js";
import { extractJsonPath } from "./_shared.js";
import { FETCH_CONNECT_TIMEOUT_MS } from "open-sse/config/runtimeConfig.js";
import { readModelCatalogResponse } from "open-sse/utils/modelCatalog.js";

// ───────────────────────────────────────────────────────────────────────────
// Windsurf OAuth helpers
// ───────────────────────────────────────────────────────────────────────────

async function windsurfSeatRequest(baseUrl, path, body, caller) {
  const url = `${baseUrl.replace(/\/$/, "")}${path}`;
  const timeout = AbortSignal.timeout(FETCH_CONNECT_TIMEOUT_MS);
  const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
  signal.throwIfAborted();
  const res = await fetch(url, {
    signal,
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/json",
      "User-Agent": WINDSURF_CONFIG.userAgent,
    },
    body: JSON.stringify(body),
    redirect: "error",
  });
  if (!res.ok) {
    void res.body?.cancel().catch(() => {});
    throw new Error(`Windsurf request failed (HTTP ${res.status})`);
  }
  return readModelCatalogResponse(res, signal, { remaining: 512 * 1024 });
}

// Parse Windsurf callback (query string or full URL): ?access_token=...&state=...
function parseWindsurfCallback(raw, expectedState) {
  const text = String(raw || "").trim();
  let queryStr = text;
  if (text.includes("?")) queryStr = text.slice(text.indexOf("?") + 1);
  if (text.startsWith("#")) queryStr = text.slice(1);
  const params = Object.fromEntries(new URLSearchParams(queryStr));
  const pick = (keys) => {
    for (const k of keys) { const v = params[k]; if (v && String(v).trim()) return String(v).trim(); }
    return null;
  };
  const err = pick(["error"]);
  if (err) throw new Error("Windsurf authorization failed");
  const accessToken = pick(["access_token", "token"]);
  if (!accessToken) throw new Error("Windsurf callback missing access_token");
  const state = pick(["state"]);
  if (!expectedState || state !== expectedState) {
    throw new Error("Windsurf callback state mismatch");
  }
  return { firebaseIdToken: accessToken };
}

// POST RegisterUser {firebase_id_token} → {apiKey, apiServerUrl, name}
async function fetchWindsurfRegisterUser(firebaseIdToken, signal) {
  const data = await windsurfSeatRequest(WINDSURF_CONFIG.registerApiBaseUrl, WINDSURF_CONFIG.registerPath, {
    firebase_id_token: firebaseIdToken,
  }, signal);
  const apiKey = extractJsonPath(data, [["apiKey"], ["api_key"]]);
  if (data?.error || !apiKey) throw new Error("Windsurf RegisterUser missing apiKey");
  // Only the configured seat origin may receive a browser's Firebase proof.
  // The self-serve auth1 flow is separate and does not use this credential.
  const apiServerUrl = WINDSURF_CONFIG.defaultApiServerUrl;
  for (const key of ["apiServerUrl", "api_server_url"]) {
    if (data[key] != null && data[key] !== apiServerUrl && data[key] !== `${apiServerUrl}/`) {
      throw new Error("Unexpected Windsurf API origin");
    }
  }
  const name = extractJsonPath(data, [["name"]]);
  return { apiKey, apiServerUrl, name };
}

// Best-effort: GetOneTimeAuthToken → GetCurrentUser → email/name.
async function fetchWindsurfUserInfo(apiServerUrl, firebaseIdToken, signal) {
  try {
    const authRes = await windsurfSeatRequest(apiServerUrl, WINDSURF_CONFIG.oneTimeAuthPath, { firebaseIdToken }, signal);
    const authToken = extractJsonPath(authRes, [["authToken"], ["auth_token"]]);
    if (!authToken) return { email: null, name: null };
    const userRes = await windsurfSeatRequest(apiServerUrl, WINDSURF_CONFIG.currentUserPath, {
      authToken,
      includeSubscription: true,
    }, signal);
    const user = userRes.user || userRes;
    return {
      email: extractJsonPath(user, [["email"]]),
      name: extractJsonPath(user, [["name"]]),
    };
  } catch { return { email: null, name: null }; }
}

// Windsurf — browser OAuth: windsurf.com/signin →
// local callback (firebase JWT) → RegisterUser → apiKey (used as credential).
const windsurf = {
  config: WINDSURF_CONFIG,
  flowType: "authorization_code",
  callbackPath: WINDSURF_CONFIG.callbackPath,
  buildAuthUrl: (config, redirectUri, state) => {
    const params = new URLSearchParams({
      response_type: "token",
      client_id: config.clientId,
      redirect_uri: redirectUri,
      state,
      prompt: "login",
      redirect_parameters_type: "query",
      workflow: "onboarding",
    });
    return `${config.authBaseUrl}${config.signInPath}?${params.toString()}`;
  },
  exchangeToken: async (config, code, redirectUri, codeVerifier, state, meta, { signal } = {}) => {
    const trimmed = String(code || "").trim();
    const looksCallback = trimmed.includes("?") || trimmed.includes("access_token=");
    if (!looksCallback) {
      // Paste-token mode: sk-ws-... apiKey OR firebase JWT (eyJ...). Strip "Bearer " if pasted.
      const clean = trimmed.replace(/^Bearer\s+/i, "");
      if (clean.startsWith("sk-ws-")) {
        return { accessToken: clean, refreshToken: null, expiresIn: null, apiServerUrl: config.defaultApiServerUrl, firebaseIdToken: null, _authMethod: "imported" };
      }
      const reg = await fetchWindsurfRegisterUser(clean, signal);
      return { accessToken: reg.apiKey, refreshToken: null, expiresIn: null, apiServerUrl: reg.apiServerUrl, firebaseIdToken: clean, _authMethod: "imported" };
    }
    const { firebaseIdToken } = parseWindsurfCallback(trimmed, state);
    const reg = await fetchWindsurfRegisterUser(firebaseIdToken, signal);
    return { accessToken: reg.apiKey, refreshToken: null, expiresIn: null, apiServerUrl: reg.apiServerUrl, firebaseIdToken, _authMethod: "oauth" };
  },
  postExchange: async (tokens, { signal } = {}) => {
    if (!tokens.firebaseIdToken) return { userInfo: { email: null, name: null } };
    const info = await fetchWindsurfUserInfo(tokens.apiServerUrl, tokens.firebaseIdToken, signal);
    return { userInfo: info };
  },
  mapTokens: (tokens, extra) => ({
    accessToken: tokens.accessToken,
    refreshToken: null,
    expiresIn: null,
    email: extra?.userInfo?.email || undefined,
    displayName: extra?.userInfo?.name || undefined,
    providerSpecificData: {
      authMethod: tokens._authMethod || "oauth",
      apiServerUrl: tokens.apiServerUrl,
      firebaseIdToken: tokens.firebaseIdToken,
    },
  }),
};

export default windsurf;
