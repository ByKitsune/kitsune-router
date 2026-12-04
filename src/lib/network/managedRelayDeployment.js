import { createHash, randomBytes } from "node:crypto";
import { MANAGED_RELAY } from "open-sse/config/managedRelay.js";
import { dnsLabel, ipv4, isRelayOrigin, localDomain } from "open-sse/config/relayOrigin.js";
import { createProviderRelayIdentity } from "open-sse/utils/providerRelayGrant.js";

export function getRelayProjectName(value) {
  if (value == null || (typeof value === "string" && !value.trim())) {
    return `relay-${randomBytes(6).toString("hex")}`;
  }
  if (typeof value !== "string") return null;
  const name = value.trim();
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(name) ? name : null;
}

function normalizeAllowedOrigins(value) {
  if (typeof value === "string" && value.length > 8192) return null;
  const entries = typeof value === "string" ? value.trim().split(/[\s,]+/).filter(Boolean) : value;
  if (!Array.isArray(entries) || entries.length > 32) return null;
  const origins = new Set();
  for (const entry of entries) {
    if (typeof entry !== "string" || entry.length > 253) return null;
    const origin = entry.trim();
    if (!origin) continue;
    if (!isRelayOrigin(origin)) return null;
    origins.add(new URL(origin).origin);
  }
  return [...origins];
}

export function prepareManagedRelay(value, originMode = "manual") {
  if (originMode !== "providers" && originMode !== "manual") {
    return { error: "Unknown relay origin mode." };
  }
  const allowedOrigins = normalizeAllowedOrigins(value === undefined ? [] : value);
  if (!allowedOrigins || (originMode === "manual" && allowedOrigins.length === 0)) {
    return { error: "Provide up to 32 exact HTTPS provider origins, without paths, IP addresses, or custom ports." };
  }
  if (originMode === "providers") {
    return { ...createProviderRelayIdentity(), originMode, allowedOrigins };
  }
  const token = randomBytes(32).toString("hex");
  const digest = createHash("sha256").update(token).digest("hex");
  return { token, digest, originMode, allowedOrigins };
}

export function publicProxyPool(pool) {
  const { relayToken, ...visible } = pool;
  return relayToken ? { ...visible, managedRelay: true } : visible;
}

const wrappers = {
  vercel: 'export const config = { runtime: "edge" };\nexport default relay;',
  cloudflare: "export default { fetch: relay };",
  deno: "Deno.serve(relay);",
};

