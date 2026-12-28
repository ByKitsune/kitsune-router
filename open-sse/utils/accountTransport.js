import { setTimeout as delay } from "node:timers/promises";
import { proxyAwareFetch } from "./proxyFetch.js";
import {
  ACCOUNT_REDIRECT_STATUSES, UPSTREAM_CAPACITY_ERRORS, UPSTREAM_DELIVERY_UNCONFIRMED,
  UpstreamHeadersTimeout, isReadOnlyUpstreamMethod, unconfirmedDelivery,
} from "../config/accountTransport.js";

export function discardAccountResponse(response) {
  try { void Promise.resolve(response?.body?.cancel?.()).catch(() => {}); } catch { /* Already owned or closed. */ }
}

// Executors that already received a resolved account policy must retain its
// exact identity. Share the request/response safety boundary without rebuilding
// that policy or accidentally selecting another account during a retry.
export function fetchWithAccountPolicy(url, init = {}, policy = null) {
  const signal = init.signal === undefined ? url?.signal : init.signal;
  signal?.throwIfAborted();
  return proxyAwareFetch(url, { ...init, redirect: "manual" }, policy).then(response => {
    if (signal?.aborted) {
      discardAccountResponse(response);
      // A late response proves a send even for a header-only mutation or
      // a method inherited from a Request rather than an explicit init.
      if (signal.reason instanceof UpstreamHeadersTimeout && !isReadOnlyUpstreamMethod(init.method ?? url?.method)) {
        throw unconfirmedDelivery();
      }
      signal.throwIfAborted();
    }
    if (ACCOUNT_REDIRECT_STATUSES.includes(response.status)) {
      discardAccountResponse(response);
      throw Object.assign(new Error("[ProxyFetch] Account request redirect refused; configure the canonical API endpoint"), {
        code: "ACCOUNT_REDIRECT_REFUSED",
      });
    }
    return response;
  });
}

export function getAccountRoutingPolicy(credentials, proxyOptions = null) {
  const source = proxyOptions ?? credentials?.providerSpecificData ?? {};
  const proxyPoolId = source.proxyPoolId ?? source.connectionProxyPoolId;
  return Object.freeze({
    connectionProxyEnabled: (source.connectionProxyEnabled ?? source.enabled) === true,
    connectionProxyUrl: source.connectionProxyUrl ?? source.url,
    connectionNoProxy: source.connectionNoProxy ?? source.noProxy,
    proxyPoolId: proxyPoolId === "__none__" ? null : proxyPoolId,
    strictProxy: source.strictProxy === true,
    vercelRelayUrl: source.vercelRelayUrl,
  });
}

export function hasAccountProxyPolicy(policy) {
  return !!(policy?.connectionProxyEnabled || policy?.proxyPoolId
    || policy?.strictProxy || policy?.vercelRelayUrl);
}

export function isAccountRoutingFailure(error) {
  return error?.code === UPSTREAM_DELIVERY_UNCONFIRMED || error?.code === "ACCOUNT_REDIRECT_REFUSED"
    || UPSTREAM_CAPACITY_ERRORS.has(error?.code) || UPSTREAM_CAPACITY_ERRORS.has(error?.cause?.code)
    || (typeof error?.message === "string" && error.message.startsWith("[ProxyFetch]"));
}

export function createAccountTransport(credentials, { signal = null, proxyOptions = null } = {}) {
  const policy = getAccountRoutingPolicy(credentials, proxyOptions);
  return Object.freeze({
    proxyOptions: policy,
    signal,
    fetch(url, init = {}) {
      signal?.throwIfAborted();
      const requestSignal = init.signal === undefined ? url?.signal : init.signal;
      const combined = signal && requestSignal && signal !== requestSignal
        ? AbortSignal.any([signal, requestSignal]) : signal || requestSignal;
      combined?.throwIfAborted();
      return fetchWithAccountPolicy(url, { ...init, ...(combined ? { signal: combined } : {}) }, policy);
    },
    async sleep(milliseconds) {
      signal?.throwIfAborted();
      await delay(milliseconds, undefined, { signal: signal || undefined });
      signal?.throwIfAborted();
    },
  });
}
