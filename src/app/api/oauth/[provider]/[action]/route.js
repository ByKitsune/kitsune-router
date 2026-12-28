import { NextResponse } from "next/server";
import { hasValidCliToken, isAuthenticated, isLocalRequest } from "@/dashboardGuard";
import { getProvider, generateAuthData, exchangeTokens, requestDeviceCode, pollForToken } from "@/lib/oauth/providers";
import { createProviderConnection } from "@/models";
import {
  beginOAuthLogin, finishOAuthLogin, cancelOAuthLogin, readOAuthStatus,
  defaultOAuthRedirect, validRedirect, saveOAuthCredentials, OAuthInputError, oauthFailure,
} from "@/lib/oauth/utils/server";
import { cancelGoogleSignIn, pendingGoogleSignIn } from "@/lib/oauth/utils/googlePkce.js";
import { detectIdeInstalled } from "@/lib/oauth/utils/ideDetect";
import { decodeJwtPayload, extractCodexAccountInfo } from "@/lib/oauth/providerHelpers.js";
import { gitlabBaseUrl } from "@/lib/oauth/providers/gitlab.js";
import { googleOAuthProfile } from "open-sse/config/googleOAuth.js";
import { readModelCatalogResponse } from "open-sse/utils/modelCatalog.js";
import { googleOAuthRiskAccepted, officialAgentResponse } from "open-sse/services/antigravityAccess.js";

const json = (data, status = 200) => NextResponse.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
const invalid = (error = "Invalid OAuth request") => json({ error }, 400);
const string = value => typeof value === "string" && value.length > 0 && value.length <= 32768;
const object = value => !!value && typeof value === "object" && !Array.isArray(value);
const jwt = value => typeof value === "string" && /^eyJ[\w-]+\.[\w-]+\.[\w-]+$/.test(value);
const noDeviceChallenge = new Set(["github", "kiro", "kimi", "kimi-coding", "kilocode", "codebuddy-cn", "codebuddy-intl", "qoder", "grok-cli"]);
const deviceErrors = new Set(["authorization_pending", "slow_down", "access_denied", "expired_token", "invalid_grant", "invalid_client", "invalid_request"]);
// Reconnection is resolved by the saved provider identity in the transaction.
// Never silently accept a target that this API cannot guarantee to update.
const targetFields = new Set(["connectionId", "connection_id", "authId", "auth_id", "targetAuthId", "target_auth_id", "authIndex", "auth_index", "name", "replace"]);

function failure(error) {
  const safe = oauthFailure(error);
  return json({ error: safe.message, code: safe.code }, safe.status);
}

function gitlabMeta({ baseUrl, clientId, clientSecret }, local) {
  if (!string(clientId) || (clientSecret != null && typeof clientSecret !== "string")) throw new OAuthInputError("Invalid GitLab client details");
  try {
    return { baseUrl: gitlabBaseUrl(baseUrl ?? getProvider("gitlab").config.defaultBaseUrl, local), clientId, clientSecret };
  } catch {
    throw new OAuthInputError("Invalid GitLab server URL");
  }
}

