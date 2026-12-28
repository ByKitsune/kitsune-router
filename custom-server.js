const http = require("http");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const { isIP } = require("node:net");
const { registerShutdownHook, isShuttingDown, runShutdownHooks } = require("./shutdown-lifecycle.cjs");
const { migrateLegacyEnvironment } = require("./cli/hooks/dataDirectory.js");

// Pure startup option aliases only. Peer proofs remain boot-generated below.
migrateLegacyEnvironment(process.env);
process.env.KITSUNE_OFFICIAL_AGENT_ONLY = "1";
// Pin the operator’s explicit choice before automatic dotenv discovery.
process.env.KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED ??= "";

const managedShutdown = require.main === module;
if (managedShutdown) {
  const consent = process.env.KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED.split(",").map(value => value.trim());
  const profiles = ["antigravity", "gemini-cli"].filter(profile => consent.includes(profile));
  if (profiles.length) {
    console.warn("[Google OAuth] Third-party access enabled for all saved and new " + profiles.join(", ") +
      " accounts. Google may suspend access or permanently ban accounts. See the provider dashboard.");
  }
  process.env.KITSUNE_ROUTER_MANAGED_SHUTDOWN = "1";
  process.env.NEXT_MANUAL_SIG_HANDLE = "1";
  const dbLifecycle = globalThis[Symbol.for("kitsunerouter.db.lifecycle")] ??= { managed: true, releases: new Set() };
  dbLifecycle.managed = true;
  for (const release of [...dbLifecycle.releases]) release();
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    const deadlineMs = boundedInteger(process.env.KITSUNE_ROUTER_SHUTDOWN_DEADLINE_MS, 15000, 1, 2_147_483_647);
    const forceExit = setTimeout(() => process.exit(1), deadlineMs);
    runShutdownHooks({ deadlineMs }).then(() => {
      clearTimeout(forceExit);
      process.exit(0);
    }).catch(error => {
      clearTimeout(forceExit);
      console.error("[Shutdown]", error.message);
      process.exit(1);
    });
  };
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.once(signal, stop);
  }
  // The launcher owns this IPC channel. It is needed on Windows, where Node's
  // child.kill("SIGTERM") terminates immediately without running signal hooks.
  // Ordinary HTTP clients cannot submit messages to this parent-only channel.
  if (process.connected) {
    process.on("message", message => {
      if (message?.type === "kitsune-router:shutdown") stop();
    });
    process.once("disconnect", stop);
  }
}

let serverNumber = 0;
const origCreate = http.createServer.bind(http);
const MEBIBYTE = 1024 * 1024;
const H2C_BUFFER_BUDGET = 64 * MEBIBYTE;
const INFERENCE_REQUEST_BODY_BYTES = 32 * MEBIBYTE;
const INFERENCE_REQUEST_PATH = /^\/(?:api\/)?(?:v1(?:beta)?|codex|responses)(?:[/?]|$)/;

function boundedInteger(value, fallback, minimum, maximum) {
  if (!value || !/^\d+$/.test(value.trim())) return fallback;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= minimum && number <= maximum ? number : fallback;
}

// Shared by the ordinary listener and downgraded h2c requests. Acquire
// synchronously in this process, without a queue or a second body consumer.
// Wire bytes + decoder workspace are admission units, not a heap estimate.
let inFlightUploadBytes = 0;
function reserveUpload(limit, length, encoding, socket) {
  const type = encoding?.trim().toLowerCase();
  const workspace = type === "zstd" ? 8 * MEBIBYTE : type === "gzip" || type === "x-gzip" ? 256 * 1024 : 0;
  if (length + workspace > limit - inFlightUploadBytes) return null;
  let reserved = length + workspace;
  inFlightUploadBytes += reserved;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    inFlightUploadBytes -= reserved;
    socket.off("close", release);
  };
  socket.once("close", release);
  return {
    release,
    // Chunked uploads have no reliable Content-Length. Charge only the
    // extra bytes, never admit a partial body when capacity is exhausted.
    admit(received) {
      if (released) return false;
      const extra = received + workspace - reserved;
      if (extra <= 0) return true;
      if (extra > limit - inFlightUploadBytes) return false;
      reserved += extra;
      inFlightUploadBytes += extra;
      return true;
    },
  };
}

