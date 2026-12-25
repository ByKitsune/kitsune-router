import { nativeProfilesOnly } from "../services/nativeProfileGuard.js";
import { Readable } from "node:stream";
import https from "node:https";
import { isIP } from "node:net";
import tls from "node:tls";
import { MEMORY_CONFIG, UPSTREAM_TRANSPORT_CONFIG } from "../config/runtimeConfig.js";
import { MANAGED_RELAY, ManagedRelayConfigurationError, unmarkedManagedRelayDenials, unwrapManagedRelay } from "../config/managedRelay.js";
import { UPSTREAM_CAPACITY_ERRORS, UPSTREAM_DELIVERY_UNCONFIRMED, UpstreamHeadersTimeout, unconfirmedDelivery } from "../config/accountTransport.js";
import { getUpstreamDispatcher, trackBypassRequest } from "./transportPool.js";

export { closeUpstreamPools, configureUpstreamPools, getUpstreamPoolStats } from "./transportPool.js";

const FETCH_STATE_KEY = Symbol.for("kitsunerouter.proxy-fetch.v1");
const fetchState = (globalThis[FETCH_STATE_KEY] ??= { original: globalThis.fetch, patched: null, implementation: null });
const runtimeFetch = (fetchState.runtimeFetch ??= fetchState.original);

export const getDefaultAgent = () => getUpstreamDispatcher();

const DNS_CACHE = new Map();
const MITM_BYPASS_HOSTS = [
  "cloudcode-pa.googleapis.com",
  "daily-cloudcode-pa.googleapis.com",
  "api.individual.githubcopilot.com",
  "q.us-east-1.amazonaws.com",
  "codewhisperer.us-east-1.amazonaws.com",
  "api2.cursor.sh",
];
const GOOGLE_DNS_SERVERS = ["8.8.8.8", "8.8.4.4"];
const MITM_BYPASS_COOLDOWN_MS = 15 * 60 * 1000;
const readOnlyMethods = new Set(["GET", "HEAD", "OPTIONS"]);
const mitmBypassCooldown = (globalThis.__mitmBypassCooldown ??= new Map());

function markMitmBypassCooldown(host) {
  mitmBypassCooldown.set(host, Date.now() + MITM_BYPASS_COOLDOWN_MS);
}

function isMitmBypassOnCooldown(targetUrl) {
  if (process.env.DISABLE_MITM_BYPASS === "1") return true;
  let host;
  try { host = new URL(targetUrl).hostname; } catch { return false; }
  const until = mitmBypassCooldown.get(host);
  if (!until) return false;
  if (Date.now() >= until) { mitmBypassCooldown.delete(host); return false; }
  return true;
}

function normalizeString(value) {
  if (value === undefined || value === null) return "";
  return String(value).trim();
}

function throwIfCancelled(signal, error) {
  if (signal?.aborted) throw signal.reason ?? error ?? new DOMException("Aborted", "AbortError");
  if (error?.name === "AbortError" || error?.message === "aborted" || error?.code === "ABORT_ERR") throw error;
}

async function resolveRealIP(hostname, signal) {
  throwIfCancelled(signal);
  const cached = DNS_CACHE.get(hostname);
  if (cached && Date.now() < cached.expiry) return cached.ip;
  const { Resolver } = await import("node:dns/promises");
  throwIfCancelled(signal);
  const resolver = new Resolver({ timeout: UPSTREAM_TRANSPORT_CONFIG.connectTimeoutMs, tries: 1 });
  resolver.setServers(GOOGLE_DNS_SERVERS);
  try {
    const addresses = await new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      const fail = error => { cleanup(); resolver.cancel(); reject(error); };
      const onAbort = () => fail(signal.reason);
      const timer = setTimeout(() => fail(new Error("Bypass DNS timed out")), UPSTREAM_TRANSPORT_CONFIG.connectTimeoutMs);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) { onAbort(); return; }
      resolver.resolve4(hostname).then(
        addresses => { cleanup(); resolve(addresses); },
        error => { cleanup(); reject(error); },
      );
    });
    throwIfCancelled(signal);
    if (!addresses.length) return null;
    DNS_CACHE.set(hostname, { ip: addresses[0], expiry: Date.now() + MEMORY_CONFIG.dnsCacheTtlMs });
    return addresses[0];
  } catch (error) {
    throwIfCancelled(signal, error);
    return null;
  }
}

