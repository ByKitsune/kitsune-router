import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { getSettings, validateApiKey } from "@/lib/localDb";
import { getConsistentMachineId } from "@/shared/utils/machineId";
import { verifyDashboardAuthToken } from "@/lib/auth/dashboardSession";
import { hasTrustedPeerHeaders } from "@/lib/auth/trustedPeer";
import { buildErrorBody } from "open-sse/utils/error.js";

const CLI_TOKEN_HEADER = "x-kitsune-router-cli-token";
const CLI_TOKEN_SALT = "zen-cli-auth";

let cachedCliToken = null;
async function getCliToken() {
  if (!cachedCliToken) cachedCliToken = await getConsistentMachineId(CLI_TOKEN_SALT);
  return cachedCliToken;
}

export async function hasValidCliToken(request) {
  const token = request.headers.get(CLI_TOKEN_HEADER);
  if (!token) return false;
  try {
    const expected = await getCliToken();
    if (!expected) return false;
    const suppliedBytes = Buffer.from(token);
    const expectedBytes = Buffer.from(expected);
    return suppliedBytes.length === expectedBytes.length && timingSafeEqual(suppliedBytes, expectedBytes);
  } catch { return false; }
}

// Public API endpoints outside of the inference and dashboard auth flows.
const PUBLIC_API_PATHS = new Set([
  "/api/health",
  "/api/init",
  "/api/locale",
  "/api/version",
]);

const PUBLIC_DASHBOARD_AUTH_PATHS = new Set([
  "/api/auth/login",
  "/api/auth/logout",
  "/api/auth/status",
  "/api/auth/oidc/callback",
  "/api/auth/oidc/start",
  "/api/auth/saml/acs",
  "/api/auth/saml/metadata",
  "/api/auth/saml/start",
  "/api/settings/require-login",
]);

// Public top-level prefixes (LLM API endpoints with their own API key auth).
const PUBLIC_PREFIXES = ["/v1", "/v1beta", "/api/v1", "/api/v1beta", "/codex", "/responses"];

// Always require JWT token regardless of requireLogin setting
const ALWAYS_PROTECTED = [
  "/api/shutdown",
  "/api/settings/database",
  "/api/version/shutdown",
  "/api/version/update",
  "/api/oauth/cursor/auto-import",
  "/api/oauth/kiro/auto-import",
  "/api/oauth/zed/auto-import",
];

// Routes that spawn child processes or read host secrets — restrict to localhost.
const LOCAL_ONLY_PATHS = [
  "/api/cli-tools/cowork-settings",
  "/api/cli-tools/antigravity-mitm",
  "/api/mcp",
  "/api/tunnel/tailscale-install",
  "/api/tunnel/tailscale-enable",
  "/api/tunnel/tailscale-disable",
  "/api/tunnel/tailscale-check",
  "/api/tunnel/enable",
  "/api/tunnel/disable",
  "/api/oauth/cursor/auto-import",
  "/api/oauth/kiro/auto-import",
  "/api/oauth/zed/auto-import",
  "/api/auth/reset-password",
  "/api/headroom/start",
  "/api/headroom/restart",
  "/api/headroom/stop",
  "/api/headroom/extras",
  "/api/headroom/proxy",
  "/api/pxpipe/install",
  "/api/pxpipe/health",
  "/api/pxpipe/logs",
  "/api/pxpipe/start",
  "/api/pxpipe/restart",
  "/api/pxpipe/stop",
];

function isLocalOnlyRoute(pathname) {
  return LOCAL_ONLY_PATHS.some((p) => {
    const base = p.replace(/\/+$/, "");
    return pathname === base || pathname.startsWith(`${base}/`);
  });
}

function isAlwaysProtected(pathname) {
  return ALWAYS_PROTECTED.some((p) => {
    const base = p.replace(/\/+$/, "");
    return pathname === base || pathname.startsWith(`${base}/`);
  });
}

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

