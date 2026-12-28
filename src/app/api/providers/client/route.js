import { NextResponse } from "next/server";
import { getProviderConnections } from "@/lib/localDb";
import { backfillCodexEmails } from "@/lib/oauth/providers";
import { USAGE_APIKEY_PROVIDERS, USAGE_SUPPORTED_PROVIDERS } from "@/shared/constants/providers";
import { hasValidCliToken, isAuthenticated } from "@/dashboardGuard";
import { getConnectionHoldStatus } from "@/shared/utils/connectionStatus.js";
import { sanitizeProxyUrl } from "@/shared/utils/sanitizeProviderResponse.js";
import { redactClientDiagnostic } from "open-sse/utils/clientErrors.js";
import { redactCredentialSecrets } from "open-sse/utils/credentialRedaction.js";
import { formatLogValue, isSensitiveLogKey } from "open-sse/utils/logSanitizer.js";
import { normalizeProviderNodeBaseUrl } from "open-sse/utils/providerNodeUrl.js";

const headers = { "Cache-Control": "private, no-store" };
const json = (body, status = 200) => NextResponse.json(body, { status, headers });

const TEXT_FIELDS = ["name", "email", "displayName", "defaultModel", "testStatus"];
const NUMBER_FIELDS = ["priority", "globalPriority", "consecutiveUseCount", "errorCode"];
const TIME_FIELDS = ["pausedUntil", "lastErrorAt", "expiresAt", "lastUsedAt", "createdAt", "updatedAt"];
const PROFILE_FIELDS = [
  "deployment", "apiVersion", "region", "connectionNoProxy",
  "githubLogin", "githubName", "githubEmail", "username", "firstName", "lastName",
  "authMethod", "authKind", "profileArn",
];
const PROFILE_IDS = ["accountId", "projectId", "proxyPoolId", "githubUserId"];
const ENDPOINTS = ["baseUrl", "azureEndpoint", "resourceUrl"];
const MAX_TEXT_LENGTH = 4096;

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 500;

function maskName(name) {
  if (typeof name !== "string" || name.length <= 16) return name;
  if (/[a-zA-Z0-9_-]{32,}/.test(name)) return `${name.slice(0, 8)}***`;
  return name;
}

// A provider can echo an opaque bearer as a profile identifier or diagnostic.
// Such a value has no reliable prefix for a generic text redactor to recognize.
function containsCredential(value, credentials) {
  for (const secret of credentials) {
    if (typeof secret === "string" && secret && value.includes(secret)) return true;
  }
  return false;
}

// Account labels can legitimately be emails. Keep them distinct from diagnostics,
// but never treat credentials, a URL or a nested provider payload as a label.
function publicText(value, credentials) {
  return typeof value === "string" && value.length <= MAX_TEXT_LENGTH &&
    !/[\p{Cc}]|:\/\/|:\S+@/u.test(value) && !containsCredential(value, credentials) &&
    (/[=:\s]/.test(value) ? formatLogValue(value) : redactCredentialSecrets(value)) === value;
}

function publicTime(value) {
  if (value === null || Number.isFinite(value)) return true;
  if (typeof value !== "string" || value.length > 64) return false;
  return /^\d+(?:\.\d+)?$/.test(value) || (/^\d{4}-\d\d-\d\d[\dTtZz :.+-]*$/.test(value) && Number.isFinite(Date.parse(value)));
}

function publicProxy(value, credentials) {
  if (typeof value !== "string" || value.length > MAX_TEXT_LENGTH) return undefined;
  const display = sanitizeProxyUrl(value);
  if (containsCredential(display, credentials) || redactCredentialSecrets(display) !== display) return undefined;
  // Omit rather than further rewriting a display value that PUT cannot match.
  const query = display.indexOf("?");
  if (query >= 0) {
    for (const [key, param] of new URLSearchParams(display.slice(query + 1))) {
      if (isSensitiveLogKey(key) || /^(code|state)$/i.test(key) || !publicText(param, credentials)) return undefined;
    }
  }
  return display;
}

function projectProfile(data, credentials) {
  const profile = {};
  for (const key of PROFILE_FIELDS) {
    if (data[key] === null || publicText(data[key], credentials)) profile[key] = data[key];
  }
  for (const key of PROFILE_IDS) {
    if (data[key] === null || Number.isSafeInteger(data[key]) || publicText(data[key], credentials)) profile[key] = data[key];
  }
  for (const key of ENDPOINTS) {
    const value = data[key];
    // Only the proxy has a matching redacted-echo rule on PUT. Omit unsafe
    // endpoints instead of giving the editor a replacement for the stored URL.
    if (value === null || value === "" || (typeof value === "string" && value.length <= MAX_TEXT_LENGTH &&
        normalizeProviderNodeBaseUrl(value) && !containsCredential(value, credentials) && redactCredentialSecrets(value) === value)) {
      profile[key] = value;
    }
  }
  if (typeof data.connectionProxyEnabled === "boolean") profile.connectionProxyEnabled = data.connectionProxyEnabled;
  const proxy = data.connectionProxyUrl;
  if (proxy !== undefined) profile.connectionProxyUrl = proxy === null ? null : publicProxy(proxy, credentials);
  return profile;
}