function shouldBypassMitmDns(url) {
  try { return MITM_BYPASS_HOSTS.includes(new URL(url).hostname); }
  catch { return false; }
}

export function isLoopbackTarget(targetUrl) {
  let hostname;
  try { hostname = new URL(targetUrl).hostname.toLowerCase(); } catch { return false; }
  const host = hostname.startsWith("[") && hostname.endsWith("]") ? hostname.slice(1, -1) : hostname;
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "::1" || host === "0:0:0:0:0:0:0:1") return true;
  const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(host);
  if (hexMapped) return ((parseInt(hexMapped[1], 16) >> 8) & 0xff) === 127;
  const dottedMapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(host);
  const ipv4 = dottedMapped ? dottedMapped[1] : host;
  return /^127(?:\.\d{1,3}){3}$/.test(ipv4);
}

function shouldBypassByNoProxy(targetUrl, noProxyValue) {
  const noProxy = normalizeString(noProxyValue);
  if (!noProxy) return false;
  let hostname;
  try { hostname = new URL(targetUrl).hostname.toLowerCase(); } catch { return false; }
  const patterns = noProxy.split(",").map(p => p.trim().toLowerCase()).filter(Boolean);
  return patterns.some(pattern => {
    if (pattern === "*") return true;
    if (pattern.startsWith(".")) return hostname.endsWith(pattern) || hostname === pattern.slice(1);
    return hostname === pattern || hostname.endsWith(`.${pattern}`);
  });
}

export function getEnvProxyUrl(targetUrl) {
  if (isLoopbackTarget(targetUrl)) return null;
  if (shouldBypassByNoProxy(targetUrl, process.env.NO_PROXY || process.env.no_proxy)) return null;
  let protocol;
  try { protocol = new URL(targetUrl).protocol; } catch { return null; }
  if (protocol === "https:") {
    return process.env.HTTPS_PROXY || process.env.https_proxy || process.env.ALL_PROXY || process.env.all_proxy;
  }
  return process.env.HTTP_PROXY || process.env.http_proxy || process.env.ALL_PROXY || process.env.all_proxy;
}

function normalizeProxyUrl(proxyUrl) {
  const input = normalizeString(proxyUrl);
  if (!input) return null;
  try { return new URL(input).href; }
  catch { return `http://${input}`; }
}

export function resolveConnectionProxyUrl(targetUrl, proxyOptions) {
  if ((proxyOptions?.connectionProxyEnabled ?? proxyOptions?.enabled) !== true) return null;
  if (isLoopbackTarget(targetUrl)) return null;
  const raw = normalizeString(proxyOptions.connectionProxyUrl ?? proxyOptions.url);
  if (!raw) return null;
  const noProxy = normalizeString(proxyOptions.connectionNoProxy ?? proxyOptions.noProxy);
  if (noProxy && shouldBypassByNoProxy(targetUrl, noProxy)) return null;
  return normalizeProxyUrl(raw);
}

