import { NextResponse } from "next/server";
import { createProviderConnection, getProviderConnections, updateProviderConnection } from "@/models";
import { extractCodexAccountInfo } from "@/lib/oauth/providerHelpers.js";
import { readRequestJson, RequestBodyError } from "@/shared/utils/requestJson.js";
import { codexAccessExpiryMs, validToken } from "open-sse/services/tokenRefresh/grant.js";
import { parseExpiresIn, parseOAuthTimeMs } from "open-sse/services/tokenRefresh/time.js";
import { getCredentialExpiryMs, getCredentialLastRefreshMs } from "open-sse/services/oauthCredentialManager.js";

const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
class InvalidImport extends Error {}

// Reject contradictory carriers rather than combining credentials belonging to
// different logins. Error text must never include the input or a parser excerpt.
function unique(label, ...values) {
  let selected = null;
  for (const value of values) {
    if (value == null) continue;
    if (selected !== null && value !== selected) throw new InvalidImport(`Conflicting ${label}`);
    selected = value;
  }
  return selected;
}

function timestamp(value) {
  if (value == null) return null;
  const ms = parseOAuthTimeMs(value);
  if (ms === null) throw new InvalidImport("Expected a positive epoch or a timestamp with a time zone");
  return ms;
}

function normalize(raw) {
  if (!record(raw) || (raw.tokens != null && !record(raw.tokens)) ||
      (raw.providerSpecificData != null && !record(raw.providerSpecificData))) throw new InvalidImport("Invalid account record");
  if (raw.OPENAI_API_KEY || raw.apiKey || (raw.auth_mode != null && raw.auth_mode !== "chatgpt") ||
      (raw.provider != null && raw.provider !== "codex") || (raw.authType != null && raw.authType !== "oauth")) {
    throw new InvalidImport("Expected a Codex OAuth account");
  }
  if (raw.providerAccessFailure || raw.claudeAccessFailure || ["restricted", "needs_reauth"].includes(raw.testStatus)) {
    throw new InvalidImport("Restricted credentials require a new sign-in");
  }
  const nested = raw.tokens;
  const field = (camel, snake) => unique(camel, raw[camel], raw[snake], nested?.[camel], nested?.[snake]);
  const accessToken = field("accessToken", "access_token");
  const refreshToken = field("refreshToken", "refresh_token");
  const idToken = field("idToken", "id_token");
  const tokenType = field("tokenType", "token_type");
  if (!validToken(accessToken) || (refreshToken !== null && (!validToken(refreshToken) || refreshToken === accessToken)) ||
      (idToken !== null && !validToken(idToken)) || (tokenType !== null && (typeof tokenType !== "string" || !/^bearer$/i.test(tokenType)))) {
    throw new InvalidImport("Missing or invalid OAuth token");
  }
  const metadata = raw.providerSpecificData || {};
  const identity = extractCodexAccountInfo(idToken);
  const access = extractCodexAccountInfo(accessToken);
  const account = unique("Codex workspace", field("accountId", "account_id"), metadata.chatgptAccountId,
    metadata.accountId, metadata.workspaceId, identity.chatgptAccountId, access.chatgptAccountId);
  const email = unique("account email", raw.email, identity.email, access.email);
  const plan = identity.chatgptPlanType || access.chatgptPlanType || metadata.chatgptPlanType;
  if ((account !== null && !validToken(account)) || (plan != null && !validToken(plan)) ||
      (email !== null && (typeof email !== "string" || !/^[^\s@]+@[^\s@]+$/.test(email)))) {
    throw new InvalidImport("Invalid Codex account metadata");
  }
  if (nested && (!refreshToken || !account || !email)) throw new InvalidImport("Incomplete native Codex login");

  const issued = unique("last refresh", ...[raw.lastRefreshAt, raw.lastRefresh, raw.last_refresh, nested?.last_refresh,
    metadata.lastRefreshAt, metadata.last_refresh].map(timestamp));
  if (issued > Date.now()) throw new InvalidImport("Last refresh is in the future");
  const absolute = unique("access expiry", ...[raw.expiresAt, raw.expires_at, raw.expired, raw.tokenExpiresAt,
    nested?.expires_at, nested?.expiresAt].map(timestamp));
  const relative = field("expiresIn", "expires_in");
  const lifetime = parseExpiresIn(relative, issued ?? Date.now());
  if (relative !== null && lifetime === null) throw new InvalidImport("Invalid access token lifetime");
  // File modification and import time are not evidence of issuance. Only an
  // access JWT (never an ID token) may shorten the recorded access deadline.
  const end = Math.min(absolute ?? Infinity, codexAccessExpiryMs(accessToken) ?? Infinity,
    issued !== null && lifetime !== null ? issued + Math.round(lifetime * 1000) : Infinity);
  if (end <= Date.now() && !refreshToken) throw new InvalidImport("Access token expired and no refresh token was provided");
  const providerSpecificData = { ...metadata };
  for (const key of ["lastRefreshAt", "last_refresh", "accessToken", "refreshToken", "idToken"]) delete providerSpecificData[key];
  if (account) providerSpecificData.chatgptAccountId = account;
  if (plan) providerSpecificData.chatgptPlanType = plan;
  return {
    provider: "codex", authType: "oauth", accessToken, refreshToken, idToken, email, providerSpecificData,
    lastRefreshAt: issued === null ? null : new Date(issued).toISOString(),
    expiresAt: Number.isFinite(end) ? new Date(end).toISOString() : null,
    expiresIn: lifetime !== null && issued !== null && end > issued ? (end - issued) / 1000 : null,
    ...(typeof raw.name === "string" && { name: raw.name }),
    ...(typeof raw.displayName === "string" && { displayName: raw.displayName }),
    ...(Number.isSafeInteger(raw.priority) && raw.priority > 0 && { priority: raw.priority }),
    isActive: raw.isActive !== false && raw.disabled !== true, testStatus: "unknown",
  };
}

