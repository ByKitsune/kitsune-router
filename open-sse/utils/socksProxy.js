// SOCKS4/SOCKS5 proxy support for the Undici dispatcher layer.
//
// validateProxyUrl accepts socks* schemes, but Undici's ProxyAgent only
// speaks HTTP CONNECT, so every SOCKS-routed request failed deep in the
// transport (decolua/9router#6117). This provides an Undici `connect`
// implementation that establishes a SOCKS tunnel first and wraps TLS for
// https origins, so SOCKS routes share the same pool accounting, timeouts
// and fail-closed semantics as HTTP-proxy routes.
import tls from "node:tls";
import { SocksClient } from "socks";

export function isSocksProxyUrl(value) {
  return /^socks[45]h?:\/\//i.test(String(value || ""));
}

function parseSocksProxy(url) {
  const parsed = new URL(url);
  const proxy = {
    host: parsed.hostname,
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
    SocksClient.createConnection({
      proxy,
      command: "connect",
      destination,
      ...(connectTimeoutMs > 0 ? { timeout: connectTimeoutMs } : {}),
    }).then(({ socket }) => {
      if (opts.protocol !== "https:") {
        callback(null, socket);
        return;
      }
      const tlsSocket = tls.connect({
        socket,
        servername: opts.servername || opts.hostname,
        ALPNProtocols: opts.ALPNProtocols,
        ca: opts.ca,
        key: opts.key,
        cert: opts.cert,
        rejectUnauthorized: opts.rejectUnauthorized,
      });
      tlsSocket.once("secureConnect", () => callback(null, tlsSocket));
      tlsSocket.once("error", callback);
    }).catch(callback);
  };
}