// Accepts a Host header, a URL hostname or a raw socket address. Splitting on the first
// colon only works for IPv4 and would reduce every IPv6 form to "", so a dual-stack
// listener handing back ::ffff:127.0.0.1 would not read as loopback.
function isLoopbackHostname(h) {
  if (!h) return false;
  let name = String(h).trim().toLowerCase();
  if (name.startsWith("[")) {
    const end = name.indexOf("]");
    if (end === -1) return false;
    name = name.slice(1, end);
  } else if (name.indexOf(":") !== -1 && name.indexOf(":") === name.lastIndexOf(":")) {
    name = name.slice(0, name.indexOf(":"));
  }
  if (name.startsWith("::ffff:")) name = name.slice(7);
  return LOOPBACK_HOSTS.has(name);
}

export function isLocalRequest(request) {
  // Stamped by custom-server.js when forwarding headers exist: request came through
  // a reverse proxy, so the loopback socket is the proxy hop, not the end-user.
  if (request.headers.get("x-kitsune-router-via-proxy")) return false;
  // Only trust peer IP when custom-server.js has validated it via peer token.
  if (!hasTrustedPeerHeaders(request)) return false;
  if (!isLoopbackHostname(request.headers.get("x-kitsune-router-real-ip"))) return false;
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      if (!isLoopbackHostname(new URL(origin).hostname)) return false;
    } catch { return false; }
  }
  return true;
}

export function isDashboardLocalRequest(request) {
  // Peer proof is mandatory. A loopback Host additionally prevents browser
  // requests through a remotely controlled DNS name from skipping login.
  return Boolean(request?.headers?.get &&
    isLocalRequest(request) && isLoopbackHostname(request.headers.get("host")));
}

export function requiresDashboardLogin(request, settings) {
  return settings?.requireLogin !== false || !isDashboardLocalRequest(request);
}

export function isDashboardTunnelBlocked(request, settings) {
  if (!settings || settings.tunnelDashboardAccess === true) return false;
  const hostOf = value => {
    try { return new URL(value).hostname.replace(/\.$/, ""); }
    catch { return ""; }
  };
  const tunnels = [settings.tunnelUrl, settings.tailscaleUrl].filter(Boolean).map(hostOf).filter(Boolean);
  if (!tunnels.length) return false;
  const incoming = [request.headers.get("host"), ...(request.headers.get("x-forwarded-host") || "").split(",")];
  return incoming.some(value => {
    return value && tunnels.includes(hostOf(`http://${value.trim()}`));
  });
}

