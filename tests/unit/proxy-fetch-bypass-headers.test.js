import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import https from "node:https";
import tls from "node:tls";
import dns from "node:dns/promises";
import { createRequire } from "node:module";

const { authority, leaf } = createRequire(import.meta.url)("../helpers/mitm-certificates.cjs");

/**
 * Bug: the MITM DNS bypass branch in `createBypassRequest` returned response
 * headers as a bare Map and omitted `arrayBuffer()`. Downstream code passes
 * the headers straight into `new Response(...)` (github.js, combo.js, codex.js)
 * — Map is not a valid HeadersInit, so the call throws on every Cursor /
 * GitHub Copilot / Antigravity call when DNS bypass is hit. The Cursor
 * executor also calls `response.arrayBuffer()` directly.
 *
 * These tests drive `createBypassRequest` against a local HTTPS server.
 * Trust the fixture CA only at the TLS boundary for the relevant request.
 */

const HOST = "127.0.0.1";

const fixtureHost = "pinned.fixture.invalid";
let fixtureCertificate;

function startServer(handler, certificate = fixtureCertificate) {
  return new Promise((resolve) => {
    const sockets = new Set();
    const server = https.createServer(certificate, handler);
    server.on("connection", (sock) => {
      sockets.add(sock);
      sock.on("close", () => sockets.delete(sock));
    });
    server.listen(0, HOST, () => {
      const { port } = server.address();
      resolve({
        port,
        close: () =>
          new Promise((res) => {
            for (const s of sockets) s.destroy();
            server.close(() => res());
          }),
      });
    });
  });
}

