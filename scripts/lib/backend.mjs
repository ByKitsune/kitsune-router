// Single-hop HTTP relay for an operator-selected local worker. Bun's built-in
// http server exposes the original request target. Bun.serve's Request.url
// has already collapsed dot segments and removed absolute-form authorities.
import { createServer } from "node:http";
import { once } from "node:events";
import { canonicalPath } from "./route-table.mjs";

const loopback = "127.0.0.1";
const methods = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const hop = new Set([
  "connection", "upgrade", "keep-alive", "transfer-encoding", "te", "trailer",
  "proxy-authenticate", "proxy-authorization", "proxy-connection",
  "x-kitsune-router-peer-token", "x-kitsune-router-real-ip", "x-kitsune-router-via-proxy",
]);
const claimsPeer = name => name === "forwarded" || name === "x-real-ip" || name.startsWith("x-forwarded-");
const localHost = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d{1,5})?$/i;

function limit(name, fallback, min, max) {
  const n = Number(process.env[name]);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : fallback;
}

function failure(res, status, code, message) {
  if (res.destroyed || res.writableEnded) return;
  if (res.headersSent) { res.destroy(); return; }
  const id = crypto.randomUUID();
  const type = status >= 500 ? "server_error" : "invalid_request_error";
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "x-request-id": id, connection: "close" });
  res.end(JSON.stringify({ error: { code, message, type, request_id: id } }));
}

function connectionFields(value) {
  return new Set((value || "").toLowerCase().split(",").map(key => key.trim()));
}

function requestHeaders(req, ip) {
  const headers = new Headers();
  const listed = connectionFields(req.headers.connection);
  let forwarded = false;
  // Check forwarding claims before dropping fields nominated by Connection.
  // A proxy hop must never become eligible for a worker's local-login bypass.
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    const name = req.rawHeaders[i].toLowerCase();
    if (claimsPeer(name)) { forwarded = true; continue; }
    if (hop.has(name) || listed.has(name) || name === "content-length" || name === "expect" || name === "host") continue;
    headers.append(name, req.rawHeaders[i + 1]);
  }
  headers.set("host", req.headers.host);
  if (forwarded || listed.has("origin")) headers.set("x-forwarded-for", ip);
  return headers;
}

function responseHeaders(upstream, res) {
  const listed = connectionFields(upstream.get("connection"));
  for (const [name, value] of upstream) {
    if (hop.has(name) || listed.has(name) || name === "set-cookie" || claimsPeer(name)) continue;
    res.setHeader(name, value);
  }
  const cookies = upstream.getSetCookie();
  if (cookies.length && !listed.has("set-cookie")) res.setHeader("set-cookie", cookies);
}

// Buffer only a bounded upload. Do not dispatch even a partial request until
// its body has passed the size, completion and deadline checks.
function upload(req, res, max, deadline) {
  return new Promise(resolve => {
    const chunks = [];
    let bytes = 0;
    let settled = false;
    function finish(body, ...error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.off("data", consume);
      chunks.length = 0;
      if (error.length) {
        failure(res, ...error);
        req.resume();
      }
      resolve(body);
    }
    function consume(chunk) {
      if (bytes + chunk.length > max) return finish(null, 413, "request_body_too_large", "Request body too large");
      bytes += chunk.length;
      chunks.push(chunk);
    }
    const timer = setTimeout(() => finish(null, 408, "request_body_timeout", "Request body read timed out"), deadline);
    req.once("aborted", () => finish(null));
    req.once("error", () => finish(null, 400, "invalid_body", "Incomplete request body"));
    req.once("end", () => {
      if (settled) return;
      if (req.headers["content-length"] !== undefined && Number(req.headers["content-length"]) !== bytes) {
        finish(null, 400, "invalid_body", "Incomplete request body");
      } else if (chunks.length > 1) finish(Buffer.concat(chunks, bytes));
      else finish(chunks[0]);
    });
    req.on("data", consume);
  });
}

