import { createHash } from "node:crypto";
import { UPSTREAM_TRANSPORT_CONFIG } from "../config/runtimeConfig.js";
import { UpstreamHeadersTimeout } from "../config/accountTransport.js";
import { createSocksConnect, isSocksProxyUrl } from "./socksProxy.js";

const STATE_KEY = Symbol.for("kitsunerouter.upstream-transport.v1");

function transportError(message, code) {
  return Object.assign(new Error(message), { code });
}

function positiveInteger(value, name) {
  if (!Number.isSafeInteger(value) || value <= 0 || value > 2_147_483_647) throw new TypeError(`Invalid upstream transport setting: ${name}`);
  return value;
}

function routeKey(kind, url = "") {
  return createHash("sha256").update(JSON.stringify([kind, url, "http1", "verified-tls"])).digest("hex");
}

const directRoute = Object.freeze({ kind: "direct", url: "", key: routeKey("direct") });

export function createUpstreamTransportPool(config = {}) {
  const settings = { ...UPSTREAM_TRANSPORT_CONFIG, ...config };
  for (const [name, value] of Object.entries(settings)) positiveInteger(value, name);
  const routes = new Map();
  const entries = new Set();
  const evicted = new Map();
  const excluded = new Set();
  const counters = {
    initializations: 0, created: 0, poolHits: 0, requests: 0, completed: 0,
    failed: 0, cancelled: 0, rejected: 0, queuedPeak: 0, queueWaitMs: 0,
    retired: 0, closed: 0, forced: 0, disposalErrors: 0, connectionsCreated: 0,
    bypassRequests: 0, headersTimedOut: 0,
  };
  let queued = 0;
  let sequence = 0;
  let undiciPromise;
  let undici;
  let defaultDispatcher;
  let closing = false;
  let closePromise;
  let idleTimer;

  function loadUndici() {
    if (!undiciPromise) {
      counters.initializations++;
      // Bun maps the bare specifier to a shim without the dispatcher classes.
      undiciPromise = import("undici/index.js").then(
        module => (undici = module),
        error => { undiciPromise = null; throw error; },
      );
    }
    return undiciPromise;
  }

  function scheduleIdleSweep() {
    clearTimeout(idleTimer);
    if (closing) return;
    let next = Infinity;
    for (const entry of entries) {
      if (!entry.retired && entry.active === 0 && entry.queue.length === 0) {
        next = Math.min(next, entry.lastUsed + settings.poolIdleTimeoutMs);
      }
    }
    if (next !== Infinity) {
      idleTimer = setTimeout(() => {
        sweepIdle();
        scheduleIdleSweep();
      }, Math.max(1, next - Date.now()));
      idleTimer.unref?.();
    }
  }

  function finishDisposal(entry) {
    if (!entries.delete(entry)) return;
    counters.closed++;
    entry.resolveClosed();
    scheduleIdleSweep();
  }

  function destroyEntry(entry, error) {
    if (entry.destroying) return;
    entry.destroying = true;
    for (const dial of entry.dials.values()) dial.cancel(error);
    Promise.resolve().then(() => entry.raw.destroy(error)).then(
      () => finishDisposal(entry),
      () => { counters.disposalErrors++; entry.destroying = false; },
    );
  }

  function disposeIfDrained(entry) {
    if (!entry.retired || entry.active || entry.queue.length || entry.disposing || entry.destroying) return;
    entry.disposing = true;
    if (evicted.get(entry.identity) === entry) evicted.delete(entry.identity);
    Promise.resolve().then(() => entry.raw.close()).then(
      () => { if (!entry.destroying) finishDisposal(entry); },
      () => {
        counters.disposalErrors++;
        destroyEntry(entry, transportError("Upstream pool close failed", "UPSTREAM_CLOSE_FAILED"));
      },
    );
  }

  function retire(entry, allowReuse = false) {
    if (entry.retired) return;
    entry.retired = true;
    entry.route.origins.delete(entry.key);
    // A still-live stream owns a lease even after LRU eviction. A returning
    // route must share that boundary rather than opening a second pool.
    if (allowReuse && entry.active) evicted.set(entry.identity, entry);
    counters.retired++;
    disposeIfDrained(entry);
  }

  function sweepIdle() {
    const now = Date.now();
    for (const entry of entries) {
      if (!entry.retired && entry.active === 0 && entry.queue.length === 0 && now - entry.lastUsed >= settings.poolIdleTimeoutMs) retire(entry);
    }
  }

  function admitRoute(spec) {
    if (closing) throw transportError("Upstream pools are closed", "UPSTREAM_POOL_CLOSED");
    let route = routes.get(spec.key);
    if (route) {
      routes.delete(spec.key);
      routes.set(spec.key, route);
      return route;
    }
    if (spec.kind !== "direct") {
      const scoped = [...routes.values()].filter(item => item.kind !== "direct");
      if (scoped.length >= settings.maxProxyRoutes) {
        const oldest = scoped[0];
        routes.delete(oldest.key);
        for (const entry of oldest.origins.values()) retire(entry, true);
      }
    }
    route = { ...spec, origins: new Map() };
    routes.set(spec.key, route);
    return route;
  }

  function releaseAcquisition(entry, reason) {
    entry.demand--;
    if (entry.demand === 0 && entry.dials.size) {
      // All remaining handshakes lost their last waiter, possibly while
      // another, still-live request was connecting alongside them.
      const error = reason || transportError("Upstream connection cancelled", "ABORT_ERR");
      for (const dial of entry.dials.values()) dial.cancel(error);
    }
  }

  // Undici's request controller is handed over only once a socket is ready.
  // Keep a handle during that gap, including the HTTP CONNECT exchange. A
  // pending dial can serve any waiting request in this origin, not one caller.
  function managedConnector(entry, connect, timeoutMs) {
    return (options, callback) => {
      const control = new AbortController();
      let socket;
      const dial = {
        cancel(reason) {
          if (control.signal.aborted) return;
          control.abort(reason);
          socket?.destroy?.(reason);
          dial.tunnel?.destroy();
          // Bun can close a TLS upgrade without emitting either an error
          // or secureConnect. Settle the acquisition even in that case.
          finish(reason);
        },
      };
      const timer = setTimeout(() => dial.cancel(transportError("Upstream connection timed out", "UND_ERR_CONNECT_TIMEOUT")), timeoutMs);
      timer.unref?.();
      entry.dials.set(control.signal, dial);
      const finish = (error, connected) => {
        if (!entry.dials.delete(control.signal)) {
          connected?.destroy();
          return;
        }
        clearTimeout(timer);
        if (control.signal.aborted) {
          connected?.destroy();
          callback(control.signal.reason);
        } else callback(error, connected);
      };
      if (!entry.demand) {
        finish(transportError("Upstream connection cancelled", "ABORT_ERR"));
        return;
      }
      try {
        socket = connect({ ...options, signal: control.signal }, finish);
      } catch (error) {
        finish(error);
      }
    };
  }

  function createEntry(route, key) {
    if (route.origins.size >= settings.maxOriginsPerRoute) retire(route.origins.values().next().value, true);
    const identity = route.key + key;
    const previous = evicted.get(identity);
    if (previous) {
      evicted.delete(identity);
      previous.retired = false;
      previous.route = route;
      route.origins.set(key, previous);
      counters.poolHits++;
      return previous;
    }
    if (entries.size >= settings.maxLivePools) {
      let idle;
      for (const candidate of entries) {
        if (!candidate.retired && !candidate.active && !candidate.queue.length &&
            (!idle || candidate.lastUsed < idle.lastUsed)) idle = candidate;
      }
      if (idle) retire(idle);
      throw transportError("Upstream live pool limit reached", "UPSTREAM_POOL_LIMIT");
    }
    const entry = {
      id: ++sequence, key, identity, route, active: 0, queue: [], tasks: new Set(), dials: new Map(),
      lastUsed: Date.now(), retired: false, disposing: false, destroying: false,
      connections: settings.connectionsPerOrigin, acquiring: 0, demand: 0, maxConnecting: settings.maxConnectingPerOrigin,
    };
    entry.closed = new Promise(resolve => { entry.resolveClosed = resolve; });
    const options = {
      connections: entry.connections,
      maxOrigins: 1,
      pipelining: 1,
      allowH2: false,
      connectTimeout: settings.connectTimeoutMs,
      headersTimeout: settings.headersTimeoutMs,
      // Streaming deadlines belong to the caller; keep-alive applies only to idle sockets.
      bodyTimeout: 0,
      keepAliveTimeout: Math.min(settings.keepAliveTimeoutMs, settings.keepAliveMaxTimeoutMs),
      keepAliveMaxTimeout: settings.keepAliveMaxTimeoutMs,
      factory(poolOrigin, poolOptions) {
        const connect = poolOptions.connect ?? undici.buildConnector({
          timeout: poolOptions.connectTimeout, allowH2: false, rejectUnauthorized: true,
        });
        const pool = new undici.Pool(poolOrigin, {
          ...poolOptions, connect: managedConnector(entry, connect, poolOptions.connectTimeout),
        });
        entry.pool = pool;
        pool.on("connect", () => { counters.connectionsCreated++; });
        return pool;
      },
    };
    entry.raw = route.kind === "proxy"
      ? (isSocksProxyUrl(route.url)
        // Undici ProxyAgent speaks HTTP CONNECT only; SOCKS routes tunnel
        // through a custom connect inside a plain Agent instead (#6117).
        ? new undici.Agent({ ...options, connect: createSocksConnect(route.url, settings.connectTimeoutMs) })
        : new undici.ProxyAgent({
          ...options, uri: route.url, proxyTunnel: true,
          proxyTls: { allowH2: false, rejectUnauthorized: true },
          requestTls: { allowH2: false, rejectUnauthorized: true },
          clientFactory(proxyOrigin, proxyOptions) {
            const proxy = new undici.Pool(proxyOrigin, {
              ...options, ...proxyOptions, factory: undefined, headersTimeout: options.connectTimeout,
            });
            return {
              async connect(params) {
                const result = await proxy.connect(params);
                // CONNECT has detached the socket from its pool. Until TLS
                // finishes, neither the proxy nor origin controller owns it.
                const dial = entry.dials.get(params.signal);
                if (params.signal?.aborted) {
                  result.socket.destroy();
                  params.signal.throwIfAborted();
                }
                if (dial && result.statusCode === 200) dial.tunnel = result.socket;
                return result;
              },
              close: () => proxy.close(),
              destroy: () => proxy.destroy(),
            };
          },
        }))
      : new undici.Agent(options);
    entries.add(entry);
    route.origins.set(key, entry);
    counters.created++;
    return entry;
  }

  function canStart(entry) {
    return entry.active < entry.connections && entry.acquiring < entry.maxConnecting;
  }

  function drainQueue(entry) {
    while (!closing && canStart(entry) && entry.queue.length) startTask(entry, entry.queue.shift());
  }

  function finishTask(entry, task, error) {
    if (task.done) return false;
    task.done = true;
    clearTimeout(task.headersTimer);
    if (task.started) {
      entry.active--;
      if (!task.controller) {
        entry.acquiring--;
        if (!task.reason) releaseAcquisition(entry);
      }
    } else {
      const index = entry.queue.indexOf(task);
      if (index !== -1) { entry.queue.splice(index, 1); queued--; }
    }
    entry.tasks.delete(task);
    entry.lastUsed = Date.now();
    if (error) counters.failed++;
    else counters.completed++;
    queueMicrotask(() => {
      drainQueue(entry);
      disposeIfDrained(entry);
      scheduleIdleSweep();
    });
    return true;
  }

  function startTask(entry, task) {
    if (task.done) return;
    if (task.queuedAt != null) {
      queued--;
      counters.queueWaitMs += Date.now() - task.queuedAt;
    }
    task.started = true;
    entry.active++;
    entry.acquiring++;
    entry.demand++;
    try {
      entry.raw.dispatch(task.options, {
        onRequestStart(controller) {
          // HTTP/1.1 calls this after the TCP/TLS/tunnel handshake and just
          // before writing headers. A long-lived stream holds no dial slot.
          entry.acquiring--;
          task.controller = controller;
          if (task.reason) controller.abort(task.reason);
          else {
            releaseAcquisition(entry);
            if (task.delivery) task.delivery.started = true;
            if (entry.queue.length && canStart(entry)) queueMicrotask(() => drainQueue(entry));
          }
        },
        onResponseStart(controller, status, ...args) {
          if (status >= 200) clearTimeout(task.headersTimer);
          return task.handler.onResponseStart?.(controller, status, ...args);
        },
        onResponseData: (...args) => task.handler.onResponseData?.(...args),
        onResponseStarted: (...args) => task.handler.onResponseStarted?.(...args),
        onBodySent: (...args) => task.handler.onBodySent?.(...args),
        onRequestSent: (...args) => task.handler.onRequestSent?.(...args),
        onRequestUpgrade(...args) {
          try { task.handler.onRequestUpgrade?.(...args); }
          finally { finishTask(entry, task); }
        },
        onResponseEnd(...args) {
          try { task.handler.onResponseEnd?.(...args); }
          finally { finishTask(entry, task); }
        },
        onResponseError(controller, error) {
          if (finishTask(entry, task, error)) task.notifyError(controller, error);
        },
      });
    } catch (error) {
      if (finishTask(entry, task, error)) task.notifyError(task.controller, error);
    }
  }

  function dispatch(spec, options, handler, delivery) {
    let entry;
    try {
      sweepIdle();
      const route = admitRoute(spec);
      const origin = new URL(String(options.origin)).origin;
      const key = JSON.stringify([origin, options.servername || ""]);
      entry = route.origins.get(key);
      if (entry) {
        counters.poolHits++;
        route.origins.delete(key);
        route.origins.set(key, entry);
      } else entry = createEntry(route, key);
      if ((!canStart(entry) || entry.queue.length) && (entry.queue.length >= settings.maxQueuedPerOrigin || queued >= settings.maxQueuedTotal)) {
        throw transportError("Upstream request queue limit reached", "UPSTREAM_QUEUE_LIMIT");
      }
    } catch (error) {
      counters.rejected++;
      handler.onResponseError?.(null, error);
      return false;
    }
    counters.requests++;
    const task = { options, handler, delivery, started: false, done: false, controller: null, notified: false };
    task.notifyError = (controller, error) => {
      if (task.notified) return;
      task.notified = true;
      handler.onResponseError?.(controller, error);
    };
    const controller = {
      get aborted() { return !!task.reason; },
      get paused() { return task.controller?.paused || false; },
      get reason() { return task.reason || null; },
      pause() { task.controller?.pause(); },
      resume() { task.controller?.resume(); },
      abort(reason) {
        if (task.done || task.reason) return;
        task.reason = reason || new DOMException("Aborted", "AbortError");
        if (task.reason instanceof UpstreamHeadersTimeout) counters.headersTimedOut++;
        else counters.cancelled++;
        if (task.controller) task.controller.abort(task.reason);
        else {
          // A connecting Client has no request controller yet. Keep its lease
          // until onRequestStart/error so cancelled dials cannot grow its queue.
          if (!task.started) finishTask(entry, task, task.reason);
          else releaseAcquisition(entry, task.reason);
          task.notifyError(controller, task.reason);
        }
      },
    };
    task.abort = controller.abort;
    // Count queue time even on fetch paths without an executor deadline.
    task.headersTimer = setTimeout(() => controller.abort(new UpstreamHeadersTimeout(options.headersTimeout)), options.headersTimeout);
    task.headersTimer.unref?.();
    entry.tasks.add(task);
    try { handler.onRequestStart?.(controller, null); }
    catch (error) { controller.abort(error); }
    if (task.done) return false;
    if (canStart(entry) && !entry.queue.length) startTask(entry, task);
    else {
      task.queuedAt = Date.now();
      entry.queue.push(task);
      queued++;
      counters.queuedPeak = Math.max(counters.queuedPeak, queued);
    }
    return true;
  }

  async function getDispatcher({ proxyUrl = null, relayUrl = null, headersTimeoutMs = null, delivery = null } = {}) {
    if (closing) throw transportError("Upstream pools are closed", "UPSTREAM_POOL_CLOSED");
    if (headersTimeoutMs != null) positiveInteger(headersTimeoutMs, "headersTimeoutMs");
    await loadUndici();
    if (closing) throw transportError("Upstream pools are closed", "UPSTREAM_POOL_CLOSED");
    const kind = proxyUrl ? "proxy" : relayUrl ? "relay" : "direct";
    const url = proxyUrl || relayUrl || "";
    if (kind === "direct" && defaultDispatcher && headersTimeoutMs == null && !delivery) return defaultDispatcher;
    const spec = kind === "direct" ? directRoute : { kind, url, key: routeKey(kind, url) };
    const route = admitRoute(spec);
    const wrap = (timeout, attempt) => new undici.Dispatcher1Wrapper({
      dispatch: (options, handler) => dispatch(spec, {
        ...options, headersTimeout: timeout ?? settings.headersTimeoutMs, bodyTimeout: 0,
      }, handler, attempt),
      close: () => close(),
      destroy: () => close({ timeoutMs: 0 }),
    });
    if (!route.dispatcher) route.dispatcher = wrap(null);
    if (kind === "direct") defaultDispatcher = route.dispatcher;
    return headersTimeoutMs == null && !delivery ? route.dispatcher : wrap(headersTimeoutMs, delivery);
  }

  function configure(patch) {
    if (closing) throw transportError("Upstream pools are closed", "UPSTREAM_POOL_CLOSED");
    for (const [name, value] of Object.entries(patch)) {
      if (!Object.hasOwn(settings, name)) throw new TypeError(`Unknown upstream transport setting: ${name}`);
      positiveInteger(value, name);
    }
    Object.assign(settings, patch);
    evicted.clear();
    for (const entry of entries) retire(entry);
    const scoped = [...routes.values()].filter(route => route.kind !== "direct");
    while (scoped.length > settings.maxProxyRoutes) routes.delete(scoped.shift().key);
    scheduleIdleSweep();
    return { ...settings };
  }

  function trackBypass(abort, origin) {
    if (closing) throw transportError("Upstream pools are closed", "UPSTREAM_POOL_CLOSED");
    let active = 0;
    let connecting = 0;
    for (const request of excluded) {
      if (request.origin !== origin) continue;
      active++;
      if (request.connecting) connecting++;
    }
    if (active >= settings.connectionsPerOrigin || connecting >= settings.maxConnectingPerOrigin ||
        excluded.size >= settings.maxLivePools * settings.connectionsPerOrigin) {
      counters.rejected++;
      throw transportError("Upstream bypass capacity reached", "UPSTREAM_POOL_LIMIT");
    }
    counters.bypassRequests++;
    let release;
    const request = { origin, abort, connecting: true, done: new Promise(resolve => { release = resolve; }) };
    excluded.add(request);
    return {
      connected() { request.connecting = false; },
      release() { excluded.delete(request); release(); },
    };
  }

  function stats() {
    const live = [...entries];
    return {
      ...counters, closing, active: live.reduce((sum, entry) => sum + entry.active, 0), queued,
      livePools: live.length,
      readyPools: live.filter(entry => !entry.retired).length,
      drainingPools: live.filter(entry => entry.retired).length,
      proxyRoutes: [...routes.values()].filter(route => route.kind !== "direct").length,
      settings: { ...settings },
      excluded: { mitmBypass: { pooled: false, reason: "single-use pinned DNS and hostname-verified TLS", active: excluded.size, requests: counters.bypassRequests } },
      pools: live.map(entry => ({
        id: entry.id, kind: entry.route.kind, retired: entry.retired, active: entry.active,
        queued: entry.queue.length, connecting: entry.dials.size, connected: entry.pool?.stats?.connected || 0,
      })),
    };
  }

  async function waitUntil(promise, deadline) {
    let timer;
    const complete = await Promise.race([
      promise.then(() => true),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), Math.max(0, deadline - Date.now())); }),
    ]);
    clearTimeout(timer);
    return complete;
  }

  function close({ timeoutMs = settings.closeTimeoutMs } = {}) {
    if (closePromise) return closePromise;
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0) throw new TypeError("Invalid upstream close timeout");
    closing = true;
    clearTimeout(idleTimer);
    closePromise = (async () => {
      const deadline = Date.now() + timeoutMs;
      const error = transportError("Upstream pools are closing", "UPSTREAM_POOL_CLOSED");
      for (const entry of entries) {
        for (const task of [...entry.queue]) task.abort(error);
        retire(entry);
      }
      routes.clear();
      evicted.clear();
      const drained = Promise.all([...entries].map(entry => entry.closed).concat([...excluded].map(request => request.done)));
      // Reserve the final tenth of the caller's budget for forced socket cleanup.
      const timedOut = !await waitUntil(drained, deadline - Math.ceil(timeoutMs / 10));
      if (timedOut) {
        for (const entry of entries) {
          counters.forced++;
          for (const task of [...entry.tasks]) task.abort(error);
          destroyEntry(entry, error);
        }
        for (const request of excluded) request.abort(error);
        await waitUntil(drained, deadline);
      }
      return { timedOut, ...stats() };
    })();
    return closePromise;
  }

  return { getDispatcher, configure, stats, close, trackBypass };
}

const pool = (globalThis[STATE_KEY] ??= createUpstreamTransportPool());

export const getUpstreamDispatcher = options => pool.getDispatcher(options);
export const configureUpstreamPools = settings => pool.configure(settings);
export const getUpstreamPoolStats = () => pool.stats();
export const closeUpstreamPools = options => pool.close(options);
export const trackBypassRequest = (abort, origin) => pool.trackBypass(abort, origin);
