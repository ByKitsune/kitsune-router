// SOCKS4/SOCKS5 proxy support for the Undici dispatcher layer.
//
// validateProxyUrl accepts socks* schemes, but Undici's ProxyAgent only
// speaks HTTP CONNECT, so every SOCKS-routed request failed deep in the
// transport (decolua/9router#6117). This provides an Undici `connect`
// implementation that establishes a SOCKS tunnel first and wraps TLS for
// https origins, so SOCKS routes share the same pool accounting, timeouts
// and fail-closed semantics as HTTP-proxy routes.
import tls from "node:tls";
import { connect, isIP } from "node:net";
import { SocksClient } from "socks";
import { UPSTREAM_TCP_KEEPALIVE_INITIAL_DELAY_MS } from "../config/accountTransport.js";

export function isSocksProxyUrl(value) {
  return /^socks(?:4a?|5h?):\/\//i.test(String(value || ""));
}

function parseSocksProxy(url) {
  const parsed = new URL(url);
  if (!isSocksProxyUrl(parsed.href) || !parsed.hostname || parsed.port === "0") {
    throw new TypeError("Invalid SOCKS proxy URL");
  }
  const proxy = {
    host: parsed.hostname.replace(/^\[|\]$/g, ""),
    port: Number(parsed.port) || 1080,
    type: parsed.protocol.startsWith("socks5") ? 5 : 4,
  };
  if (parsed.username) {
    proxy.userId = decodeURIComponent(parsed.username);
    if (parsed.password) proxy.password = decodeURIComponent(parsed.password);
  }
  return proxy;
}

// Undici Agent `connect` option: (opts, callback) => void, callback(err, socket).
export function createSocksConnect(proxyUrl, connectTimeoutMs) {
  const proxy = parseSocksProxy(proxyUrl);
  return (opts, callback) => {
    const destination = {
      host: opts.hostname,
      port: Number(opts.port) || (opts.protocol === "https:" ? 443 : 80),
    };
    // Own the raw socket before the SOCKS handshake. Its built-in timeout
    // stops at CONNECT success and does not bound TLS to the final origin.
    let socket;
    let settled = false;
    const finish = error => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      socket?.removeListener("error", finish);
      socket?.removeListener("close", onClose);
      if (error) socket?.destroy();
      callback(error, error ? undefined : socket);
    };
    const onClose = () => finish(Object.assign(new Error("SOCKS connection closed during handshake"), {
      code: "ECONNRESET",
    }));
    const onAbort = () => finish(opts.signal.reason ?? new DOMException("Aborted", "AbortError"));
    const timer = setTimeout(() => finish(Object.assign(new Error("SOCKS connection timed out"), {
      code: "UND_ERR_CONNECT_TIMEOUT",
    })), connectTimeoutMs);
    timer.unref?.();
    if (opts.signal?.aborted) { onAbort(); return; }
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    try {
      socket = connect(proxy.port, proxy.host);
      socket.setKeepAlive(true, UPSTREAM_TCP_KEEPALIVE_INITIAL_DELAY_MS);
      socket.once("error", finish);
      socket.once("close", onClose);
      socket.once("connect", () => {
        if (settled) return;
        SocksClient.createConnection({
          proxy, command: "connect", destination, existing_socket: socket, timeout: connectTimeoutMs,
        }).then(() => {
          if (settled) return;
          if (opts.protocol !== "https:") { finish(null); return; }
          socket.removeListener("error", finish);
          socket.removeListener("close", onClose);
          const hostname = opts.servername || opts.hostname;
          socket = tls.connect({
            socket, host: opts.hostname,
            ...(isIP(hostname) ? {} : { servername: hostname }),
            checkServerIdentity: (_host, cert) => tls.checkServerIdentity(hostname, cert),
            ALPNProtocols: ["http/1.1"],
            rejectUnauthorized: true,
            ca: opts.ca, key: opts.key, cert: opts.cert,
          });
          socket.once("secureConnect", () => finish(null));
          socket.once("error", finish);
          socket.once("close", onClose);
        }).catch(finish);
      });
    } catch (error) { finish(error); }
  };
}