// One portable Web API implementation is embedded in each cloud application.
// The remote deployment receives the verifier, while the gateway retains the
// random credential. Keep this source self-contained for all three platforms.
export function managedRelaySource(platform, { allowedOrigins, digest, publicKey = null }) {
  if (!Object.hasOwn(wrappers, platform)) throw new TypeError("Unsupported relay platform");
  return `
const origins = new Set(${JSON.stringify(allowedOrigins)});
const verifier = ${JSON.stringify(digest)};
const publicKey = ${JSON.stringify(publicKey)};
let verificationKey;
const policy = ${JSON.stringify(MANAGED_RELAY)};
const platform = ${JSON.stringify(platform)};
const hopHeaders = [
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection",
  "te", "trailer", "transfer-encoding", "upgrade",
  policy.authHeader, policy.healthHeader, policy.targetHeader, policy.pathHeader, policy.failureHeader, policy.grantHeader,
];
if (platform === "vercel") hopHeaders.push("x-vercel-oidc-token", "x-vercel-protection-bypass", "x-vercel-set-bypass-cookie");
if (platform === "cloudflare") hopHeaders.push("cf-access-jwt-assertion");

function forwardHeaders(input) {
  const headers = new Headers(input);
  for (const name of (input.get("connection") || "").split(",")) {
    const token = name.trim();
    if (/^[!#$%&'*+.^_\x60|~A-Za-z0-9-]+$/.test(token)) headers.delete(token);
  }
  for (const name of hopHeaders) headers.delete(name);
  return headers;
}

function stop(status, error, failure) {
  const headers = new Headers({ "content-type": "application/json", "cache-control": "no-store" });
  if (failure) headers.set(policy.failureHeader, failure);
  return new Response(JSON.stringify({ error }), { status, headers });
}

// Workers can forward the native body and preserve its wire encoding and
// known length. Deno and Vercel expose decoded bytes alongside wire headers.
function decodedBody(requestHeaders, responseHeaders) {
  const encoding = responseHeaders.get("content-encoding")?.trim().toLowerCase();
  if (!encoding) return false;
  if (platform === "deno") {
    return (encoding === "gzip" || encoding === "br") && !requestHeaders.has("range")
      && requestHeaders.get("accept-encoding")?.toLowerCase() !== "identity"
      && responseHeaders.get("content-length") !== "0";
  }
  return encoding.split(",").every(value => ["gzip", "x-gzip", "br", "deflate"].includes(value.trim()));
}

function relayLifetime(client) {
  const controller = new AbortController();
  if (platform === "cloudflare") {
    const deadline = AbortSignal.timeout(policy.timeoutMs);
    return {
      signal: AbortSignal.any([client, deadline, controller.signal]),
      expired: () => deadline.aborted,
      finish: () => controller.abort(),
    };
  }
  // Vercel Edge does not implement AbortSignal.any. Release the timer and
  // listener when the response stream completes, errors or is cancelled.
  const disconnect = () => controller.abort();
  client.addEventListener("abort", disconnect, { once: true });
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    controller.abort();
  }, policy.timeoutMs);
  return {
    signal: controller.signal,
    expired: () => expired,
    finish() {
      clearTimeout(timer);
      client.removeEventListener("abort", disconnect);
      controller.abort();
    },
  };
}

async function authorized(request) {
  const token = request.headers.get(policy.authHeader);
  if (!token || !/^[0-9a-f]{64}$/.test(token)) return false;
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  const digest = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, "0")).join("");
  let difference = 0;
  for (let i = 0; i < verifier.length; i++) difference |= digest.charCodeAt(i) ^ verifier.charCodeAt(i);
  return difference === 0;
}

async function permitsOrigin(request, origin, path) {
  if (origins.has(origin)) return true;
  if (!publicKey || !origin || origin.length > 261) return false;
  const grant = request.headers.get(policy.grantHeader);
  if (!grant || grant.length > 142) return false;
  const match = /^([1-9][0-9]{0,11})\\.([0-9a-f]{128})$/.exec(grant);
  if (!match) return false;
  const expires = Number(match[1]);
  const now = Math.floor(Date.now() / 1000);
  if (expires < now - 5 || expires > now + policy.grantLifetimeSeconds + 5) return false;
  try {
    const url = new URL(origin);
    const host = url.hostname;
    if (url.protocol !== "https:" || url.origin !== origin || url.port || !host.includes(".")
      || ${ipv4}.test(host) || ${localDomain}.test(host) || !host.split(".").every(label => ${dnsLabel}.test(label))) return false;
    verificationKey ??= crypto.subtle.importKey("jwk", publicKey, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    const content = new TextEncoder().encode(JSON.stringify([expires, request.method.toUpperCase(), origin, path]));
    const signature = Uint8Array.from(match[2].match(/../g), byte => parseInt(byte, 16));
    return await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, await verificationKey, signature, content);
  } catch { return false; }
}

async function relay(request) {
  if (!await authorized(request)) return stop(401, "Relay authentication required", "relay-authentication");
  if (request.method === "GET" && request.headers.get(policy.healthHeader) === "1") {
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  }

  const origin = request.headers.get(policy.targetHeader);
  const path = request.headers.get(policy.pathHeader) || "/";
  if (!await permitsOrigin(request, origin, path)) return stop(403, "Relay destination is not allowed", "destination-not-allowed");
  let target;
  try { target = new URL(path, origin); } catch { return stop(400, "Invalid relay path"); }
  if (!path.startsWith("/") || target.origin !== origin || target.username || target.password || target.hash) {
    return stop(400, "Invalid relay path");
  }

  const length = request.headers.get("content-length");
  if (length !== null && (!/^\\d+$/.test(length) || Number(length) > policy.requestMaxBytes)) {
    return stop(413, "Relay request is too large");
  }
  const headers = forwardHeaders(request.headers);
  headers.delete("host");
  headers.delete("content-length");
  if (platform === "cloudflare" && headers.has("cookie")) {
    const cookies = headers.get("cookie").split(";").map(value => value.trim()).filter(value => !value.startsWith("CF_Authorization="));
    if (cookies.length) headers.set("cookie", cookies.join("; "));
    else headers.delete("cookie");
  }
  if (platform === "vercel" && headers.has("range")) headers.set("accept-encoding", "identity");
  const client = request.signal;
  if (client.aborted) return stop(499, "Relay client disconnected");
  const { signal, expired, finish } = relayLifetime(client);
  let bytes = 0;
  let tooLarge = false;
  let dispatched = false;
  try {
    const body = request.body?.pipeThrough(new TransformStream({
      transform(chunk, stream) {
        bytes += chunk.byteLength;
        if (bytes > policy.requestMaxBytes) {
          tooLarge = true;
          stream.error(new Error("Relay request is too large"));
        } else {
          stream.enqueue(chunk);
        }
      },
    }), { signal });
    dispatched = true;
    const response = await fetch(target, {
      method: request.method, headers, body, duplex: "half", redirect: "manual", signal,
    });
    if (response.type === "opaqueredirect" || [301, 302, 303, 307, 308].includes(response.status)) {
      finish();
      await response.body?.cancel().catch(() => {});
      return stop(502, "Relay refused an upstream redirect", "redirect-refused");
    }
    const responseHeaders = forwardHeaders(response.headers);
    responseHeaders.set("cache-control", "no-store");
    const init = { status: response.status, statusText: response.statusText, headers: responseHeaders };
    if (!response.body || request.method === "HEAD" || [204, 205, 304].includes(response.status)) {
      finish();
      await response.body?.cancel().catch(() => {});
      return new Response(null, init);
    }
    if (platform === "cloudflare") return new Response(response.body, init);
    if (decodedBody(headers, response.headers)) {
      if (response.status === 206 || response.headers.has("content-range")) {
        finish();
        await response.body.cancel().catch(() => {});
        return stop(502, "Relay cannot forward a decoded byte range");
      }
      for (const name of ["content-encoding", "content-length", "content-md5", "digest", "content-digest", "repr-digest"]) {
        responseHeaders.delete(name);
      }
      const etag = responseHeaders.get("etag");
      if (etag?.startsWith('"')) responseHeaders.set("etag", "W/" + etag);
    }
    // Keep the deadline through the last byte. pipeTo applies backpressure
    // and cancels the provider stream when the downstream reader disconnects.
    const output = new TransformStream();
    response.body.pipeTo(output.writable, { signal }).then(finish, finish);
    return new Response(output.readable, init);
  } catch {
    finish();
    if (tooLarge) return stop(413, "Relay request is too large");
    const failure = dispatched && !["GET", "HEAD", "OPTIONS"].includes(request.method) ? "delivery-unconfirmed" : undefined;
    if (expired()) return stop(504, "Relay deadline exceeded", failure);
    if (client.aborted) return stop(499, "Relay client disconnected", failure);
    return stop(502, "Relay request failed", failure);
  }
}

${wrappers[platform]}
`;
}