async function createBypassRequest(parsedUrl, realIP, options = {}, slot) {
  return new Promise((resolve, reject) => {
    const hostname = parsedUrl.hostname.replace(/^\[|\]$/g, "");
    const port = parsedUrl.port ? Number(parsedUrl.port) : 443;
    const agent = new https.Agent({ keepAlive: false, maxSockets: 1 });
    let req;
    let res;
    let socket;
    let tlsConnected = false;
    let receivedHeaders = false;
    let finished = false;
    let upload;
    let connectTimer;
    let deadlineTimer;
    const cleanup = () => {
      clearTimeout(connectTimer);
      clearTimeout(deadlineTimer);
      options.signal?.removeEventListener("abort", onAbort);
      upload?.destroy();
      agent.destroy();
      if (!socket || socket.closed) slot?.release();
      else {
        socket.once("close", () => slot.release());
        socket.destroy();
      }
    };
    const fail = error => {
      if (finished) return;
      finished = true;
      if (!receivedHeaders) {
        // An authenticated socket can already be carrying a partial request
        // before the request's finish event or a response header arrives.
        const couldHaveWritten = tlsConnected && req?.headersSent;
        if ((!options.signal?.aborted || options.signal.reason instanceof UpstreamHeadersTimeout)
          && couldHaveWritten && !readOnlyMethods.has(req.method)) {
          reject(unconfirmedDelivery());
        } else reject(error);
      }
      res?.destroy(error);
      req?.destroy(error);
      cleanup();
    };
    const onAbort = () => fail(options.signal.reason ?? new DOMException("Aborted", "AbortError"));
    try {
      slot ??= trackBypassRequest(fail, parsedUrl.origin);
      options.signal?.addEventListener("abort", onAbort, { once: true });
      if (options.signal?.aborted) { onAbort(); return; }
      const timeoutMs = options.requestTimeoutMs ?? options.upstreamHeadersTimeoutMs ?? UPSTREAM_TRANSPORT_CONFIG.bypassRequestTimeoutMs;
      deadlineTimer = setTimeout(() => fail(options.upstreamHeadersTimeoutMs
        ? new UpstreamHeadersTimeout(timeoutMs) : new Error("Bypass request deadline exceeded")), timeoutMs);
      connectTimer = setTimeout(() => fail(new Error("Bypass TLS connect timed out")), UPSTREAM_TRANSPORT_CONFIG.connectTimeoutMs);
      agent.createConnection = () => {
        socket = tls.connect({
          host: realIP, port,
          ...(isIP(hostname) ? {} : { servername: hostname }),
          checkServerIdentity: (_host, cert) => tls.checkServerIdentity(hostname, cert),
          rejectUnauthorized: true,
        });
        socket.once("secureConnect", () => {
          tlsConnected = true;
          slot.connected();
          clearTimeout(connectTimer);
        });
        return socket;
      };
      const method = (options.method || "GET").toUpperCase();
      let body = options.body;
      let headers = new Headers(options.headers);
      if (body != null && typeof body !== "string" && !Buffer.isBuffer(body)) {
        // Keep a Request's native byte stream; JSON.stringify(stream) would
        // silently replace the upload with an empty object.
        const request = new Request(parsedUrl, { method, headers, body, duplex: "half" });
        headers = new Headers(request.headers);
        upload = Readable.fromWeb(request.body);
        body = null;
      }
      headers.delete("proxy-authorization");
      headers.set("Host", parsedUrl.host);
      req = https.request({
        hostname, port, agent,
        path: parsedUrl.pathname + parsedUrl.search,
        method,
        headers: Object.fromEntries(headers),
      }, response => {
        res = response;
        if (finished) { res.destroy(); return; }
        res.on("error", fail);
        res.once("close", () => {
          if (!res.complete) fail(new Error("Bypass response closed prematurely"));
          else if (!finished) { finished = true; cleanup(); }
        });
        res.once("end", () => { if (!finished) { finished = true; cleanup(); } });
        const responseHeaders = new Headers();
        for (const [name, value] of Object.entries(res.headers)) {
          if (Array.isArray(value)) value.forEach(item => responseHeaders.append(name, String(item)));
          else if (value != null) responseHeaders.set(name, String(value));
        }
        try {
          const noBody = method === "HEAD" || [204, 205, 304].includes(res.statusCode);
          const result = new Response(noBody ? null : Readable.toWeb(res), {
            status: res.statusCode, statusText: res.statusMessage || "", headers: responseHeaders,
          });
          receivedHeaders = true;
          // Executor callers own body watchdogs. The generic bypass path
          // retains its independent, whole-operation deadline.
          if (options.upstreamHeadersTimeoutMs) clearTimeout(deadlineTimer);
          if (noBody) res.resume();
          resolve(result);
        } catch (error) { fail(error); }
      });
      req.on("error", fail);
      if (upload) upload.on("error", fail).pipe(req);
      else req.end(body);
    } catch (error) { fail(error); }
  });
}

