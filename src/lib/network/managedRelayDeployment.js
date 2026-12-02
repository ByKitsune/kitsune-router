import { createHash, randomBytes } from "node:crypto";
import { isIP } from "node:net";
import { MANAGED_RELAY } from "open-sse/config/managedRelay.js";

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
  const entries = typeof value === "string" ? value.split(/[\s,]+/) : value;
  if (!Array.isArray(entries) || entries.length > 32) return null;
  const origins = new Set();
  for (const entry of entries) {
    if (typeof entry !== "string" || entry.length > 253) return null;
    if (!entry.trim()) continue;
    let url;
    try { url = new URL(entry.trim()); } catch { return null; }
    const host = url.hostname;
    if (url.protocol !== "https:" || url.username || url.password || url.port
      || url.pathname !== "/" || url.search || url.hash || !host.includes(".")
      || isIP(host) || host.endsWith(".") || /(?:^|\.)(?:local|localhost|internal|lan|home\.arpa)$/.test(host)) {
      return null;
    }
    origins.add(url.origin);
  }
  return origins.size ? [...origins] : null;
}

export function prepareManagedRelay(value) {
  const allowedOrigins = normalizeAllowedOrigins(value);
  if (!allowedOrigins) {
    return { error: "Provide up to 32 exact HTTPS provider origins, without paths, IP addresses, or custom ports." };
  }
  const token = randomBytes(32).toString("hex");
  const digest = createHash("sha256").update(token).digest("hex");
  return { token, digest, allowedOrigins };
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
export function managedRelaySource(platform, { allowedOrigins, digest }) {
  if (!Object.hasOwn(wrappers, platform)) throw new TypeError("Unsupported relay platform");
  return `
const origins = new Set(${JSON.stringify(allowedOrigins)});
const verifier = ${JSON.stringify(digest)};
const policy = ${JSON.stringify(MANAGED_RELAY)};

function stop(status, error) {
  return new Response(JSON.stringify({ error }), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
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

async function relay(request) {
  if (!await authorized(request)) return stop(401, "Relay authentication required");
  if (request.method === "GET" && request.headers.get(policy.healthHeader) === "1") {
    return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  }

  const origin = request.headers.get(policy.targetHeader);
  const path = request.headers.get(policy.pathHeader) || "/";
  if (!origins.has(origin)) return stop(403, "Relay destination is not allowed");
  let target;
  try { target = new URL(path, origin); } catch { return stop(400, "Invalid relay path"); }
  if (!path.startsWith("/") || target.origin !== origin || target.username || target.password || target.hash) {
    return stop(400, "Invalid relay path");
  }

  const length = request.headers.get("content-length");
  if (length !== null && (!/^\\d+$/.test(length) || Number(length) > policy.requestMaxBytes)) {
    return stop(413, "Relay request is too large");
  }
  const headers = new Headers(request.headers);
  for (const header of [
    policy.authHeader, policy.healthHeader, policy.targetHeader, policy.pathHeader,
    "host", "content-length", "connection", "transfer-encoding", "proxy-authorization",
  ]) headers.delete(header);
  const deadline = AbortSignal.timeout(policy.timeoutMs);
  const signal = AbortSignal.any([request.signal, deadline]);
  let bytes = 0;
  let tooLarge = false;
  const body = request.body?.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > policy.requestMaxBytes) {
        tooLarge = true;
        controller.error(new Error("Relay request is too large"));
      } else {
        controller.enqueue(chunk);
      }
    },
  }), { signal });

  try {
    const response = await fetch(target, {
      method: request.method, headers, body, duplex: "half", redirect: "error", signal,
    });
    const responseHeaders = new Headers(response.headers);
    responseHeaders.set("cache-control", "no-store");
    if (request.method === "HEAD" || [204, 205, 304].includes(response.status)) {
      await response.body?.cancel().catch(() => {});
      return new Response(null, { status: response.status, headers: responseHeaders });
    }
    return new Response(response.body, { status: response.status, headers: responseHeaders });
  } catch {
    if (tooLarge) return stop(413, "Relay request is too large");
    if (deadline.aborted) return stop(504, "Relay deadline exceeded");
    return stop(502, "Relay request failed");
  }
}

${wrappers[platform]}
`;
}