export async function GET(request, { params }) {
  try {
    const { provider: requestedProvider, action } = await params;
    const google = googleOAuthProfile(requestedProvider);
    const provider = google || requestedProvider;
    if (google && action === "risk-status") return json({ provider, enabled: googleOAuthRiskAccepted(provider) });
    if (google && !googleOAuthRiskAccepted(provider)) return officialAgentResponse();
    const { searchParams } = new URL(request.url);
    const seen = new Set();
    for (const key of searchParams.keys()) {
      if (seen.has(key) || targetFields.has(key) || ["clientSecret", "client_secret", "code", "code_verifier", "codeVerifier", "state", "token", "access_token"].includes(key)) {
        return invalid("Unexpected or repeated OAuth parameter");
      }
      seen.add(key);
    }
    request.signal.throwIfAborted();
    if (action === "authorize") {
      const redirectUri = searchParams.get("redirect_uri") ?? defaultOAuthRedirect(provider);
      if (!validRedirect(redirectUri)) return invalid("Invalid callback address");
      const meta = provider === "gitlab" ? gitlabMeta({ baseUrl: searchParams.get("baseUrl"), clientId: searchParams.get("clientId") }, isLocalRequest(request)) : undefined;
      if (google) {
        const data = await generateAuthData(provider, redirectUri);
        if (request.signal.aborted) cancelGoogleSignIn(getProvider(provider).config, redirectUri, data.codeVerifier, data.state);
        request.signal.throwIfAborted();
        return json(data);
      }
      return json(await beginOAuthLogin(provider, redirectUri, meta, request.signal));
    }
    if (action === "ide-status") {
      if (provider !== "trae" && provider !== "windsurf") return invalid("This provider has no IDE status");
      return json(await detectIdeInstalled(provider));
    }
    if (action === "device-code") {
      if (getProvider(provider).flowType !== "device_code") return invalid("Provider does not support device code flow");
      const authData = await generateAuthData(provider, null);
      const options = provider === "kiro" ? {
        startUrl: searchParams.get("start_url"), region: searchParams.get("region"), authMethod: searchParams.get("auth_method"),
      } : undefined;
      request.signal.throwIfAborted();
      const data = await requestDeviceCode(provider, noDeviceChallenge.has(provider) ? undefined : authData.codeChallenge, options);
      if (!string(data?.device_code) || data.error) throw new OAuthInputError("Provider did not return a device code", 502);
      return json({ ...data, codeVerifier: data.codeVerifier || authData.codeVerifier });
    }
    return invalid("Unknown OAuth action");
  } catch (error) {
    return failure(error);
  }
}

// The only supported direct token imports on this route. They never consume
// callback fields, and a JWT-shaped code cannot select another provider's path.
async function importToken(provider, code, signal) {
  if (!string(code)) return invalid("Invalid token");
  if (provider === "codex") {
    if (!jwt(code)) return invalid("Invalid Codex token");
    const payload = decodeJwtPayload(code);
    if (!object(payload) || (payload.exp !== undefined && (!Number.isFinite(payload.exp) || payload.exp * 1000 <= Date.now()))) return invalid("Invalid or expired Codex token");
    const { email, chatgptAccountId, chatgptPlanType } = extractCodexAccountInfo(code);
    if ([email, chatgptAccountId, chatgptPlanType].some(value => value != null && !string(value))) return invalid("Invalid Codex token metadata");
    const connection = await createProviderConnection({
      provider, authType: "access_token", accessToken: code, email: email || null,
      providerSpecificData: { authMethod: "access_token", chatgptAccountId, chatgptPlanType }, testStatus: "active",
    });
    return json({ success: true, connection: { id: connection.id, provider } });
  }
  const token = code.trim().replace(provider === "trae" ? /^(?:Cloud-IDE-JWT|Bearer)\s+/i : /^Bearer\s+/i, "");
  if (!["trae", "windsurf"].includes(provider) || (!jwt(token) && !(provider === "windsurf" && /^sk-ws-[\w.-]+$/.test(token)))) {
    return invalid("Invalid provider token");
  }
  const tokens = await exchangeTokens(provider, token, null, null, null, null, { signal });
  return json({ success: true, connection: await saveOAuthCredentials(provider, tokens, signal) });
}