export const __testing = { createBypassRequest };

// Switching the destination or Fetch implementation requires carrying the
// original RequestInit across without cloning or buffering a streaming upload.
function inheritRequestInit(input, options = {}) {
  const init = { ...options };
  for (const field of [
    "method", "headers", "signal", "cache", "credentials", "integrity", "mode",
    "redirect", "referrer", "referrerPolicy", "keepalive",
  ]) {
    if (init[field] === undefined) init[field] = input[field];
  }
  init.body ??= input.body;
  init.duplex ??= "half";
  return init;
}

async function fetchWithDispatcher(fetchImpl, input, options) {
  // Bun's native fetch ignores the Undici dispatcher option. Use the same
  // implementation that owns the proxy/tunnel and pinned connection pool.
  if (!process.versions.bun || fetchImpl !== runtimeFetch ||
      (typeof runtimeFetch.preconnect !== "function" && runtimeFetch.__nextPatched !== true)) return fetchImpl(input, options);
  const { fetch, FormData: UndiciFormData, Request: UndiciRequest } = await import("undici/index.js");
  const request = input instanceof Request && !(input instanceof UndiciRequest)
    ? new UndiciRequest(input.url, inheritRequestInit(input))
    : input;
  if (options.body?.[Symbol.toStringTag] === "FormData" && !(options.body instanceof UndiciFormData)) {
    const body = new UndiciFormData();
    for (const [key, value] of options.body) body.append(key, value);
    return fetch(request, { ...options, body });
  }
  return fetch(request, options);
}

async function fetchPooled(fetchImpl, input, options, route) {
  // A fetch rejection alone cannot tell a failed dial from a POST whose
  // response went missing. Only the per-dispatch wire callback can do so.
  const method = (options.method ?? input?.method ?? "GET").toUpperCase();
  const delivery = readOnlyMethods.has(method) ? null : { started: false };
  const dispatcher = await getUpstreamDispatcher({
    ...route, headersTimeoutMs: options.upstreamHeadersTimeoutMs, delivery,
  });
  throwIfCancelled(options.signal);
  try {
    return await fetchWithDispatcher(fetchImpl, input, { ...options, dispatcher });
  } catch (error) {
    if (delivery?.started && (!options.signal?.aborted || options.signal.reason instanceof UpstreamHeadersTimeout)) {
      throw unconfirmedDelivery();
    }
    throwIfCancelled(options.signal, error);
    if (UPSTREAM_CAPACITY_ERRORS.has(error?.cause?.code)) throw error.cause;
    throw error;
  }
}