function rejectHttpUpload(req, res, status, code, message) {
  if (res.headersSent) {
    req.destroy();
    return;
  }
  res.shouldKeepAlive = false;
  if (status === 503) res.setHeader("Retry-After", "1");
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store", Connection: "close" });
  res.end(JSON.stringify({ error: { code, message, type: status === 503 ? "server_error" : "invalid_request_error" } }));
}

function guardHttpUpload(req, res, maxBytes, deadlineMs, aggregateLimit, lease) {
  const length = Number(req.headers["content-length"] ?? 0);
  if (length > maxBytes) {
    rejectHttpUpload(req, res, 413, "request_body_too_large", "Request body too large");
    return false;
  }
  if (!length && !req.headers["transfer-encoding"]) return true;
  if (aggregateLimit) {
    lease ??= reserveUpload(aggregateLimit, length, req.headers["content-encoding"], req.socket);
    if (!lease) {
      rejectHttpUpload(req, res, 503, "request_body_capacity", "Request body capacity exhausted");
      return false;
    }
    // A request can hold its parsed input for as long as the response
    // streams. IncomingMessage's end only means the upload is complete.
    res.once("finish", lease.release);
    res.once("close", lease.release);
  }

  const emit = req.emit;
  let bytes = 0;
  let rejected = false;
  const reject = (status, code, message) => {
    rejected = true;
    clearTimeout(timer);
    rejectHttpUpload(req, res, status, code, message);
  };
  const timer = setTimeout(() => reject(408, "request_body_timeout", "Request body read timed out"), deadlineMs);
  timer.unref();

  // Count the same chunks that the framework reads. A separate data listener
  // would put the stream into flowing mode before Next attaches its consumers.
  const guardedEmit = function (event, ...args) {
    if (rejected && (event === "data" || event === "end")) return false;
    if (event === "data") {
      const chunk = args[0];
      bytes += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.byteLength;
      if (bytes > maxBytes) {
        reject(413, "request_body_too_large", "Request body too large");
        return false;
      }
      if (lease && !lease.admit(bytes)) {
        reject(503, "request_body_capacity", "Request body capacity exhausted");
        return false;
      }
    }
    return emit.call(this, event, ...args);
  };
  req.emit = guardedEmit;
  const cleanup = () => {
    clearTimeout(timer);
    if (req.emit === guardedEmit) req.emit = emit;
    req.off("end", cleanup);
    req.off("close", cleanup);
  };
  req.once("end", cleanup);
  req.once("close", cleanup);
  return true;
}

// Load a .env sitting next to this file (or in the standalone project root)
// BEFORE anything reads process.env. Next's standalone server only reads .env
// from its own project dir, and the published CLI bundle ships none — so
// operators who put a .env beside the server previously had it silently
// ignored, and JWT_SECRET fell through to the "environment variable is
// required" startup failure. Existing env vars always win (never override).
(function loadDotEnv() {
  try {
    for (const candidate of [path.join(__dirname, ".env"), path.join(process.cwd(), ".env")]) {
      if (!fs.existsSync(candidate)) continue;
      const raw = fs.readFileSync(candidate, "utf8");
      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const eq = trimmed.indexOf("=");
        if (eq < 1) continue;
        const key = trimmed.slice(0, eq).trim();
        if (!key || key in process.env) continue;
        let value = trimmed.slice(eq + 1).trim();
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
          value = value.slice(1, -1);
        }
        process.env[key] = value;
      }
      break;
    }
  } catch {
    // A malformed or unreadable .env must never prevent the server from booting.
  }
})();
migrateLegacyEnvironment(process.env);

// Per-process secret proving x-kitsune-router-real-ip was stamped below rather than sent by the client.
// A bare `next start` / `next dev` never loads this file, so it cannot produce a matching
// header even though the env var is inherited by child processes.
const PEER_TOKEN = crypto.randomBytes(24).toString("hex");
process.env.KITSUNE_ROUTER_PEER_TOKEN = PEER_TOKEN;