describe("proxyFetch MITM bypass — response shape (#3514)", () => {
  let server;
  let __testing;
  let prevEnv;
  let fixtureCA;

  async function trustedBypass(input, options) {
    const url = new URL(input);
    url.hostname = fixtureHost;
    const connect = tls.connect;
    const spy = vi.spyOn(tls, "connect").mockImplementation(opts => connect({ ...opts, ca: fixtureCA.cert }));
    try { return await __testing.createBypassRequest(url, HOST, options); }
    finally { spy.mockRestore(); }
  }

  beforeAll(async () => {
    prevEnv = {
      NODE_ENV: process.env.NODE_ENV,
      JWT_SECRET: process.env.JWT_SECRET,
    };
    process.env.NODE_ENV = "test";
    process.env.JWT_SECRET ||= "test-jwt-secret-please-do-not-use-in-prod-0123456789";

    fixtureCA = await authority();
    fixtureCertificate = await leaf(fixtureCA, fixtureHost);
    server = await startServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        const payload = JSON.stringify({ received: body.length, ok: true });
        res.writeHead(200, {
          "Content-Type": "application/json",
          "X-Custom-Header": "test-value",
          "Set-Cookie": ["a=1", "b=2"],
        });
        res.end(payload);
      });
    });

    const mod = await import("open-sse/utils/proxyFetch.js");
    __testing = mod.__testing;
  });

  afterAll(async () => {
    if (server) await server.close();
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it("rejects the untrusted fixture certificate", async () => {
    const url = new URL(`https://${HOST}:${server.port}/untrusted`);
    await expect(__testing.createBypassRequest(url, HOST, { method: "POST" }))
      .rejects.toThrow(/self-signed|certificate/i);
  });

  it("returns a real Headers instance usable with `new Response(...)`", async () => {
    const url = new URL(`https://${HOST}:${server.port}/v1/messages`);
    const res = await trustedBypass(url, { method: "POST", body: "ping" });

    expect(res.headers).toBeInstanceOf(Headers);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(res.headers.get("x-custom-header")).toBe("test-value");

    // Constructing a Response must not throw — this is the exact shape the
    // GitHub executor / combo.js / codex.js handlers hand back. A bare Map
    // throws "Invalid header object" inside the Response constructor.
    expect(() => new Response("body", { headers: res.headers })).not.toThrow();
    await res.text();
  });

  it("exposes arrayBuffer() for callers like the Cursor executor", async () => {
    const url = new URL(`https://${HOST}:${server.port}/v1/chat`);
    const res = await trustedBypass(url, { method: "POST", body: "hi" });
    const buf = Buffer.from(await res.arrayBuffer());
    expect(buf.length).toBeGreaterThan(0);
    expect(JSON.parse(buf.toString())).toEqual({ received: 2, ok: true });
  });

  it("text() and json() agree on the same bytes", async () => {
    const url = new URL(`https://${HOST}:${server.port}/v1/models`);
    const res = await trustedBypass(url, { method: "POST" });
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ received: 0, ok: true });
  });

  it("preserves multi-value headers (e.g. Set-Cookie)", async () => {
    const url = new URL(`https://${HOST}:${server.port}/v1/messages`);
    const res = await trustedBypass(url, { method: "POST" });
    const cookies = res.headers.getSetCookie?.() ?? [res.headers.get("set-cookie")];
    expect(cookies).toEqual(expect.arrayContaining(["a=1", "b=2"]));
    await res.text();
  });

  it("honors AbortSignal by destroying the in-flight socket", async () => {
    // Hang the server: never respond.
    const hanging = await startServer(() => { /* hang */ });

    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);

    const url = new URL(`https://${HOST}:${hanging.port}/hang`);
    await expect(
      trustedBypass(url, { method: "POST", body: "x", signal: controller.signal })
    ).rejects.toThrow();

    await hanging.close();
  });

  it("keeps caller cancellation attached through a real pinned-DNS TLS response body", async () => {
    const hanging = await startServer((_req, res) => res.write("first"));
    const ctrl = new AbortController();
    try {
      const response = await trustedBypass(`https://${fixtureHost}:${hanging.port}/stream`, { signal: ctrl.signal });
      const reader = response.body.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toBe("first");
      const pending = expect(reader.read()).rejects.toThrow();
      ctrl.abort(new Error("caller stopped bypass body"));
      await pending;
      reader.releaseLock();
    } finally { await hanging.close(); }
  });

  it("enforces a full-body deadline after headers, not just an idle connect timeout", async () => {
    const hanging = await startServer((_req, res) => res.write("first"));
    try {
      const response = await trustedBypass(`https://${fixtureHost}:${hanging.port}/deadline`, { requestTimeoutMs: 100 });
      await expect(response.text()).rejects.toThrow(/deadline/);
    } finally { await hanging.close(); }
  });

  it("rejects a pre-header deadline without an unhandled socket error or pending promise", async () => {
    const hanging = await startServer(() => {});
    try {
      await expect(trustedBypass(`https://${fixtureHost}:${hanging.port}/deadline`, {
        method: "GET", requestTimeoutMs: 100,
      })).rejects.toThrow(/deadline/);
    } finally { await hanging.close(); }
  });

  it("does not replay a POST after the local TLS peer accepted its body and dropped the connection", async () => {
    const hostname = "api2.cursor.sh";
    const ca = await authority();
    const certificate = await leaf(ca, hostname);
    const submissions = [];
    const peer = await startServer(async req => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      submissions.push(Buffer.concat(chunks).toString());
      req.socket.destroy();
    }, certificate);
    const connect = tls.connect;
    const trust = vi.spyOn(tls, "connect").mockImplementation(options => {
      expect(options.rejectUnauthorized).not.toBe(false);
      return connect({ ...options, ca: ca.cert });
    });
    const { proxyAwareFetch } = await import("open-sse/utils/proxyFetch.js");
    const lookup = vi.spyOn(dns.Resolver.prototype, "resolve4").mockResolvedValue([HOST]);
    const state = globalThis[Symbol.for("kitsunerouter.proxy-fetch.v1")];
    const fallback = vi.spyOn(state, "original").mockRejectedValue(new Error("offline fallback trap"));
    for (const key of ["ALL_PROXY", "HTTPS_PROXY", "all_proxy", "https_proxy", "DISABLE_MITM_BYPASS"]) {
      vi.stubEnv(key, "");
    }
    globalThis.__mitmBypassCooldown.delete(hostname);
    try {
      await expect(proxyAwareFetch(`https://${hostname}:${peer.port}/offline-submit`, {
        method: "POST", body: "fixture-job", signal: AbortSignal.timeout(2000),
      })).rejects.toMatchObject({ code: "UPSTREAM_DELIVERY_UNCONFIRMED" });
      expect(submissions).toEqual(["fixture-job"]);
      expect(fallback).not.toHaveBeenCalled();
    } finally {
      globalThis.__mitmBypassCooldown.delete(hostname);
      lookup.mockRestore();
      fallback.mockRestore();
      trust.mockRestore();
      vi.unstubAllEnvs();
      await peer.close();
    }
  });

  it("bounds outstanding pinned DNS work and propagates caller cancellation without direct fallback", async () => {
    const hostname = "daily-cloudcode-pa.googleapis.com";
    const { configureUpstreamPools, getUpstreamPoolStats, proxyAwareFetch } = await import("open-sse/utils/proxyFetch.js");
    const settings = getUpstreamPoolStats().settings;
    configureUpstreamPools({ connectionsPerOrigin: 2, maxConnectingPerOrigin: 1 });
    const caller = new AbortController();
    const reason = new Error("caller left during pinned DNS");
    let entered;
    const pending = new Promise(resolve => { entered = resolve; });
    const lookup = vi.spyOn(dns.Resolver.prototype, "resolve4").mockImplementation(() => {
      entered();
      return new Promise(() => {});
    });
    const fallback = vi.spyOn(globalThis[Symbol.for("kitsunerouter.proxy-fetch.v1")], "original").mockRejectedValue(new Error("fallback trap"));
    for (const key of ["ALL_PROXY", "HTTPS_PROXY", "all_proxy", "https_proxy", "DISABLE_MITM_BYPASS"]) vi.stubEnv(key, "");
    globalThis.__mitmBypassCooldown.delete(hostname);
    const url = `https://${hostname}/fixture`;
    try {
      const first = proxyAwareFetch(url, { method: "POST", signal: caller.signal, body: "{}" });
      const failure = expect(first).rejects.toBe(reason);
      await pending;
      await expect(proxyAwareFetch(url, { method: "POST", body: "{}" })).rejects.toMatchObject({ code: "UPSTREAM_POOL_LIMIT" });
      caller.abort(reason);
      await failure;
      expect(lookup).toHaveBeenCalledOnce();
      expect(fallback).not.toHaveBeenCalled();
      expect(getUpstreamPoolStats().excluded.mitmBypass.active).toBe(0);
    } finally {
      caller.abort(reason);
      globalThis.__mitmBypassCooldown.delete(hostname);
      lookup.mockRestore();
      fallback.mockRestore();
      vi.unstubAllEnvs();
      configureUpstreamPools(settings);
    }
  });

  it("retains the native Request upload and keeps pinned streams alive past the header budget", async () => {
    const hostname = "q.us-east-1.amazonaws.com";
    const ca = await authority();
    const certificate = await leaf(ca, hostname);
    const requests = [];
    let stream;
    const peer = await startServer(async (req, res) => {
      const chunks = [];
      for await (const bytes of req) chunks.push(bytes);
      requests.push({ method: req.method, key: req.headers["x-key"], bytes: Buffer.concat(chunks) });
      if (req.method === "GET") res.end("ok");
      else { stream = res; res.write("first"); }
    }, certificate);
    const connect = tls.connect;
    const trust = vi.spyOn(tls, "connect").mockImplementation(options => {
      expect(options.rejectUnauthorized).not.toBe(false);
      return connect({ ...options, ca: ca.cert });
    });
    const lookup = vi.spyOn(dns.Resolver.prototype, "resolve4").mockResolvedValue([HOST]);
    const { proxyAwareFetch } = await import("open-sse/utils/proxyFetch.js");
    const state = globalThis[Symbol.for("kitsunerouter.proxy-fetch.v1")];
    const fallback = vi.spyOn(state, "original").mockRejectedValue(new Error("offline fallback trap"));
    for (const key of ["ALL_PROXY", "HTTPS_PROXY", "all_proxy", "https_proxy", "DISABLE_MITM_BYPASS"]) vi.stubEnv(key, "");
    globalThis.__mitmBypassCooldown.delete(hostname);
    try {
      const url = `https://${hostname}:${peer.port}/stream`;
      expect(await (await proxyAwareFetch(url)).text()).toBe("ok");
      const body = Uint8Array.from([0, 1, 255]);
      const response = await proxyAwareFetch(new Request(url, {
        method: "POST", headers: { "x-key": "synthetic" }, body, signal: AbortSignal.timeout(2000),
      }), { upstreamHeadersTimeoutMs: 150 });
      await new Promise(resolve => setTimeout(resolve, 200));
      stream.end("-last");
      expect(await response.text()).toBe("first-last");
      expect(requests).toEqual([
        { method: "GET", key: undefined, bytes: Buffer.alloc(0) },
        { method: "POST", key: "synthetic", bytes: Buffer.from(body) },
      ]);
      expect(fallback).not.toHaveBeenCalled();
    } finally {
      globalThis.__mitmBypassCooldown.delete(hostname);
      trust.mockRestore();
      lookup.mockRestore();
      fallback.mockRestore();
      vi.unstubAllEnvs();
      await peer.close();
    }
  });

  it("returns a cancellable standard Response and explicitly reports bypass as unpooled", async () => {
    const hanging = await startServer((_req, res) => res.write("body"));
    const { getUpstreamPoolStats } = await import("open-sse/utils/proxyFetch.js");
    const previousDeadline = Date.now() + 1000;
    while (getUpstreamPoolStats().excluded.mitmBypass.active && Date.now() < previousDeadline) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    try {
      const response = await trustedBypass(`https://${fixtureHost}:${hanging.port}/cancel`);
      expect(response).toBeInstanceOf(Response);
      expect(getUpstreamPoolStats().excluded.mitmBypass).toMatchObject({ pooled: false, active: 1 });
      await response.body.cancel();
      const deadline = Date.now() + 1000;
      while (getUpstreamPoolStats().excluded.mitmBypass.active && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      expect(getUpstreamPoolStats().excluded.mitmBypass.active).toBe(0);
    } finally { await hanging.close(); }
  });

  it("pins the dial to the chosen IP but verifies the requested hostname and sends its SNI", async () => {
    const hostname = "pinned.fixture.invalid";
    const ca = await authority();
    const pems = await leaf(ca, hostname);
    const received = [];
    const fixture = https.createServer({ key: pems.key, cert: pems.cert }, (req, res) => {
      received.push({ sni: req.socket.servername, host: req.headers.host });
      res.end("verified");
    });
    const sockets = new Set();
    fixture.on("connection", socket => {
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
    });
    await new Promise(resolve => fixture.listen(0, HOST, resolve));
    const connect = tls.connect;
    const spy = vi.spyOn(tls, "connect").mockImplementation(options => {
      expect(options.host).toBe(HOST);
      expect(options.rejectUnauthorized).toBe(true);
      return connect({ ...options, ca: ca.cert });
    });
    try {
      const response = await __testing.createBypassRequest(new URL(`https://${hostname}:${fixture.address().port}/verified`), HOST);
      expect(await response.text()).toBe("verified");
      await expect(__testing.createBypassRequest(new URL(`https://wrong.fixture.invalid:${fixture.address().port}/rejected`), HOST))
        .rejects.toThrow(/Hostname|altnames|certificate/i);
      expect(received).toEqual([{ sni: hostname, host: `${hostname}:${fixture.address().port}` }]);
    } finally {
      spy.mockRestore();
      const closing = new Promise(resolve => fixture.close(resolve));
      for (const socket of sockets) socket.destroy();
      await closing;
    }
  });
});