export async function proxyAwareFetch(url, options = {}, proxyOptions = null) {
  if (options.signal === undefined && url?.signal) options = { ...options, signal: url.signal };
  throwIfCancelled(options.signal);
  const targetUrl = typeof url === "string" ? url : url.url ?? url.toString();
  const isolated = nativeProfilesOnly();
  if (isolated) {
    // JSON profiles opt into explicit endpoints only. Never follow a
    // redirect with upstream credentials or emit a synthetic bearer token.
    const headers = new Headers(options.headers ?? url?.headers);
    if (/^Bearer (undefined|null)$/.test(headers.get("authorization"))) headers.delete("authorization");
    options = { ...options, headers, redirect: options.redirect === "manual" ? "manual" : "error" };
  }
  // Next installs its own fetch wrapper after instrumentation has installed
  // ours. That wrapper delegates back to our patch: calling it from here would
  // recurse Next -> Kitsune Router -> Next for chat AND background OAuth/catalog
  // requests. Keep the captured downstream transport as the terminal boundary,
  // while retaining the independent global-fetch test/instrumentation seam.
  const currentFetch = globalThis.fetch;
  const fetchImpl = currentFetch === fetchState.patched || currentFetch?.__nextPatched === true
    ? fetchState.original : currentFetch;
  const enabled = (proxyOptions?.connectionProxyEnabled ?? proxyOptions?.enabled) === true;
  const poolId = normalizeString(proxyOptions?.proxyPoolId ?? proxyOptions?.connectionProxyPoolId);
  const hasPool = !!poolId && poolId !== "__none__";
  const configuredRelayUrl = normalizeString(proxyOptions?.vercelRelayUrl);
  const hasConfiguredProxy = enabled || hasPool || !!configuredRelayUrl;
  const noProxy = proxyOptions?.connectionNoProxy ?? proxyOptions?.noProxy;
  const excluded = (!configuredRelayUrl && isLoopbackTarget(targetUrl)) ||
    (hasConfiguredProxy && shouldBypassByNoProxy(targetUrl, noProxy));
  const relayUrl = excluded ? "" : configuredRelayUrl;
  const connectionProxyUrl = excluded ? null : resolveConnectionProxyUrl(targetUrl, proxyOptions);
  const envProxyUrl = isolated || hasConfiguredProxy || excluded ? null : normalizeProxyUrl(getEnvProxyUrl(targetUrl));
  const proxyUrl = connectionProxyUrl || envProxyUrl;

  if (proxyOptions?.strictProxy === true && !proxyUrl && !relayUrl) {
    throw new Error("[ProxyFetch] Proxy required but no proxy URL configured (strictProxy=true)");
  }
  if (hasConfiguredProxy && !excluded && !proxyUrl && !relayUrl) {
    throw new Error("[ProxyFetch] Configured proxy unavailable; direct egress is disabled");
  }

  if (relayUrl) {
    let sentMutation = false;
    try {
      const parsed = new URL(targetUrl);
      const relay = unwrapManagedRelay(relayUrl);
      const init = typeof url?.url === "string" ? inheritRequestInit(url, options) : options;
      const headers = new Headers(init.headers);
      // The relay hop owns its authority. Proxy credentials belong only to
      // the original proxy and must never be sent to a hosted relay.
      headers.delete("host");
      headers.delete("proxy-authorization");
      headers.set(MANAGED_RELAY.targetHeader, parsed.origin);
      headers.set(MANAGED_RELAY.pathHeader, `${parsed.pathname}${parsed.search}`);
      headers.delete(MANAGED_RELAY.authHeader);
      headers.delete(MANAGED_RELAY.grantHeader);
      headers.delete(MANAGED_RELAY.healthHeader);
      headers.delete(MANAGED_RELAY.failureHeader);
      if (relay.token) {
        if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port
          || (!relay.providerSeed && relay.allowedOrigins && !relay.allowedOrigins.includes(parsed.origin))) {
          throw new ManagedRelayConfigurationError("destination-not-allowed");
        }
        headers.set(MANAGED_RELAY.authHeader, relay.token);
        if (relay.providerSeed) {
          const { createProviderRelayGrant } = await import("./providerRelayGrant.js");
          const grant = createProviderRelayGrant(relay, parsed.origin, parsed.pathname + parsed.search, init.method ?? "GET");
          if (grant) headers.set(MANAGED_RELAY.grantHeader, grant);
        }
      }
      throwIfCancelled(options.signal);
      sentMutation = !readOnlyMethods.has((init.method ?? "GET").toUpperCase());
      let response = await fetchPooled(fetchImpl, relay.url, { ...init, headers, redirect: "error" }, { relayUrl: new URL(relay.url).origin });
      if (response.headers.has(MANAGED_RELAY.grantHeader)) {
        const responseHeaders = new Headers(response.headers);
        responseHeaders.delete(MANAGED_RELAY.grantHeader);
        response = new Response(response.body, { status: response.status, statusText: response.statusText, headers: responseHeaders });
      }
      if (relay.token) {
        const failure = response.headers.get(MANAGED_RELAY.failureHeader);
        // Only the managed worker sets these markers; it removes upstream
        // copies. Older workers and edge platforms can send unmarked 403s.
        if ((response.status === 401 && failure === "relay-authentication") ||
            (response.status === 403 && failure === "destination-not-allowed")) {
          void response.body?.cancel().catch(() => {});
          throw new ManagedRelayConfigurationError(failure);
        }
        if (response.status === 403 && failure === null) unmarkedManagedRelayDenials.add(response);
        if (response.status === 502 || response.status === 504) {
          const uncertain = failure === "delivery-unconfirmed" && sentMutation;
          if (uncertain || failure === "redirect-refused") {
            void response.body?.cancel().catch(() => {});
            if (uncertain) throw unconfirmedDelivery();
            throw new Error("[ProxyFetch] Relay refused an upstream redirect");
          }
        }
      }
      return response;
    } catch (error) {
      if (error?.code === UPSTREAM_DELIVERY_UNCONFIRMED) throw error;
      // A replacement transport has no dispatcher callback proving whether
      // its upload started. Never presume a timed-out mutation was unsent.
      if (sentMutation && fetchImpl !== runtimeFetch && options.signal?.reason instanceof UpstreamHeadersTimeout) throw unconfirmedDelivery();
      throwIfCancelled(options.signal, error);
      if (error instanceof ManagedRelayConfigurationError || UPSTREAM_CAPACITY_ERRORS.has(error?.code)) throw error;
      throw new Error(`[ProxyFetch] Relay required but failed${proxyOptions?.strictProxy === true ? " (strictProxy=true)" : ""}; direct egress is disabled`);
    }
  }

  if (proxyUrl) {
    try {
      return await fetchPooled(fetchImpl, url, options, { proxyUrl });
    } catch (error) {
      if (error?.code === UPSTREAM_DELIVERY_UNCONFIRMED || UPSTREAM_CAPACITY_ERRORS.has(error?.code)) throw error;
      throwIfCancelled(options.signal, error);
      throw new Error(`[ProxyFetch] Proxy required but failed${proxyOptions?.strictProxy === true ? " (strictProxy=true)" : ""}; direct egress is disabled`);
    }
  }

  if (options.dispatcher) return fetchWithDispatcher(fetchImpl, url, options);
  if (fetchImpl !== fetchState.original || !/^https?:/i.test(targetUrl)) {
    return fetchImpl(url, options);
  }

  if (shouldBypassMitmDns(targetUrl) && !isMitmBypassOnCooldown(targetUrl)) {
    const parsedUrl = new URL(targetUrl);
    const started = Date.now();
    const shutdown = new AbortController();
    const signal = options.signal ? AbortSignal.any([options.signal, shutdown.signal]) : shutdown.signal;
    let slot = trackBypassRequest(reason => shutdown.abort(reason), parsedUrl.origin);
    try {
      const realIP = await resolveRealIP(parsedUrl.hostname, signal);
      throwIfCancelled(signal);
      if (realIP) {
        const init = typeof url?.url === "string" ? inheritRequestInit(url, options) : options;
        const deadline = init.upstreamHeadersTimeoutMs ?? UPSTREAM_TRANSPORT_CONFIG.bypassRequestTimeoutMs;
        const requestTimeoutMs = Math.max(1, deadline - (Date.now() - started));
        const pending = createBypassRequest(parsedUrl, realIP, { ...init, requestTimeoutMs, signal }, slot);
        slot = null;
        const response = await pending;
        mitmBypassCooldown.delete(parsedUrl.hostname);
        return response;
      }
      markMitmBypassCooldown(parsedUrl.hostname);
    } catch (error) {
      if (error?.code === UPSTREAM_DELIVERY_UNCONFIRMED && signal.reason instanceof UpstreamHeadersTimeout) throw error;
      throwIfCancelled(signal, error);
      markMitmBypassCooldown(parsedUrl.hostname);
      if (error?.code === UPSTREAM_DELIVERY_UNCONFIRMED) throw error;
      console.warn(`[ProxyFetch] MITM bypass failed — skipping direct-IP attempts for ${Math.round(MITM_BYPASS_COOLDOWN_MS / 60000)}m on ${parsedUrl.hostname}`);
    } finally { slot?.release(); }
  }

  return fetchPooled(fetchImpl, url, options);
}

fetchState.implementation = proxyAwareFetch;
if (!fetchState.patched) {
  fetchState.patched = (url, options = {}) => fetchState.implementation(url, options, null);
  globalThis.fetch = fetchState.patched;
}

export default fetchState.patched;