// Wrap Next standalone HTTP server: derive client IP from the TCP socket
// (unspoofable) and strip client-supplied forwarding headers so downstream
// rate-limiting keys on the real peer address instead of attacker-controlled XFF.
http.createServer = (...args) => {
  const handler = args.find((a) => typeof a === "function");
  const rest = args.filter((a) => typeof a !== "function");
  if (!handler) return origCreate(...args);
  const httpBodyLimit = boundedInteger(process.env.KITSUNE_ROUTER_HTTP_MAX_BODY_BYTES, 128 * MEBIBYTE, 1, 512 * MEBIBYTE);
  const httpBodyDeadline = boundedInteger(process.env.KITSUNE_ROUTER_HTTP_BODY_DEADLINE_MS, 30000, 100, 120000);
  const aggregateLimit = boundedInteger(process.env.KITSUNE_ROUTER_HTTP_MAX_IN_FLIGHT_BODY_BYTES, 0, 1, Number.MAX_SAFE_INTEGER);
  const wrapped = (req, res, upgradeLease) => {
    if (String(req.headers.connection || "").split(",").some(value => value.trim().toLowerCase() === "close")) {
      const originalWriteHead = res.writeHead;
      res.writeHead = function (statusCode, statusMessage, headers) {
        if (typeof statusMessage !== "string") { headers = statusMessage; statusMessage = undefined; }
        this.shouldKeepAlive = false;
        this.setHeader("Connection", "close");
        if (Array.isArray(headers)) {
          const filtered = [];
          for (let index = 0; index < headers.length; index += 2) {
            if (String(headers[index]).toLowerCase() !== "connection") filtered.push(headers[index], headers[index + 1]);
          }
          headers = [...filtered, "Connection", "close"];
        } else if (headers) {
          headers = Object.fromEntries(Object.entries(headers).filter(([name]) => name.toLowerCase() !== "connection"));
          headers.Connection = "close";
        }
        return statusMessage === undefined
          ? originalWriteHead.call(this, statusCode, headers)
          : originalWriteHead.call(this, statusCode, statusMessage, headers);
      };
    }
    if (managedShutdown && isShuttingDown()) {
      res.writeHead(503, { "Content-Type": "application/json", "Cache-Control": "no-store", Connection: "close", "Retry-After": "1" });
      res.end('{"error":{"code":"service_draining","message":"Service is restarting"}}');
      return;
    }
    const bodyLimit = INFERENCE_REQUEST_PATH.test(req.url || "") ? Math.min(httpBodyLimit, INFERENCE_REQUEST_BODY_BYTES) : httpBodyLimit;
    if (!guardHttpUpload(req, res, bodyLimit, httpBodyDeadline, aggregateLimit, upgradeLease)) return;
    // This server does not accept on-demand framework revalidation from
    // external clients. Keep these internal controls out of route handling.
    delete req.headers["x-prerender-revalidate"];
    delete req.headers["x-prerender-revalidate-if-generated"];
    // Static Asset URL Normalizer: fix encoded dynamic segments in _next/static
    // e.g. /_next/static/chunks/app/(dashboard)/dashboard/providers/%5Bid%5D/page-*.js
    // Browser encodes [ ] ( ) but disk files are decoded. Without this, ChunkLoadError 2134.
    // Whitelist-only decode to avoid %2F/%2E path-traversal over-decode.
    if (req.url?.startsWith("/_next/static/") && req.url.includes("%")) {
      // A URL round trip would also normalize encoded dot segments. Keep the
      // original path and query intact except for the six permitted escapes.
      const query = req.url.indexOf("?");
      const pathname = query === -1 ? req.url : req.url.slice(0, query);
      const decoded = pathname.replace(/%(?:28|29|5B|5D|7B|7D)/gi, decodeURIComponent);
      if (decoded !== pathname) req.url = query === -1 ? decoded : decoded + req.url.slice(query);
    }

    // Low-latency streaming tuning: disable Nagle's algorithm (TCP_NODELAY) and enable TCP Keep-Alive
    if (req.socket) {
      if (typeof req.socket.setNoDelay === "function") req.socket.setNoDelay(true);
      if (typeof req.socket.setKeepAlive === "function") req.socket.setKeepAlive(true, 30000);
      // Log unexpected client socket errors without leaking listeners across requests
      const onSocketError = (err) => {
        if (err && err.code !== "ECONNRESET" && err.code !== "EPIPE") {
          console.error("[Socket] Client socket error:", err.message);
        }
      };
      req.socket.once("error", onSocketError);

      // Bun runtime compatibility (#3559): Bun's node:http ServerResponse never emits
      // 'close' when a client disconnects mid-stream, so Next's signalFromNodeResponse
      // never aborts request.signal and upstream keeps billing indefinitely.
      // We safely bridge the raw TCP socket's 'close' event into res.emit('close')
      // strictly when res has NOT finished writing (!res.writableFinished && !res.writableEnded).
      // This triggers Next's createAbortController -> request.signal.abort() ->
      // streamController.handleDisconnect("client_aborted") -> upstream fetch abort.
      const onSocketClose = () => {
        if (!res.writableFinished && !res.writableEnded) {
          if (typeof res.emit === "function") {
            try { res.emit("close"); } catch {}
          }
          if (typeof res.destroy === "function") {
            try { res.destroy(); } catch {}
          }
        }
      };
      req.socket.once("close", onSocketClose);
      if (typeof req.once === "function") {
        req.once("aborted", onSocketClose);
      }

      if (typeof res.once === "function") {
        const cleanupListeners = () => {
          if (req.socket && typeof req.socket.removeListener === "function") {
            req.socket.removeListener("error", onSocketError);
            req.socket.removeListener("close", onSocketClose);
          }
          if (typeof req.removeListener === "function") {
            req.removeListener("aborted", onSocketClose);
          }
        };
        res.once("finish", cleanupListeners);
        res.once("close", cleanupListeners);
      }
    }

    // NOTE: Client abort is handled natively via request.signal (see src/sse/handlers/chat.js
    // and open-sse/handlers/chatCore.js clientSignal.addEventListener('abort')).
    // Do NOT attach destructive req.once('close', () => res.destroy()) here because IncomingMessage
    // emits 'close' as soon as the request body stream finishes reading, which prematurely terminates
    // pending POST bodies (e.g. login and chat completions) before request.json() can parse them.

    const socketIp = req.socket && req.socket.remoteAddress ? req.socket.remoteAddress : "";
    const xff = req.headers["x-forwarded-for"];
    const viaProxy = xff !== undefined || req.headers["x-real-ip"] !== undefined || req.headers["x-forwarded-host"] !== undefined
      || req.headers["x-forwarded-proto"] !== undefined || req.headers.forwarded !== undefined;
    const isLoopbackProxy = socketIp === "127.0.0.1" || socketIp === "::1" || socketIp === "::ffff:127.0.0.1";
    // Only a valid rightmost XFF address appended by the loopback proxy is
    // trusted. A lone X-Real-IP must not create attacker-controlled rate-limit
    // buckets. Keep viaProxy even when the address is unusable: the proxy's
    // loopback socket does not grant the remote caller local privileges.
    const lastHop = typeof xff === "string" ? xff.slice(xff.lastIndexOf(",") + 1).trim() : "";
    const proxyIp = isIP(lastHop) ? lastHop : "";
    const ip = isLoopbackProxy && proxyIp ? proxyIp : socketIp;
    delete req.headers["x-kitsune-router-real-ip"];
    delete req.headers["x-forwarded-for"];
    delete req.headers["x-real-ip"];
    delete req.headers["x-kitsune-router-via-proxy"];
    delete req.headers["x-kitsune-router-peer-token"];
    req.headers["x-kitsune-router-real-ip"] = ip;
    req.headers["x-kitsune-router-peer-token"] = PEER_TOKEN;
    if (viaProxy) {
      req.headers["x-kitsune-router-via-proxy"] = "1";
    }

    return handler(req, res);
  };
  const server = origCreate(...rest, wrapped);
  server.keepAliveTimeout = boundedInteger(process.env.KITSUNE_ROUTER_HTTP_KEEP_ALIVE_MS, 65000, 1000, 600000);
  server.headersTimeout = Math.max(66000, server.keepAliveTimeout + 1000);
  if (managedShutdown) {
    // A launcher may only announce its own listener, not a helper server
    // in this process or another application that won a race for the port.
    if (process.connected && typeof process.send === "function" && process.env.KITSUNE_ROUTER_LAUNCH_ADDRESS) {
      server.once("listening", () => {
        const bound = server.address();
        if (bound?.port === Number(process.env.PORT) && bound.address === process.env.KITSUNE_ROUTER_LAUNCH_ADDRESS &&
            !isShuttingDown() && process.connected && typeof process.send === "function") {
          process.send({ type: "kitsune-router:listening", port: bound.port }, () => {});
        }
      });
    }
    const sockets = new Set();
    const activeBySocket = new Map();
    server.on("connection", socket => {
      sockets.add(socket);
      socket.once("close", () => { sockets.delete(socket); activeBySocket.delete(socket); });
    });
    server.on("request", (req, res) => {
      const socket = req.socket;
      activeBySocket.set(socket, (activeBySocket.get(socket) || 0) + 1);
      let settled = false;
      const complete = () => {
        if (settled) return;
        settled = true;
        const active = Math.max(0, (activeBySocket.get(socket) || 1) - 1);
        if (active) activeBySocket.set(socket, active);
        else {
          activeBySocket.delete(socket);
          if (isShuttingDown() && !socket.destroyed) socket.end();
        }
      };
      res.once("finish", complete);
      res.once("close", complete);
    });
    const unregister = registerShutdownHook(`http-server-${++serverNumber}`, 20, ({ remainingMs }) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        for (const socket of sockets) socket.destroy();
        reject(new Error("HTTP_DRAIN_DEADLINE_EXCEEDED"));
      }, remainingMs);
      server.close(error => {
        clearTimeout(timer);
        if (error && error.code !== "ERR_SERVER_NOT_RUNNING") reject(error);
        else resolve();
      });
      server.closeIdleConnections?.();
    }));
    server.once("close", unregister);
  }
  const origEmit = server.emit;
  const maxH2cBody = boundedInteger(process.env.KITSUNE_ROUTER_H2C_MAX_BODY_BYTES, 16 * MEBIBYTE, 1, H2C_BUFFER_BUDGET);
  const h2cReadDeadline = boundedInteger(process.env.KITSUNE_ROUTER_H2C_READ_DEADLINE_MS, 30000, 100, 120000);
  let reservedUpgradeBytes = 0;
  // JBR 25 sends h2c upgrades that the HTTP/1.1 server would otherwise close.
  server.emit = function (event, ...eventArgs) {
    const [req, socket, head] = eventArgs;
    if (event !== "upgrade" || String(req.headers.upgrade || "").toLowerCase() !== "h2c") {
      return origEmit.call(this, event, ...eventArgs);
    }

    const reject = status => {
      socket.once("error", () => socket.destroy());
      const retry = status === "503 Service Unavailable" ? "Retry-After: 1\r\n" : "";
      socket.end(`HTTP/1.1 ${status}\r\n${retry}Connection: close\r\nContent-Length: 0\r\n\r\n`, () => socket.destroy());
    };
    const rawLength = req.headers["content-length"] ?? "0";
    const contentLength = Number(rawLength);
    if (req.headers["transfer-encoding"] || !/^\d+$/.test(rawLength) || !Number.isSafeInteger(contentLength)) {
      reject("400 Bad Request");
      return true;
    }
    const bodyLimit = INFERENCE_REQUEST_PATH.test(req.url || "") ? Math.min(httpBodyLimit, INFERENCE_REQUEST_BODY_BYTES) : httpBodyLimit;
    if (contentLength > Math.min(maxH2cBody, bodyLimit)) {
      reject("413 Content Too Large");
      return true;
    }
    if (reservedUpgradeBytes + contentLength > H2C_BUFFER_BUDGET) {
      reject("503 Service Unavailable");
      return true;
    }

    // Reserve before allocating the upgrade buffer. Transfer the same
    // reservation to the ordinary handler rather than charging it twice.
    let lease;
    if (aggregateLimit && contentLength) {
      lease = reserveUpload(aggregateLimit, contentLength, req.headers["content-encoding"], socket);
      if (!lease) {
        reject("503 Service Unavailable");
        return true;
      }
    }
    reservedUpgradeBytes += contentLength;
    let reserved = true;
    const release = () => {
      if (!reserved) return;
      reserved = false;
      reservedUpgradeBytes -= contentLength;
      socket.off("close", release);
    };
    socket.once("close", release);
    delete req.headers.upgrade;
    delete req.headers["http2-settings"];
    req.headers.connection = "close";

    // Bun hands off the parsed body on the original IncomingMessage. Node
    // hands it off as head bytes followed by raw socket reads.
    const reader = process.versions.bun ? req : socket;
    let body = Buffer.alloc(0);
    let received = 0;
    let timer;
    const serve = () => {
      // Replay the upgraded request through the existing HTTP/1.1 handler.
      const replay = new http.IncomingMessage(socket);
      Object.assign(replay, { method: req.method, url: req.url, headers: req.headers, complete: true });
      if (received) replay.push(body.subarray(0, contentLength));
      replay.push(null);
      replay.once("end", release);
      const res = new http.ServerResponse(replay);
      res.shouldKeepAlive = false;
      res.assignSocket(socket);
      // This is an upgraded socket: the ordinary HTTP parser no longer
      // owns response completion. Close-delimited async GETs require EOF,
      // but the last write must drain before destroying the transport.
      const abandon = () => {
        release();
        socket.destroy();
      };
      res.once("error", abandon);
      res.once("close", abandon);
      res.once("finish", () => {
        res.off("close", abandon);
        release();
        if (res.socket === socket) res.detachSocket(socket);
        if (!socket.destroyed) socket.end(() => socket.destroy());
      });
      Promise.resolve().then(() => wrapped(replay, res, lease)).catch(() => {
        console.error("Failed to downgrade h2c request");
        abandon();
      });
    };

    function stopReading() {
      clearTimeout(timer);
      reader.off("data", readBody);
      reader.off("end", onReaderClosed);
      reader.off("error", onReaderClosed);
      socket.off("close", stopReading);
    }
    function onReaderClosed() {
      stopReading();
      socket.destroy();
    }
    function readBody(chunk) {
      const length = Math.min(chunk.length, contentLength - received);
      const nextSize = received + length;
      if (nextSize > body.length) {
        // Grow only for actual received bytes and bound allocation even when
        // the sender splits the body into many tiny chunks.
        const grown = Buffer.allocUnsafe(Math.min(contentLength, Math.max(nextSize, body.length * 2, 4096)));
        body.copy(grown, 0, 0, received);
        body = grown;
      }
      chunk.copy(body, received, 0, length);
      received = nextSize;
      if (received === contentLength) {
        stopReading();
        serve();
      }
    }

    readBody(head);
    if (received < contentLength) {
      socket.once("close", stopReading);
      reader.once("end", onReaderClosed);
      reader.once("error", onReaderClosed);
      timer = setTimeout(() => {
        stopReading();
        reject("408 Request Timeout");
      }, h2cReadDeadline);
      timer.unref();
      reader.on("data", readBody);
      reader.resume();
    }
    return true;
  };
  return server;
};

if (require.main === module) {
  const standalone = path.join(__dirname, "server.js");
  if (fs.existsSync(standalone)) {
    require(standalone);
  } else {
    // Repo checkout has no standalone build next to us. `next start` builds its HTTP
    // server in-process, so the wrapper above still sanitizes every request.
    const nextBin = require.resolve("next/dist/bin/next");
    process.argv = [process.argv[0], nextBin, "start", ...process.argv.slice(2)];
    require(nextBin);
  }
}