export async function POST(request, { params }) {
  try {
    const { provider: requestedProvider, action } = await params;
    const google = googleOAuthProfile(requestedProvider);
    const provider = google || requestedProvider;
    if (google && !googleOAuthRiskAccepted(provider)) return officialAgentResponse();
    // Keep all proofs in the POST body. No query/body precedence or aliases.
    if (new URL(request.url).search) return invalid("OAuth parameters belong in the request body");
    const { signal } = request;
    signal.throwIfAborted();
    const site = request.headers.get("sec-fetch-site");
    if (site && site !== "same-origin" && site !== "none") return json({ error: "Cross-origin sign-in request rejected" }, 403);
    const body = await readModelCatalogResponse(request, signal, { remaining: 128 * 1024 }).catch(() => null);
    if (!object(body)) return invalid("Invalid or empty request body");
    signal.throwIfAborted();
    const { state, code, callbackUrl, codeVerifier, redirectUri } = body;
    const fields = Object.keys(body);
    if (fields.some(key => targetFields.has(key)) ||
        body.provider !== undefined || body.redirect_uri !== undefined || body.code_verifier !== undefined ||
        body.callback_url !== undefined || body.error !== undefined || body.token !== undefined ||
        body.access_token !== undefined || body.error_description !== undefined) return invalid();
    if (action === "start-proxy") {
      // Bind, authorize and register as a single operation. The client never
      // has to claim an unowned listener or place a verifier in a query.
      if (fields.length) return invalid();
      // A hosted browser's loopback is not the gateway. Use the same native
      // redirect and paste flow without reserving a port on the wrong host.
      if ((provider === "zed" || provider === "codex") && request.headers.has("origin") && !isLocalRequest(request)) {
        return json(await beginOAuthLogin(provider, defaultOAuthRedirect(provider), undefined, signal));
      }
      return json(await beginOAuthLogin(provider, null, undefined, signal, true));
    }
    if (action === "poll-status" || action === "stop-proxy") {
      if (!string(state)) return invalid("Missing login state");
      if (action === "poll-status") {
        // Existing dashboards poll with state alone. Recovering a lost save
        // response additionally requires management access and the original
        // proof, never a code/ID supplied by a callback or a query parameter.
        if (fields.length === 1) return json(readOAuthStatus(provider, state));
        if (fields.length !== 3 || !string(codeVerifier) || !validRedirect(redirectUri)) return invalid();
        if (!(await hasValidCliToken(request) || await isAuthenticated(request))) return json({ error: "Unauthorized" }, 401);
        signal.throwIfAborted();
        if (google && pendingGoogleSignIn(getProvider(provider).config, redirectUri, codeVerifier, state)) return json({ status: "pending" });
        return json(readOAuthStatus(provider, state, body));
      }
      const pending = google && cancelGoogleSignIn(getProvider(provider).config, redirectUri, codeVerifier, state);
      const proof = google || codeVerifier !== undefined || redirectUri !== undefined ? body : undefined;
      const success = cancelOAuthLogin(provider, state, proof);
      return json({ success: success || !!pending });
    }
    if (action === "manual-code") {
      if (provider !== "xai" || !string(state) || !string(code) || callbackUrl !== undefined) return invalid();
      const connection = await finishOAuthLogin(provider, body, { signal, manualCode: true });
      return json({ success: true, connection });
    }
    if (action === "exchange") {
      if (!google && fields.length === 1 && code !== undefined) return await importToken(provider, code, signal);
      if (!string(state) || !string(codeVerifier) || !validRedirect(redirectUri) ||
          (code !== undefined && !string(code)) || (callbackUrl !== undefined && !string(callbackUrl))) return invalid();
      const local = provider === "gitlab" && isLocalRequest(request);
      if (provider === "gitlab") {
        if (!object(body.meta)) return invalid();
        body.meta = gitlabMeta(body.meta, local);
      } else if (body.meta !== undefined) return invalid();
      const connection = await finishOAuthLogin(provider, body, { signal, local, googleConfig: google ? getProvider(provider).config : undefined });
      return json({ success: true, connection });
    }
    if (action === "poll") {
      const { deviceCode, extraData } = body;
      if (!string(deviceCode) || (extraData != null && !object(extraData)) || (codeVerifier != null && !string(codeVerifier))) return invalid();
      if (getProvider(provider).flowType !== "device_code") return invalid();
      const requiresVerifier = provider === "qoder" || provider === "grok-cli" || !noDeviceChallenge.has(provider);
      if (requiresVerifier && !codeVerifier) return invalid("Missing code verifier");
      const result = await pollForToken(provider, deviceCode, requiresVerifier ? codeVerifier : null, extraData, signal);
      signal.throwIfAborted();
      if (result.success) {
        const id = provider === "kimi-coding" ? "kimi" : provider;
        return json({ success: true, connection: await saveOAuthCredentials(id, result.tokens, signal) });
      }
      const error = deviceErrors.has(result.error) ? result.error : "authorization_failed";
      return json({ success: false, error, pending: error === "authorization_pending" || error === "slow_down" });
    }
    return invalid("Unknown OAuth action");
  } catch (error) {
    return failure(error);
  }
}