function isPublicLlmApi(pathname) {
  return PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

function extractApiKey(request) {
  const authHeader = request.headers.get("Authorization");
  if (authHeader?.startsWith("Bearer ")) return authHeader.slice(7);
  const apiKeyHeader = request.headers.get("x-api-key");
  if (apiKeyHeader) return apiKeyHeader;
  const googleApiKeyHeader = request.headers.get("x-goog-api-key");
  if (googleApiKeyHeader) return googleApiKeyHeader;
  return request.nextUrl.searchParams?.get("key") || null;
}

async function hasValidApiKey(request) {
  const apiKey = extractApiKey(request);
  if (!apiKey) return false;
  return await validateApiKey(apiKey);
}

async function canAccessPublicLlmApi(request) {
  if (isLocalRequest(request)) return true;
  if (await hasValidCliToken(request)) return true;
  return await hasValidApiKey(request);
}

export async function canAccessLocalOnlyRoute(request) {
  if (!request?.headers?.get) return false;
  if (await hasValidCliToken(request)) return true;
  // Browser on host: loopback Host + Origin (blocks tunnel/CSRF) + auth (JWT or requireLogin=false)
  if (isLocalRequest(request) && await isAuthenticated(request)) return true;
  return false;
}

export async function hasValidToken(request) {
  // Fail-closed: a request without a cookie jar (non-NextRequest adapter) is
  // unauthenticated, not a crash.
  const token = request?.cookies?.get?.("auth_token")?.value;
  return await verifyDashboardAuthToken(token);
}

// Read settings directly from DB to avoid self-fetch deadlock in proxy
async function loadSettings() {
  try {
    return await getSettings();
  } catch {
    return null;
  }
}

export async function isAuthenticated(request, settings) {
  if (await hasValidToken(request)) return true;
  if (!isDashboardLocalRequest(request)) return false;
  const current = settings === undefined ? await loadSettings() : settings;
  return current?.requireLogin === false;
}

export const __test__ = {
  isLocalRequest,
  isPublicLlmApi,
  extractApiKey,
  canAccessPublicLlmApi,
  canAccessLocalOnlyRoute,
  isLocalOnlyRoute,
  isAlwaysProtected,
};

export async function proxy(request) {
  const pathname = request.nextUrl.pathname.replace(/\/+$/, "") || "/";
  // Sidebar visibility is not authorization. The live diagnostic can use
  // saved credentials, whereas console-logs is a separate dashboard feature.
  if (process.env.ENABLE_TRANSLATOR !== "true"
      && (pathname === "/dashboard/translator" || pathname === "/api/translator/translate" || pathname === "/api/translator/send")) {
    return NextResponse.json({ error: "Not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const isDashboardPage = pathname === "/dashboard" || pathname.startsWith("/dashboard/");
  const isDashboardApi = pathname.startsWith("/api/") &&
    !PUBLIC_API_PATHS.has(pathname) && !isPublicLlmApi(pathname);
  const settings = isDashboardPage || isDashboardApi ? await loadSettings() : null;

  if ((isDashboardPage || isDashboardApi) && isDashboardTunnelBlocked(request, settings)) {
    if (isDashboardPage) return NextResponse.redirect(new URL("/login", request.url));
    return NextResponse.json({ error: "Dashboard access via tunnel is disabled" }, { status: 403 });
  }

  // Local-only gate for spawn-capable / host-secret routes.
  if (isLocalOnlyRoute(pathname)) {
    if (!(await canAccessLocalOnlyRoute(request))) {
      return NextResponse.json({ error: "Local only: CLI token required" }, { status: 403 });
    }
  }

  // Always protected - require valid JWT or local CLI token (machineId-based)
  // Database import/export is dual-auth: require BOTH JWT AND API key/CLI token
  if (isAlwaysProtected(pathname)) {
    if (pathname === "/api/settings/database" || pathname.startsWith("/api/settings/database/")) {
      const hasJwt = await hasValidToken(request);
      const hasCli = await hasValidCliToken(request);
      const hasApi = hasCli || (await hasValidApiKey(request));
      if (hasJwt && hasApi) return NextResponse.next();
      return NextResponse.json({ error: "Unauthorized: dual authentication required" }, { status: 401 });
    }
    if (await hasValidCliToken(request) || await hasValidToken(request))
      return NextResponse.next();
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  if (isPublicLlmApi(pathname)) {
    // A CORS preflight carries no credentials and performs no action, so it must
    // reach the route's OPTIONS handler (which answers with the CORS headers)
    // instead of being rejected here — otherwise browsers can never complete a
    // cross-origin request that sends an Authorization header.
    if (request.method === "OPTIONS") return NextResponse.next();
    if (await canAccessPublicLlmApi(request)) return NextResponse.next();
    const body = buildErrorBody(401, "API key required for remote API access");
    if (/^\/(?:api\/)?v1beta(?:\/|$)/.test(pathname)) {
      const { message, request_id } = body.error;
      body.error = { code: 401, status: "UNAUTHENTICATED", message, request_id };
    }
    return NextResponse.json(body, { status: 401, headers: { "x-request-id": body.error.request_id } });
  }

  // Deny-by-default for /api/* — public allow-list bypasses, everything else requires auth.
  if (pathname.startsWith("/api/")) {
    if (PUBLIC_API_PATHS.has(pathname) || PUBLIC_DASHBOARD_AUTH_PATHS.has(pathname))
      return NextResponse.next();
    if (await hasValidCliToken(request) || await isAuthenticated(request, settings))
      return NextResponse.next();
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Protect all dashboard routes
  if (isDashboardPage) {
    if (await isAuthenticated(request, settings)) return NextResponse.next();
    return NextResponse.redirect(new URL("/login", request.url));
  }

  // Redirect / to /dashboard if logged in, or /dashboard if it's the root
  if (pathname === "/") {
    return NextResponse.redirect(new URL("/dashboard", request.url));
  }

  return NextResponse.next();
}