function relay(origin) {
  const ceiling = limit("KITSUNE_ROUTER_HTTP_MAX_BODY_BYTES", 128 << 20, 1, 512 << 20);
  const deadline = limit("KITSUNE_ROUTER_HTTP_BODY_DEADLINE_MS", 30000, 100, 120000);
  return async (req, res) => {
    const controller = new AbortController();
    const { signal } = controller;
    res.on("error", () => controller.abort());
    res.once("close", () => { if (!res.writableFinished) controller.abort(); });
    try {
      const ip = req.socket.remoteAddress;
      if (ip !== loopback && ip !== "::ffff:127.0.0.1") return failure(res, 403, "not_local", "Expected a local peer");
      if (!localHost.test(req.headers.host || "")) return failure(res, 400, "invalid_host", "Expected a loopback host");
      if (!methods.has(req.method) || req.headers.upgrade) return failure(res, 405, "unsupported_method", "Unsupported HTTP method");
      const raw = req.url;
      const path = raw.split("?", 1)[0];
      if (!raw.startsWith("/") || raw.startsWith("//") || path.includes("\\") || raw.includes("#")
          || !URL.canParse(origin + raw) || new URL(origin + raw).pathname !== path) {
        return failure(res, 400, "invalid_url", "Invalid request path");
      }
      const max = /^\/api\/v1(?:beta)?(?:\/|$)/.test(canonicalPath(path)) ? Math.min(32 << 20, ceiling) : ceiling;
      if (Number(req.headers["content-length"]) > max) return failure(res, 413, "request_body_too_large", "Request body too large");
      const headers = requestHeaders(req, ip);
      const body = await upload(req, res, max, deadline);
      if (body === null || signal.aborted) return;
      if (body && (req.method === "GET" || req.method === "HEAD")) return failure(res, 400, "invalid_body", "Unexpected request body");

      // Explicit false disables Bun's HTTP_PROXY and HTTPS_PROXY discovery.
      // One fetch, no redirect following, decompression or pooled socket retry.
      const upstream = await Bun.fetch(origin + raw, {
        method: req.method, headers, body, signal, proxy: false, redirect: "manual",
        decompress: false, keepalive: false, timeout: false,
      });
      responseHeaders(upstream.headers, res);
      res.writeHead(upstream.status);
      if (!upstream.body || req.method === "HEAD") { res.end(); return; }
      for await (const chunk of upstream.body) {
        if (signal.aborted) return;
        if (!res.write(chunk)) await once(res, "drain", { signal });
      }
      res.end();
    } catch {
      if (!signal.aborted) failure(res, 502, "worker_unavailable", "The gateway worker is unavailable");
    }
  };
}

export async function serveBackend(port, backend) {
  const worker = typeof backend === "string" && /^127\.0\.0\.1:(\d{1,5})$/.exec(backend);
  const destination = worker && Number(worker[1]);
  if (!destination || destination > 65535) throw new Error("Expected --backend 127.0.0.1:PORT");
  if (!Number.isInteger(port) || port < 0 || port > 65535 || destination === port) {
    throw new Error("Expected a different loopback listening port");
  }
  const server = createServer(relay("http://" + loopback + ":" + destination));
  server.listen(port, loopback);
  await once(server, "listening");
  const listening = server.address().port;
  if (listening === destination) {
    server.close();
    throw new Error("Expected a different loopback listening port");
  }
  console.log("Kitsune Bun relay listening on http://127.0.0.1:" + listening);
  await new Promise(resolve => {
    function shutdown() {
      process.off("SIGINT", shutdown);
      process.off("SIGTERM", shutdown);
      resolve();
    }
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });
  const force = setTimeout(() => server.closeAllConnections(), 15000);
  try { await new Promise(resolve => server.close(resolve)); }
  finally { clearTimeout(force); }
}