function sanitize(c) {
  const safe = { id: c.id, provider: c.provider, authType: c.authType };
  const data = c.providerSpecificData;
  const credentials = [c.apiKey, c.accessToken, c.refreshToken, c.idToken, data?.copilotToken, data?.clientSecret, data?.providerSeed];
  for (const key of TEXT_FIELDS) {
    if (c[key] === null || publicText(c[key], credentials)) safe[key] = c[key];
  }
  if (safe.name) safe.name = maskName(safe.name);
  for (const key of NUMBER_FIELDS) {
    if (c[key] === null || Number.isFinite(c[key])) safe[key] = c[key];
  }
  for (const key of TIME_FIELDS) {
    if (publicTime(c[key])) safe[key] = c[key];
  }
  if (typeof c.isActive === "boolean") safe.isActive = c.isActive;
  if (c.quotaCaps === null) safe.quotaCaps = null;
  else if (c.quotaCaps && typeof c.quotaCaps === "object" && !Array.isArray(c.quotaCaps)) {
    if (c.provider === "claude" && c.authType === "oauth" && c.quotaCaps.requireExtraUsageOff === true) {
      safe.quotaCaps = { requireExtraUsageOff: true };
    }
    for (const window of ["session", "weekly"]) {
      const cap = c.quotaCaps[window];
      if (Number.isFinite(cap) && cap > 0 && cap <= 100) (safe.quotaCaps ??= {})[window] = cap;
    }
  }
  const hold = getConnectionHoldStatus(c);
  if (hold) safe.testStatus = hold;
  else if (typeof c.lastError === "string") {
    const message = redactClientDiagnostic(formatLogValue(c.lastError));
    if (!containsCredential(message, credentials)) safe.lastError = message;
  } else if (c.lastError === null) safe.lastError = null;
  if (data && typeof data === "object" && !Array.isArray(data)) safe.providerSpecificData = projectProfile(data, credentials);
  return safe;
}

function isUsageEligible(connection) {
  const id = connection?.id;
  return typeof id === "string" && id.length <= MAX_TEXT_LENGTH && /^[\w.:-]+$/.test(id) &&
    id !== "." && id !== ".." && redactCredentialSecrets(id) === id &&
    USAGE_SUPPORTED_PROVIDERS.includes(connection.provider) && (
      connection.authType === "oauth" ||
      ((connection.authType === "apikey" || connection.authType === "api_key") && USAGE_APIKEY_PROVIDERS.includes(connection.provider))
    );
}

function parsePositiveInt(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function sortConnections(connections, sort) {
  const list = [...connections];

  if (sort === "provider") {
    return list.sort((a, b) => {
      const orderA = USAGE_SUPPORTED_PROVIDERS.indexOf(a.provider);
      const orderB = USAGE_SUPPORTED_PROVIDERS.indexOf(b.provider);
      if (orderA !== orderB) return orderA - orderB;
      return a.provider.localeCompare(b.provider);
    });
  }

  return list.sort((a, b) => {
    const priorityA = Number.isFinite(a.priority) ? a.priority : Number.MAX_SAFE_INTEGER;
    const priorityB = Number.isFinite(b.priority) ? b.priority : Number.MAX_SAFE_INTEGER;
    if (priorityA !== priorityB) return priorityA - priorityB;
    return (a.provider || "").localeCompare(b.provider || "");
  });
}

export async function GET(request) {
  try {
    if (!(await hasValidCliToken(request) || await isAuthenticated(request))) {
      return json({ error: "Unauthorized" }, 401);
    }
    await backfillCodexEmails();

    const { searchParams } = new URL(request.url);
    const provider = searchParams.get("provider") || "all";
    const accountStatus = searchParams.get("accountStatus") || "all";
    const sort = searchParams.get("sort") || "priority";
    const page = parsePositiveInt(searchParams.get("page"), 1);
    const pageSize = Math.min(parsePositiveInt(searchParams.get("pageSize"), DEFAULT_PAGE_SIZE), MAX_PAGE_SIZE);

    const allConnections = await getProviderConnections();
    const eligibleConnections = allConnections.filter(isUsageEligible);
    const providerOptions = Array.from(new Set(eligibleConnections.map((conn) => conn.provider))).sort();

    const providerFilteredConnections = eligibleConnections.filter((conn) => (
      provider === "all" || conn.provider === provider
    ));

    const accountFilteredConnections = providerFilteredConnections.filter((conn) => {
      if (accountStatus === "active") return conn.isActive ?? true;
      if (accountStatus === "inactive") return !(conn.isActive ?? true);
      return true;
    });

    const sortedConnections = sortConnections(accountFilteredConnections, sort);
    const total = sortedConnections.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const currentPage = Math.min(page, totalPages);
    const offset = (currentPage - 1) * pageSize;
    const pageConnections = sortedConnections.slice(offset, offset + pageSize).map(sanitize);

    return json({
      connections: pageConnections,
      providerOptions,
      pagination: {
        page: currentPage,
        pageSize,
        total,
        totalPages,
      },
      totals: {
        eligibleConnections: eligibleConnections.length,
        providerFilteredConnections: providerFilteredConnections.length,
      },
    });
  } catch {
    return json({ error: "Failed to fetch providers" }, 500);
  }
}
