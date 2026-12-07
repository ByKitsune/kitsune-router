import { SignJWT, jwtVerify } from "jose";
import bcrypt from "bcryptjs";
import { createHash, randomUUID } from "node:crypto";
import { getSettings } from "@/lib/localDb";
import { getDashboardSessionEpoch, isDashboardSessionCurrent, revokeDashboardSessionFingerprint } from "@/lib/db/repos/dashboardSessionsRepo.js";

export { getDashboardSessionEpoch };

const DEFAULT_PASSWORD = "12345678";
const SESSION_MAX_AGE_SEC = 24 * 60 * 60;

// Values that mean "no real INITIAL_PASSWORD was provided" — the effective
// login password is then the public default above.
const INITIAL_PASSWORD_PLACEHOLDERS = new Set([
  "change-me",
  "change-me-to-a-long-random-secret",
  "change-me-to-a-long-random-secret-change-me-in-production-min-32-chars",
]);

function getInitialPassword() {
  const raw = process.env.INITIAL_PASSWORD?.trim();
  return !raw || INITIAL_PASSWORD_PLACEHOLDERS.has(raw) ? DEFAULT_PASSWORD : raw;
}

// The login page uses the effective password state to show the rotation hint.
export function usesDefaultPassword(settings) {
  return !settings?.password && getInitialPassword() === DEFAULT_PASSWORD;
}

/**
 * The dashboard's auth-token signing key.
 *
 * JWT_SECRET is REQUIRED in all environments (≥ 32 chars). No fallback secret
 * is provided — every deployment must supply an explicit strong secret so that
 * container restarts do not silently invalidate sessions and so that the
 * secret does not default to a publicly known value.
 *
 * Rotation is supported via an optional old secret:
 *   - JWT_SECRET        — current primary secret (signs new tokens)
 *   - JWT_SECRET_OLD    — previous secret (verifies old tokens during rotation)
 *   Aliases for the old secret (for backwards compat): JWT_OLD_SECRET,
 *   JWT_SECRET_PREVIOUS. Only the primary is used for signing; verification
 *   tries each valid secret in order.
 *
 * Trim whitespace before validation so `"  secret\n"` is not silently accepted
 * as 32 chars of whitespace.
 */
export function loadJwtSecret(rawSecret = process.env.JWT_SECRET) {
  const secret = typeof rawSecret === "string" ? rawSecret.trim() : "";
  if (secret && secret.length >= 32) return secret;
  throw new Error(
    "JWT_SECRET environment variable is required. Set a strong random secret (min 32 chars) in your .env file."
  );
}

export function loadJwtOldSecret(
  rawOld = process.env.JWT_SECRET_OLD ?? process.env.JWT_OLD_SECRET ?? process.env.JWT_SECRET_PREVIOUS
) {
  const secret = typeof rawOld === "string" ? rawOld.trim() : "";
  if (secret && secret.length >= 32) return secret;
  return null;
}

function getPrimarySecret() {
  return new TextEncoder().encode(loadJwtSecret());
}

function getJwtSecrets() {
  const secrets = [getPrimarySecret()];
  const old = loadJwtOldSecret();
  if (old) {
    const primaryRaw = loadJwtSecret();
    if (old !== primaryRaw) {
      secrets.push(new TextEncoder().encode(old));
    }
  }
  return secrets;
}

export function shouldUseSecureCookie(request) {
  const forceSecureCookie = process.env.AUTH_COOKIE_SECURE === "true";
  const forwardedProto = request?.headers?.get?.("x-forwarded-proto");
  const isHttpsRequest = forwardedProto === "https";
  return forceSecureCookie || isHttpsRequest;
}

export async function createDashboardAuthToken(claims = {}, epoch) {
  return new SignJWT({ ...claims, authenticated: true, epoch: epoch ?? await getDashboardSessionEpoch() })
    .setProtectedHeader({ alg: "HS256" })
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime("24h")
    .sign(getPrimarySecret());
}

export async function verifyDashboardAuthToken(token) {
  return Boolean(await getDashboardAuthSession(token));
}

async function readSignedDashboardAuthToken(token) {
  if (!token) return null;
  let secrets;
  try {
    secrets = getJwtSecrets();
  } catch {
    return null;
  }
  for (const sec of secrets) {
    try {
      const { payload } = await jwtVerify(token, sec, { algorithms: ["HS256"], requiredClaims: ["iat", "exp"] });
      return payload.authenticated === true ? payload : null;
    } catch {}
  }
  return null;
}

export async function getDashboardAuthSession(token) {
  const session = await readSignedDashboardAuthToken(token);
  if (!session) return null;
  try {
    return await isDashboardSessionCurrent(session.epoch ?? "0", sessionFingerprint(token)) ? session : null;
  } catch {
    return null;
  }
}

function sessionFingerprint(token) {
  return createHash("sha256").update(token).digest("hex");
}

export async function revokeDashboardAuthToken(token) {
  const session = await readSignedDashboardAuthToken(token);
  if (!session) return;
  const fingerprint = sessionFingerprint(token);
  if (await isDashboardSessionCurrent(session.epoch ?? "0", fingerprint)) {
    await revokeDashboardSessionFingerprint(fingerprint, session.exp);
  }
}

export async function setDashboardAuthCookie(cookieStore, request, claims = {}, epoch) {
  const token = await createDashboardAuthToken(claims, epoch);
  cookieStore.set("auth_token", token, {
    httpOnly: true,
    secure: shouldUseSecureCookie(request),
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_MAX_AGE_SEC,
  });
}

export function clearDashboardAuthCookie(cookieStore) {
  cookieStore.delete("auth_token");
}

// Verify the current dashboard password (re-auth for sensitive actions).
export async function verifyDashboardPassword(password, currentSettings) {
  if (typeof password !== "string" || !password) return false;
  const settings = currentSettings ?? await getSettings();
  const storedHash = settings?.password;
  if (storedHash) return bcrypt.compare(password, storedHash);
  return password === getInitialPassword();
}
