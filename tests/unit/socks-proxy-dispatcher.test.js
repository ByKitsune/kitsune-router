/**
 * SOCKS proxy dispatcher (decolua/9router#6117).
 *
 * Runs a minimal local SOCKS5 stub (no-auth and username/password) in front
 * of a local HTTP upstream and fetches through an Undici Agent wired with
 * createSocksConnect — the same connect used by the transport pool.
 */
import { createServer as createHttpServer } from "node:http";
import { connect as netConnect, createServer as createNetServer } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { Agent, fetch as undiciFetch } from "undici/index.js";
import { createSocksConnect, isSocksProxyUrl } from "../../open-sse/utils/socksProxy.js";
import { createUpstreamTransportPool } from "../../open-sse/utils/transportPool.js";

const cleanups = [];
afterEach(async () => {
  while (cleanups.length) {
    const cleanup = cleanups.pop();
    try { await cleanup(); } catch { /* already closed */ }
  }
});

function listen(server) {
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

async function startUpstream() {
  const server = createHttpServer((req, res) => {
    res.writeHead(200, { "Content-Type": "text/plain" });
    res.end(`ok:${req.url}`);
  });
  return listen(server);
}

// Minimal SOCKS5 server: greeting (+ optional user/pass), CONNECT with
// IPv4/domain targets, byte relay. `reject` replies rep=5 instead of connecting.
function startSocksStub({ username = null, reject = false } = {}) {
  const sockets = new Set();
  const server = createNetServer((socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
    let stage = "greeting";
    let upstream = null;
    socket.on("data", (chunk) => {
      if (stage === "greeting") {
        if (username) {
          socket.write(Buffer.from([5, 2]));
          stage = "auth";
        } else {
          socket.write(Buffer.from([5, 0]));
          stage = "request";
        }
        return;
      }
      if (stage === "auth") {
        // ver, ulen, user, plen, pass
        const ulen = chunk[1];
        const user = chunk.subarray(2, 2 + ulen).toString();
        const plen = chunk[2 + ulen];
        const pass = chunk.subarray(3 + ulen, 3 + ulen + plen).toString();
        socket.write(Buffer.from([1, user === username && pass === "secret" ? 0 : 1]));
        stage = "request";
        return;
      }
      if (stage === "request") {
        const atyp = chunk[3];
        let host;
        let offset;
        if (atyp === 1) {
          host = [...chunk.subarray(4, 8)].join(".");
          offset = 8;
        } else if (atyp === 3) {
          const len = chunk[4];
          host = chunk.subarray(5, 5 + len).toString();
          offset = 5 + len;
        } else {
          socket.destroy();
          return;
        }
        const port = chunk.readUInt16BE(offset);
        if (reject) {
          socket.write(Buffer.from([5, 5, 0, 1, 0, 0, 0, 0, 0, 0]));
          socket.end();
          return;
        }
        stage = "relay";
        upstream = netConnect(port, host, () => {
          socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          upstream.pipe(socket);
          socket.pipe(upstream);
        });
        upstream.on("error", () => socket.destroy());
        socket.once("close", () => upstream?.destroy());
      }
    });
    socket.on("error", () => upstream?.destroy());
  });
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    await new Promise((resolve) => server.close(resolve));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

async function fetchViaSocks(proxyUrl, targetUrl) {
  const agent = new Agent({ connect: createSocksConnect(proxyUrl, 5000) });
  cleanups.push(() => agent.close());
  const res = await undiciFetch(targetUrl, { dispatcher: agent });
  return { status: res.status, text: await res.text() };
}

describe("SOCKS dispatcher", () => {
  it("recognizes socks schemes", () => {
    expect(isSocksProxyUrl("socks5://127.0.0.1:1080")).toBe(true);
    expect(isSocksProxyUrl("socks5h://user:pass@proxy.example:1080")).toBe(true);
    expect(isSocksProxyUrl("socks4://127.0.0.1:1080")).toBe(true);
    expect(isSocksProxyUrl("http://127.0.0.1:8080")).toBe(false);
    expect(isSocksProxyUrl(null)).toBe(false);
  });

  it("tunnels through the configured SOCKS4a endpoint and keeps proxy credentials off the HTTP request", async () => {
    let authority;
    let request;
    const server = createNetServer(socket => {
      socket.on("error", () => {});
      let input = Buffer.alloc(0);
      socket.on("data", bytes => {
        input = Buffer.concat([input, bytes]);
        if (!authority) {
          const userEnd = input.indexOf(0, 8);
          const hostEnd = userEnd < 0 ? -1 : input.indexOf(0, userEnd + 1);
          if (hostEnd < 0) return;
          authority = {
            version: input[0], command: input[1], port: input.readUInt16BE(2),
            user: input.toString("utf8", 8, userEnd), host: input.toString("utf8", userEnd + 1, hostEnd),
          };
          input = Buffer.alloc(0);
          socket.write(Buffer.from([0, 90, 0, 0, 0, 0, 0, 0]));
          return;
        }
        if (!input.includes("\r\n\r\n")) return;
        request = input.toString();
        socket.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok");
      });
    });
    const port = await listen(server);
    const pool = createUpstreamTransportPool({ connectTimeoutMs: 500 });
    cleanups.push(() => pool.close({ timeoutMs: 200 }));
    const dispatcher = await pool.getDispatcher({ proxyUrl: `socks4a://synthetic@127.0.0.1:${port}` });
    const result = await undiciFetch("http://upstream.fixture.invalid:8080/chat", {
      dispatcher, signal: AbortSignal.timeout(2000),
    });
    expect(await result.text()).toBe("ok");
    expect(authority).toEqual({ version: 4, command: 1, port: 8080, user: "synthetic", host: "upstream.fixture.invalid" });
    expect(request).toContain("GET /chat HTTP/1.1");
    expect(request).not.toMatch(/synthetic|proxy-authorization/i);
  });

  it.each(["caller", "deadline"])("closes a stalled SOCKS5 greeting on %s cancellation", async mode => {
    let connected;
    let closed;
    const greeting = new Promise(resolve => { connected = resolve; });
    const disconnected = new Promise(resolve => { closed = resolve; });
    const server = createNetServer(socket => {
      socket.on("error", () => {});
      socket.once("data", connected);
      socket.once("close", closed);
      socket.on("end", () => socket.end());
    });
    const port = await listen(server);
    const pool = createUpstreamTransportPool({ connectTimeoutMs: mode === "caller" ? 10_000 : 150 });
    cleanups.push(() => pool.close({ timeoutMs: 200 }));
    const dispatcher = await pool.getDispatcher({ proxyUrl: `socks5h://127.0.0.1:${port}` });
    const caller = new AbortController();
    const reason = new Error("caller stopped during greeting");
    const pending = undiciFetch("http://upstream.fixture.invalid/", { dispatcher, signal: caller.signal }).catch(error => error);
    await greeting;
    if (mode === "caller") caller.abort(reason);
    const error = await pending;
    if (mode === "caller") expect(error).toBe(reason);
    else expect(error.cause?.code).toBe("UND_ERR_CONNECT_TIMEOUT");
    await disconnected;
    expect(pool.stats()).toMatchObject({ active: 0, queued: 0, pools: [{ connecting: 0 }] });
  });

  it("tunnels HTTP through a no-auth SOCKS5 proxy", async () => {
    const upstreamPort = await startUpstream();
    const socksPort = await startSocksStub();
    const { status, text } = await fetchViaSocks(
      `socks5://127.0.0.1:${socksPort}`,
      `http://127.0.0.1:${upstreamPort}/hello`,
    );
    expect(status).toBe(200);
    expect(text).toBe("ok:/hello");
  });

  it("tunnels HTTP through an authenticated SOCKS5 proxy", async () => {
    const upstreamPort = await startUpstream();
    const socksPort = await startSocksStub({ username: "alice" });
    const { status, text } = await fetchViaSocks(
      `socks5://alice:secret@127.0.0.1:${socksPort}`,
      `http://127.0.0.1:${upstreamPort}/auth`,
    );
    expect(status).toBe(200);
    expect(text).toBe("ok:/auth");
  });

  it("bounds TLS to the final origin after a successful SOCKS5 handshake", async () => {
    let sawClientHello = false;
    const origin = createNetServer(socket => {
      socket.on("error", () => {});
      socket.on("data", bytes => { if (bytes[0] === 22) sawClientHello = true; });
      socket.on("end", () => socket.end());
    });
    const port = await listen(origin);
    const proxy = await startSocksStub();
    const agent = new Agent({ connect: createSocksConnect(`socks5://127.0.0.1:${proxy}`, 150) });
    cleanups.push(() => agent.destroy());
    await expect(undiciFetch(`https://127.0.0.1:${port}/private`, {
      dispatcher: agent, signal: AbortSignal.timeout(1500),
    })).rejects.toMatchObject({ cause: { code: "UND_ERR_CONNECT_TIMEOUT" } });
    expect(sawClientHello).toBe(true);
  });

  it("fails the request when the SOCKS server rejects the connection (no direct fallback)", async () => {
    const upstreamPort = await startUpstream();
    const socksPort = await startSocksStub({ reject: true });
    await expect(fetchViaSocks(
      `socks5://127.0.0.1:${socksPort}`,
      `http://127.0.0.1:${upstreamPort}/blocked`,
    )).rejects.toThrow();
  });
});