function workspaceKey(row) {
  const account = row.providerSpecificData?.chatgptAccountId;
  return account && row.email ? JSON.stringify([row.email, account]) : null;
}

async function save(item, existing, importRevision) {
  if (!existing) return createProviderConnection({ ...item, allowOverwrite: false });
  if (!existing.isActive || existing.providerAccessFailure || ["restricted", "needs_reauth"].includes(existing.testStatus)) {
    throw new InvalidImport("Account unavailable. Check the saved account before importing again.");
  }
  const changed = item.accessToken !== existing.accessToken || (item.refreshToken && item.refreshToken !== existing.refreshToken);
  const issued = getCredentialLastRefreshMs(item);
  const previous = getCredentialLastRefreshMs(existing);
  if (!changed && (issued === null || (previous !== null && previous >= issued))) return existing;
  if (changed && (!item.refreshToken || issued === null || (previous !== null && issued <= previous))) {
    throw new InvalidImport("Cannot replace the saved grant without a newer complete login");
  }
  // A file is not an account health check. Update only the credential fields
  // and keep the live route, operator settings, locks and restrictions intact.
  const deadline = Math.min(getCredentialExpiryMs(item) ?? Infinity,
    item.accessToken === existing.accessToken ? getCredentialExpiryMs(existing) ?? Infinity : Infinity);
  const patch = {
    accessToken: item.accessToken, refreshToken: item.refreshToken ?? existing.refreshToken,
    idToken: item.idToken ?? (changed ? null : existing.idToken), lastRefreshAt: item.lastRefreshAt,
    expiresAt: Number.isFinite(deadline) ? new Date(deadline).toISOString() : null, tokenExpiresAt: null,
    expiresIn: item.expiresIn !== null && deadline > issued ? (deadline - issued) / 1000 : null,
    ...(changed && { credentialEpoch: crypto.randomUUID() }),
  };
  if (item.providerSpecificData.chatgptPlanType) patch.providerSpecificData = {
    ...existing.providerSpecificData, chatgptPlanType: item.providerSpecificData.chatgptPlanType,
  };
  return updateProviderConnection(existing.id, patch, {
    expected: { connection: existing, importRevision },
    expectedValues: { email: existing.email, tokenExpiresAt: existing.tokenExpiresAt, expiresIn: existing.expiresIn,
      providerAccessFailure: existing.providerAccessFailure },
  });
}

/** POST /api/oauth/codex/bulk-import: flat exports or native auth.json records. */
export async function POST(request) {
  let body;
  try {
    body = await readRequestJson(request, 8 * 1024 * 1024);
  } catch (error) {
    if (error instanceof RequestBodyError) return NextResponse.json({ error: error.message }, { status: error.status });
    throw error;
  }
  const accounts = Array.isArray(body) ? body : record(body) ? body.accounts ?? [body] : null;
  if (!Array.isArray(accounts) || accounts.length === 0) return NextResponse.json({ error: "No accounts provided" }, { status: 400 });
  if (accounts.length > 500) return NextResponse.json({ error: "Import at most 500 accounts at a time" }, { status: 413 });

  const selection = {};
  const existing = await getProviderConnections({ provider: "codex" }, selection);
  const workspaces = new Map();
  const proofs = new Map();
  function index(row) {
    const key = workspaceKey(row);
    if (key) workspaces.set(key, row);
    if (row.refreshToken) proofs.set(row.refreshToken, row.id);
  }
  for (const row of existing) if (row.authType === "oauth") index(row);
  const results = [];
  let success = 0;
  for (let i = 0; i < accounts.length; i++) {
    if (request.signal?.aborted) return NextResponse.json({ error: "Client Closed Request" }, { status: 499 });
    try {
      const item = normalize(accounts[i]);
      const previous = workspaces.get(workspaceKey(item));
      const owner = item.refreshToken && proofs.get(item.refreshToken);
      if (owner && owner !== previous?.id) throw new InvalidImport("Refresh proof already belongs to another account");
      const saved = await save(item, previous, selection.importRevision);
      if (!saved) throw new InvalidImport("Saved account changed during import");
      index(saved);
      results.push({ index: i, ok: true, id: saved.id });
      success++;
    } catch (error) {
      results.push({ index: i, ok: false, error: error instanceof InvalidImport ? error.message : "Could not save this account" });
    }
  }
  return NextResponse.json({ success, failed: accounts.length - success, results });
}
