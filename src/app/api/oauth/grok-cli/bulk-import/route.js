import { NextResponse } from "next/server";
import { createProviderConnection, getProviderConnections, updateProviderConnection } from "@/models";
import { decodeJwtPayload, decodeXaiIdTokenEmail, extractEmailFromAccessToken } from "@/lib/oauth/providerHelpers.js";
import { grokCliExpiry } from "@/lib/oauth/providers/grok-cli.js";
import { readRequestJson, RequestBodyError } from "@/shared/utils/requestJson.js";
import { validToken } from "open-sse/services/tokenRefresh/grant.js";
import { parseOAuthTimeMs } from "open-sse/services/tokenRefresh/time.js";
import { getCredentialExpiryMs } from "open-sse/services/oauthCredentialManager.js";

class InvalidImport extends Error {}
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const json = (body, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

function unique(...values) {
  let selected = null;
  for (const value of values) {
    if (value == null) continue;
    if (selected !== null && selected !== value) throw new InvalidImport("Conflicting account fields");
    selected = value;
  }
  return selected;
}

function timestamp(value) {
  if (value == null) return null;
  const time = parseOAuthTimeMs(value);
  if (time === null) throw new InvalidImport("Expected a positive epoch or a timestamp with a time zone");
  return time;
}

function deadline(...values) {
  const end = unique(...values.map(timestamp));
  return end === null ? null : new Date(end).toISOString();
}

function normalize(raw, now) {
  if (!record(raw) || (raw.providerSpecificData != null && !record(raw.providerSpecificData)) ||
      (raw.provider != null && raw.provider !== "grok-cli") || (raw.authType != null && raw.authType !== "oauth")) {
    throw new InvalidImport("Expected a Grok CLI OAuth account");
  }
  if (raw.providerAccessFailure || raw.claudeAccessFailure || ["restricted", "needs_reauth"].includes(raw.testStatus)) {
    throw new InvalidImport("Restricted credentials require a new sign-in");
  }
  const metadata = raw.providerSpecificData || {};
  const accessToken = unique(raw.accessToken, raw.access_token);
  const refreshToken = unique(raw.refreshToken, raw.refresh_token);
  const idToken = unique(raw.idToken, raw.id_token, metadata.idToken);
  const type = unique(raw.tokenType, raw.token_type);
  if (!validToken(accessToken) || (refreshToken !== null && (!validToken(refreshToken) || accessToken === refreshToken)) ||
      (idToken !== null && !validToken(idToken)) || (type !== null && (typeof type !== "string" || !/^bearer$/i.test(type)))) {
    throw new InvalidImport("Missing or invalid OAuth token");
  }
  const email = unique(raw.email, metadata.email) ?? decodeXaiIdTokenEmail(idToken) ?? extractEmailFromAccessToken(accessToken) ?? null;
  if ((email !== null && !validToken(email)) || (metadata.userId != null && !validToken(metadata.userId))) {
    throw new InvalidImport("Invalid Grok CLI account metadata");
  }
  const issued = unique(...[raw.lastRefreshAt, raw.last_refresh, raw.lastRefresh, raw.issued_at, metadata.lastRefreshAt, metadata.last_refresh].map(timestamp));
  if (issued > now) throw new InvalidImport("Last refresh is in the future");
  // A relative lifetime in an exported file belongs to the original grant.
  // A JWT may shorten that bound, but is not a verified refresh timestamp.
  const iat = decodeJwtPayload(accessToken)?.iat;
  const issuedBound = Number.isFinite(iat) && iat > 0 && iat * 1000 <= now ? Math.floor(iat * 1000) : now;
  const tokens = {
    access_token: accessToken, refresh_token: refreshToken,
    expires_at: deadline(raw.expires_at, raw.expiresAt, raw.tokenExpiresAt, raw.expired),
    expires_in: unique(raw.expires_in, raw.expiresIn),
    refresh_token_expires_at: deadline(raw.refresh_token_expires_at, raw.refreshTokenExpiresAt, metadata.refreshTokenExpiresAt),
    refresh_token_expires_in: unique(raw.refresh_token_expires_in, raw.refreshTokenExpiresIn),
  };
  let expiry;
  try { expiry = grokCliExpiry(tokens, Math.min(issued ?? now, issuedBound)); }
  catch (error) {
    if (error instanceof TypeError) throw new InvalidImport("Invalid OAuth expiration");
    throw error;
  }
  const { expiresAt, refreshTokenExpiresAt } = expiry;
  if (expiresAt && Date.parse(expiresAt) <= now && (!refreshToken || (refreshTokenExpiresAt && Date.parse(refreshTokenExpiresAt) <= now))) {
    throw new InvalidImport("Access token expired and no usable refresh token was provided");
  }
  const providerSpecificData = { ...metadata, authMethod: "device_code" };
  for (const field of ["accessToken", "refreshToken", "lastRefreshAt", "last_refresh", "refreshTokenExpiresAt"]) delete providerSpecificData[field];
  if (refreshTokenExpiresAt) providerSpecificData.refreshTokenExpiresAt = refreshTokenExpiresAt;
  if (idToken) providerSpecificData.idToken = idToken;
  if (email) providerSpecificData.email = email;
  return {
    provider: "grok-cli", authType: "oauth", accessToken, refreshToken, email, expiresAt, providerSpecificData,
    lastRefreshAt: issued === null ? null : new Date(issued).toISOString(),
    ...(typeof (raw.displayName ?? raw.name) === "string" && { displayName: raw.displayName ?? raw.name }),
    isActive: raw.isActive !== false && raw.disabled !== true && raw.manuallyDisabled !== true,
    testStatus: "unknown", allowOverwrite: false,
  };
}

// Bulk Add is not a sign-in or a health probe. An older file must not replace
// a rotated proof, change transport settings or clear a manual account hold.
async function save(item, existing, importRevision) {
  if (!existing) return createProviderConnection(item);
  if (existing.authType !== "oauth" || existing.accessToken !== item.accessToken ||
      (item.refreshToken && item.refreshToken !== existing.refreshToken) || (item.email && item.email !== existing.email)) {
    throw new InvalidImport("Account already exists. Use sign-in to replace credentials.");
  }
  const patch = {};
  if (item.expiresAt && Date.parse(item.expiresAt) < (getCredentialExpiryMs(existing) ?? Infinity)) patch.expiresAt = item.expiresAt;
  const refreshEnd = item.providerSpecificData.refreshTokenExpiresAt;
  if (refreshEnd && Date.parse(refreshEnd) < (parseOAuthTimeMs(existing.providerSpecificData?.refreshTokenExpiresAt) ?? Infinity)) {
    patch.providerSpecificData = { ...existing.providerSpecificData, refreshTokenExpiresAt: refreshEnd };
  }
  if (!Object.keys(patch).length) return existing;
  return updateProviderConnection(existing.id, patch, { expected: { connection: existing, importRevision },
    expectedValues: { email: existing.email, expiresAt: existing.expiresAt, tokenExpiresAt: existing.tokenExpiresAt } });
}

/** POST /api/oauth/grok-cli/bulk-import — one account, an array, or { accounts: [...] }. */
export async function POST(request) {
  let body;
  try { body = await readRequestJson(request, 8 * 1024 * 1024); }
  catch (error) {
    if (error instanceof RequestBodyError) return json({ error: error.message }, error.status);
    throw error;
  }
  const accounts = Array.isArray(body) ? body : record(body) ? body.accounts ?? [body] : null;
  if (!Array.isArray(accounts) || !accounts.length) return json({ error: "No accounts provided" }, 400);
  if (accounts.length > 500) return json({ error: "Import at most 500 accounts at a time" }, 413);

  const selection = {};
  const existing = await getProviderConnections({ provider: "grok-cli" }, selection);
  const byEmail = new Map(), byProof = new Map();
  const index = row => {
    if (row.email) byEmail.set(row.email, row);
    if (row.accessToken) byProof.set(row.accessToken, row);
    if (row.refreshToken) byProof.set(row.refreshToken, row);
  };
  for (const row of existing) index(row);
  const results = [];
  const now = Date.now();
  let success = 0;
  for (let i = 0; i < accounts.length; i++) {
    if (request.signal?.aborted) return json({ error: "Client Closed Request" }, 499);
    try {
      const item = normalize(accounts[i], now);
      const previous = unique(byEmail.get(item.email), byProof.get(item.accessToken), byProof.get(item.refreshToken));
      const saved = await save(item, previous, selection.importRevision);
      if (!saved) throw new InvalidImport("Saved account changed during import");
      index(saved);
      results.push({ index: i, ok: true, id: saved.id, email: saved.email });
      success++;
    } catch (error) {
      results.push({ index: i, ok: false, error: error instanceof InvalidImport ? error.message : "Could not save this account" });
    }
  }
  return json({ total: accounts.length, success, failed: accounts.length - success, results });
}
