import { createServer } from "node:http";
import { createRequire } from "node:module";
import { webcrypto } from "node:crypto";
import tls from "node:tls";
import { createConnection, createServer as createNetServer } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { Agent, Dispatcher1Wrapper, fetch as undiciFetch } from "undici/index.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createUpstreamTransportPool } from "../../open-sse/utils/transportPool.js";

const { authority, keyPair, x509 } = createRequire(import.meta.url)("../helpers/mitm-certificates.cjs");
const dispatcherFetch = process.versions.bun ? undiciFetch : globalThis.fetch;
const servers = new Set();
const sockets = new Set();
const managers = new Set();

function track(socket) {
  sockets.add(socket);
  socket.on("error", () => {});
  socket.once("close", () => sockets.delete(socket));
  return socket;
}

async function serve(handler = (_req, res) => res.end("ok")) {
  const server = createServer(handler);
  server.on("connection", track);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  servers.add(server);
  return { server, url: `http://127.0.0.1:${server.address().port}` };
}

function manager(config = {}) {
  const result = createUpstreamTransportPool({ connectionsPerOrigin: 1, ...config });
  managers.add(result);
  return result;
}

async function request(pool, url, options = {}, route = {}) {
  return dispatcherFetch(url, {
    signal: AbortSignal.timeout(2000),
    ...options,
    dispatcher: await pool.getDispatcher(route),
  });
}

async function until(predicate) {
  const deadline = Date.now() + 2000;
  while (!predicate() && Date.now() < deadline) await delay(5);
  expect(predicate()).toBe(true);
}

async function connectProxy(target, waitForDial) {
  const connects = [];
  const forwarded = [];
  const fixture = await serve((req, res) => {
    forwarded.push(req.url);
    res.writeHead(405).end();
  });
  fixture.server.on("connect", async (req, socket, head) => {
    connects.push({ authority: req.url, auth: req.headers["proxy-authorization"] });
    if (req.url !== "upstream.fixture.invalid:80") {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    if (waitForDial) await waitForDial();
    if (socket.destroyed) return;
    const upstream = track(createConnection(target.server.address().port, "127.0.0.1"));
    upstream.once("connect", () => {
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
    });
    socket.once("close", () => upstream.destroy());
    upstream.once("close", () => socket.destroy());
  });
  return { ...fixture, connects, forwarded };
}

afterEach(async () => {
  vi.restoreAllMocks();
  for (const pool of managers) await pool.close({ timeoutMs: 200 });
  managers.clear();
  const closing = [...servers].map(server => new Promise(resolve => server.close(resolve)));
  for (const socket of sockets) socket.destroy();
  await Promise.all(closing);
  servers.clear();
  await until(() => sockets.size === 0);
});

describe("managed upstream pools on real HTTP transports", () => {
  it("single-flights the default wrapper and reuses the actual sequential HTTP connection", async () => {
    const ports = [];
    const fixture = await serve((req, res) => { ports.push(req.socket.remotePort); res.end("reused"); });
    const pool = manager();
    const dispatchers = await Promise.all(Array.from({ length: 20 }, () => pool.getDispatcher()));
    expect(new Set(dispatchers).size).toBe(1);
    expect(dispatchers[0]).toBeInstanceOf(Dispatcher1Wrapper);
    for (let i = 0; i < 5; i++) expect(await (await request(pool, fixture.url)).text()).toBe("reused");
    expect(new Set(ports).size).toBe(1);
    expect(pool.stats()).toMatchObject({ initializations: 1, created: 1, requests: 5, poolHits: 4, active: 0, queued: 0, connectionsCreated: 1 });
  });

  it("concurrent first requests create only one origin pool and obey the connection bound", async () => {
    const ports = new Set();
    const fixture = await serve(async (req, res) => {
      ports.add(req.socket.remotePort);
      await delay(10);
      res.end("concurrent");
    });
    const pool = manager({ connectionsPerOrigin: 2 });
    const responses = await Promise.all(Array.from({ length: 12 }, () => request(pool, fixture.url).then(res => res.text())));
    expect(responses).toEqual(Array(12).fill("concurrent"));
    expect(ports.size).toBeLessThanOrEqual(2);
    expect(pool.stats()).toMatchObject({ initializations: 1, created: 1, completed: 12, active: 0, queued: 0 });
    expect(pool.stats().queuedPeak).toBeGreaterThan(0);
  });

  it("single-flights a real CONNECT dispatcher, tunnels HTTP, and isolates proxy credentials", async () => {
    const hosts = [];
    const target = await serve((req, res) => { hosts.push(req.headers.host); res.end("tunneled"); });
    const proxy = await connectProxy(target);
    const pool = manager();
    const route = { proxyUrl: proxy.url.replace("http://", "http://one:secret@") };
    const dispatchers = await Promise.all(Array.from({ length: 12 }, () => pool.getDispatcher(route)));
    expect(new Set(dispatchers).size).toBe(1);
    for (let i = 0; i < 3; i++) {
      expect(await (await request(pool, "http://upstream.fixture.invalid/path", {}, route)).text()).toBe("tunneled");
    }
    const other = { proxyUrl: proxy.url.replace("http://", "http://two:secret@") };
    expect(await pool.getDispatcher(other)).not.toBe(dispatchers[0]);
    expect(await (await request(pool, "http://upstream.fixture.invalid/path", {}, other)).text()).toBe("tunneled");
    expect(proxy.connects).toEqual([
      { authority: "upstream.fixture.invalid:80", auth: `Basic ${Buffer.from("one:secret").toString("base64")}` },
      { authority: "upstream.fixture.invalid:80", auth: `Basic ${Buffer.from("two:secret").toString("base64")}` },
    ]);
    expect(proxy.forwarded).toEqual([]);
    expect(hosts).toEqual(Array(4).fill("upstream.fixture.invalid"));
    expect(pool.stats()).toMatchObject({ created: 2, initializations: 1, active: 0, connectionsCreated: 2 });
    expect(JSON.stringify(pool.stats())).not.toMatch(/secret|one:|two:/);
  });

  it.each(["direct", "proxy"])("caps an upstream keep-alive extension without sending Connection: close (%s)", async kind => {
    const seen = [];
    const target = await serve((req, res) => {
      seen.push({ port: req.socket.remotePort, connection: req.headers.connection });
      res.writeHead(200, { Connection: "keep-alive", "Keep-Alive": "timeout=600" });
      res.write("chunk-");
      res.end("complete");
    });
    const proxy = kind === "proxy" ? await connectProxy(target) : null;
    const route = proxy ? { proxyUrl: proxy.url } : {};
    const url = proxy ? "http://upstream.fixture.invalid/refresh" : target.url;
    const pool = manager({ keepAliveTimeoutMs: 25, keepAliveMaxTimeoutMs: 60_000, poolIdleTimeoutMs: 5000 });
    const submit = async () => (await request(pool, url, { method: "POST", body: "payload" }, route)).text();
    expect(await submit()).toBe("chunk-complete");
    await until(() => pool.stats().pools[0]?.connected === 0);
    expect(await submit()).toBe("chunk-complete");
    expect(seen.map(item => item.connection)).toEqual(["keep-alive", "keep-alive"]);
    expect(seen[0].port).not.toBe(seen[1].port);
    if (proxy) expect(proxy.connects).toHaveLength(2);
  });

  it("fails a truncated chunked reply without repeating the POST or poisoning the next tunnel", async () => {
    const submissions = [];
    let first;
    const target = await serve(async (req, res) => {
      const bytes = [];
      for await (const chunk of req) bytes.push(chunk);
      submissions.push(Buffer.concat(bytes).toString());
      if (submissions.length === 1) {
        first = req.socket;
        res.writeHead(200, { "Transfer-Encoding": "chunked" });
        res.write("partial");
      } else res.end("second");
    });
    const proxy = await connectProxy(target);
    const pool = manager();
    const submit = body => request(pool, "http://upstream.fixture.invalid/refresh", { method: "POST", body }, { proxyUrl: proxy.url });
    const response = await submit("one");
    expect(response.status).toBe(200);
    const failure = expect(response.text()).rejects.toThrow();
    first.destroy();
    await failure;
    await until(() => pool.stats().active === 0);
    expect(submissions).toEqual(["one"]);
    expect(await (await submit("two")).text()).toBe("second");
    expect(submissions).toEqual(["one", "two"]);
    expect(proxy.connects).toHaveLength(2);
  });

  it("does not displace a live route when a different caller aborts during dispatcher acquisition", async () => {
    const target = await serve();
    const proxy = await connectProxy(target);
    const pool = manager({ maxProxyRoutes: 1 });
    const route = { proxyUrl: proxy.url };
    const url = "http://upstream.fixture.invalid/";
    await (await request(pool, url, {}, route)).text();
    const caller = new AbortController();
    const reason = new Error("cancelled before admission");
    const pending = pool.getDispatcher({ proxyUrl: "http://127.0.0.1:9", signal: caller.signal });
    caller.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(await (await request(pool, url, {}, route)).text()).toBe("ok");
    expect(proxy.connects).toHaveLength(1);
  });

  it("drops idle proxy route records, including unused dispatchers, without invalidating a retained caller", async () => {
    const target = await serve();
    const proxy = await connectProxy(target);
    const pool = manager({ poolIdleTimeoutMs: 30 });
    const dispatcher = await pool.getDispatcher({ proxyUrl: proxy.url });
    await pool.getDispatcher({ proxyUrl: proxy.url.replace("http://", "http://unused:synthetic@") });
    const fetch = () => dispatcherFetch("http://upstream.fixture.invalid/", { dispatcher, signal: AbortSignal.timeout(2000) });
    expect(await (await fetch()).text()).toBe("ok");
    await until(() => pool.stats().livePools === 0 && pool.stats().proxyRoutes === 0);
    expect(await (await fetch()).text()).toBe("ok");
    expect(proxy.connects).toHaveLength(2);
  });

  it("bounds proxy maps even with concurrent initialization for many distinct keys", async () => {
    const pool = manager({ maxProxyRoutes: 2 });
    await Promise.all(Array.from({ length: 30 }, (_, index) => pool.getDispatcher({ proxyUrl: `http://user${index}:synthetic@127.0.0.1:9` })));
    expect(pool.stats()).toMatchObject({ proxyRoutes: 2, livePools: 0, initializations: 1 });
  });

  it("retires an evicted origin without cutting its active stream or applying idle timeouts to it", async () => {
    let held;
    const first = await serve((_req, res) => { held = res; res.writeHead(200); res.write("first"); });
    const second = await serve();
    const pool = manager({ maxOriginsPerRoute: 1, maxLivePools: 3, poolIdleTimeoutMs: 20, keepAliveTimeoutMs: 10, keepAliveMaxTimeoutMs: 10 });
    const stream = await request(pool, first.url);
    const reader = stream.body.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("first");
    expect(await (await request(pool, second.url)).text()).toBe("ok");
    expect(pool.stats().pools).toEqual(expect.arrayContaining([expect.objectContaining({ retired: true, active: 1 })]));
    await delay(80);
    expect(held.destroyed).toBe(false);
    held.end("last");
    let text = "";
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    expect(text).toBe("last");
    reader.releaseLock();
    await until(() => pool.stats().active === 0 && pool.stats().drainingPools === 0);
  });

  it("retire-and-drains an evicted proxy while binding the new proxy to a different live pool", async () => {
    let held;
    const target = await serve((req, res) => {
      if (req.url === "/held") { held = res; res.write("held"); }
      else res.end("new-route");
    });
    const proxy = await connectProxy(target);
    const pool = manager({ maxProxyRoutes: 1, maxLivePools: 3 });
    const oldRoute = { proxyUrl: proxy.url };
    const nextRoute = { proxyUrl: proxy.url.replace("http://", "http://next:fixture@") };
    const stream = await request(pool, "http://upstream.fixture.invalid/held", {}, oldRoute);
    expect(await (await request(pool, "http://upstream.fixture.invalid/new", {}, nextRoute)).text()).toBe("new-route");
    expect(pool.stats()).toMatchObject({ proxyRoutes: 1, drainingPools: 1, active: 1 });
    expect(held.destroyed).toBe(false);
    held.end("-finished");
    expect(await stream.text()).toBe("held-finished");
    await until(() => pool.stats().drainingPools === 0);
    expect(proxy.connects).toHaveLength(2);
  });

  it("releases queued cancellation immediately, rejects overflow, and never sends cancelled work", async () => {
    let held;
    const paths = [];
    const fixture = await serve((req, res) => {
      paths.push(req.url);
      if (req.url === "/held") { held = res; res.write("held"); }
      else res.end(req.url);
    });
    const pool = manager({ maxQueuedPerOrigin: 1, maxQueuedTotal: 1 });
    const first = await request(pool, `${fixture.url}/held`);
    const ctrl = new AbortController();
    const reason = new Error("caller cancelled queue");
    const cancelled = request(pool, `${fixture.url}/cancelled`, { signal: ctrl.signal });
    const rejection = expect(cancelled).rejects.toBe(reason);
    await until(() => pool.stats().queued === 1);
    ctrl.abort(reason);
    await rejection;
    expect(pool.stats()).toMatchObject({ queued: 0, active: 1, cancelled: 1 });
    const next = request(pool, `${fixture.url}/next`);
    await until(() => pool.stats().queued === 1);
    await expect(request(pool, `${fixture.url}/overflow`)).rejects.toMatchObject({ cause: { code: "UPSTREAM_QUEUE_LIMIT" } });
    held.end("-done");
    expect(await first.text()).toBe("held-done");
    expect(await (await next).text()).toBe("/next");
    expect(paths).toEqual(["/held", "/next"]);
    expect(pool.stats()).toMatchObject({ queued: 0, active: 0, rejected: 1 });
  });

  it("bounds concurrent tunnel opens without holding the dial slot for an active stream", async () => {
    const held = [];
    const target = await serve((_req, res) => { held.push(res); res.write("streaming"); });
    const gates = [];
    const proxy = await connectProxy(target, () => new Promise(resolve => gates.push(resolve)));
    const pool = manager({ connectionsPerOrigin: 3, maxConnectingPerOrigin: 1 });
    const submit = () => request(pool, "http://upstream.fixture.invalid/chat", {}, { proxyUrl: proxy.url });
    const responses = Promise.all([submit(), submit(), submit()]);
    await until(() => gates.length === 1 && pool.stats().queued === 2);
    expect(proxy.connects).toHaveLength(1);
    for (let i = 0; i < 3; i++) {
      await until(() => gates.length === i + 1);
      gates[i]();
      await until(() => held.length === i + 1);
    }
    const streams = await responses;
    expect(pool.stats()).toMatchObject({ active: 3, queued: 0, pools: [{ connecting: 0 }] });
    for (const res of held) res.end("-done");
    expect(await Promise.all(streams.map(stream => stream.text()))).toEqual(Array(3).fill("streaming-done"));
  });

  it.each(["cancel", "timeout", "shutdown"])("releases a stalled proxy CONNECT on %s before an origin controller exists", async mode => {
    let dial;
    const proxy = await serve();
    proxy.server.on("connect", (_request, socket) => {
      dial = socket;
      socket.on("end", () => socket.end());
      socket.resume();
    });
    const pool = manager({ connectTimeoutMs: mode === "timeout" ? 150 : 10000 });
    const caller = new AbortController();
    const pending = request(pool, "http://upstream.fixture.invalid/chat", { signal: caller.signal }, { proxyUrl: proxy.url });
    const outcome = pending.catch(error => error);
    await until(() => !!dial);
    const reason = new Error("caller withdrew while opening proxy");
    if (mode === "cancel") caller.abort(reason);
    if (mode === "shutdown") await pool.close({ timeoutMs: 100 });
    const failure = await outcome;
    if (mode === "cancel") expect(failure).toBe(reason);
    else expect(failure.cause?.code).toBe(mode === "timeout" ? "UND_ERR_CONNECT_TIMEOUT" : "UPSTREAM_POOL_CLOSED");
    await until(() => dial.destroyed && pool.stats().active === 0);
  });

  it.each(["direct timeout", "proxy cancellation", "proxy shutdown"])("owns the initial TLS socket through %s", async mode => {
    let peer;
    let received;
    const hello = new Promise(resolve => { received = resolve; });
    const listener = createNetServer(socket => {
      peer = track(socket);
      socket.once("data", bytes => received(bytes[0]));
      socket.on("end", () => socket.end());
    });
    await new Promise(resolve => listener.listen(0, "127.0.0.1", resolve));
    servers.add(listener);
    const tlsUrl = `https://127.0.0.1:${listener.address().port}`;
    const direct = mode === "direct timeout";
    const pool = manager({ connectTimeoutMs: direct ? 150 : 10_000 });
    const caller = new AbortController();
    const reason = new Error("caller left before CONNECT");
    const outcome = request(pool, direct ? tlsUrl : "https://upstream.fixture.invalid/", { signal: caller.signal },
      direct ? {} : { proxyUrl: tlsUrl }).catch(error => error);
    expect(await Promise.race([hello, outcome])).toBe(22);
    if (mode === "proxy cancellation") caller.abort(reason);
    if (mode === "proxy shutdown") await pool.close({ timeoutMs: 100 });
    const failure = await outcome;
    if (mode === "proxy cancellation") expect(failure).toBe(reason);
    else expect(failure.cause?.code).toBe(direct ? "UND_ERR_CONNECT_TIMEOUT" : "UPSTREAM_POOL_CLOSED");
    await until(() => peer.destroyed && pool.stats().active === 0);
  });

  it.each(["127.0.0.1", "127.0.0.2"])("verifies the HTTPS proxy's IP SAN (%s) and only offers HTTP/1.1 for CONNECT", async ip => {
    const ca = await authority();
    const { keys, privateKey } = await keyPair();
    const certificate = await x509.X509CertificateGenerator.create({
      subject: "CN=synthetic proxy", issuer: ca.certificate.subjectName, publicKey: keys.publicKey, signingKey: ca.keys.privateKey,
      serialNumber: "12345678", notBefore: new Date("2020-01-01"), notAfter: new Date("2040-01-01"),
      extensions: [new x509.SubjectAlternativeNameExtension([{ type: "ip", value: ip }])],
    }, webcrypto);
    const handshakes = [];
    const listener = tls.createServer({
      key: privateKey.export({ type: "pkcs8", format: "pem" }), cert: certificate.toString("pem"),
      ALPNProtocols: ["h2", "http/1.1"],
    }, socket => {
      track(socket);
      socket.once("data", bytes => {
        handshakes.push({ alpn: socket.alpnProtocol, request: bytes.toString().split("\r\n")[0] });
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        socket.once("data", () => socket.end("HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok"));
      });
    });
    listener.on("tlsClientError", () => {});
    await new Promise(resolve => listener.listen(0, "127.0.0.1", resolve));
    servers.add(listener);
    const connect = tls.connect;
    vi.spyOn(tls, "connect").mockImplementation(options => connect({ ...options, ca: ca.cert }));
    const proxyUrl = `https://127.0.0.1:${listener.address().port}`;
    const response = request(manager(), "http://upstream.fixture.invalid/", {}, { proxyUrl });
    if (ip === "127.0.0.1") {
      expect(await (await response).text()).toBe("ok");
      expect(handshakes).toEqual([{ alpn: "http/1.1", request: "CONNECT upstream.fixture.invalid:80 HTTP/1.1" }]);
    } else {
      await expect(response).rejects.toMatchObject({ cause: { code: "UND_ERR_PRX_TLS" } });
      expect(handshakes).toEqual([]);
    }
  });

  it("closes a detached CONNECT tunnel when the caller leaves during TLS", async () => {
    let dial;
    let clientHello = false;
    const proxy = await serve();
    proxy.server.on("connect", (_request, socket) => {
      dial = socket;
      socket.on("end", () => socket.end());
      socket.on("data", bytes => { if (bytes[0] === 22) clientHello = true; });
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    });
    const pool = manager({ connectTimeoutMs: 10000 });
    const caller = new AbortController();
    const reason = new Error("caller left during proxied TLS");
    const pending = request(pool, "https://upstream.fixture.invalid/chat", { signal: caller.signal }, { proxyUrl: proxy.url });
    const failure = expect(pending).rejects.toBe(reason);
    await until(() => clientHello);
    caller.abort(reason);
    await failure;
    await until(() => dial.destroyed && pool.stats().active === 0);
  });

  it("finishes a rejected CONNECT even if the proxy leaves a chunked denial open", async () => {
    let dial;
    const proxy = await serve();
    proxy.server.on("connect", (_request, socket) => {
      dial = socket;
      socket.once("end", () => socket.end());
      socket.resume();
      socket.write("HTTP/1.1 502 Rejected\r\nTransfer-Encoding: chunked\r\n\r\n1\r\nx\r\n");
    });
    const pool = manager();
    const pending = request(pool, "http://upstream.fixture.invalid/chat", {}, { proxyUrl: proxy.url });
    await expect(pending).rejects.toMatchObject({ cause: { cause: { message: expect.stringContaining("502") } } });
    await until(() => dial?.destroyed && pool.stats().active === 0);
  });

  it("expires a waiting request at its own header budget and never sends it", async () => {
    let held;
    const paths = [];
    const fixture = await serve((req, res) => { paths.push(req.url); held = res; res.write("start"); });
    const pool = manager();
    const first = await request(pool, `${fixture.url}/first`);
    await expect(request(pool, `${fixture.url}/expired`, {}, { headersTimeoutMs: 50 }))
      .rejects.toMatchObject({ cause: { code: "UND_ERR_HEADERS_TIMEOUT" } });
    expect(pool.stats()).toMatchObject({ active: 1, queued: 0, headersTimedOut: 1 });
    held.end("-end");
    expect(await first.text()).toBe("start-end");
    expect(paths).toEqual(["/first"]);
  });

  it("keeps the same per-origin connection cap across LRU churn", async () => {
    let held;
    const visits = [];
    const a = await serve((req, res) => {
      visits.push(req.url);
      if (req.url === "/held") { held = res; res.write("held"); }
      else res.end("next");
    });
    const b = await serve();
    const pool = manager({ maxOriginsPerRoute: 1, maxLivePools: 3 });
    const first = await request(pool, `${a.url}/held`);
    await (await request(pool, b.url)).text();
    const next = request(pool, `${a.url}/next`);
    await until(() => pool.stats().queued === 1 || visits.length > 1);
    expect(visits).toEqual(["/held"]);
    held.end();
    expect(await first.text()).toBe("held");
    expect(await (await next).text()).toBe("next");
    expect(visits).toEqual(["/held", "/next"]);
  });

  it("keeps active cancellation attached after response headers", async () => {
    const fixture = await serve((_req, res) => res.write("start"));
    const pool = manager();
    const ctrl = new AbortController();
    const response = await request(pool, fixture.url, { signal: ctrl.signal });
    const reader = response.body.getReader();
    await reader.read();
    const pending = expect(reader.read()).rejects.toThrow();
    ctrl.abort(new Error("caller stopped streaming"));
    await pending;
    await until(() => pool.stats().active === 0);
    expect(pool.stats().cancelled).toBe(1);
  });

  it("rejects a new origin at the live-pool bound without destroying a held stream", async () => {
    let held;
    const first = await serve((_req, res) => { held = res; res.write("held"); });
    const second = await serve();
    const pool = manager({ maxOriginsPerRoute: 1, maxLivePools: 1 });
    const stream = await request(pool, first.url);
    await expect(request(pool, second.url)).rejects.toMatchObject({ cause: { code: "UPSTREAM_POOL_LIMIT" } });
    expect(pool.stats().livePools).toBe(1);
    expect(held.destroyed).toBe(false);
    held.end();
    await stream.text();
    await until(() => pool.stats().livePools === 0);
    expect(await (await request(pool, second.url)).text()).toBe("ok");
  });

  it("hands an idle pool slot to the next origin only after disposal, with bounded cancellable admission", async () => {
    const first = await serve();
    const visits = [];
    const second = await serve((req, res) => { visits.push(req.url); res.end(req.url); });
    const pool = manager({ maxLivePools: 1, maxQueuedPerOrigin: 2, maxQueuedTotal: 2 });
    await (await request(pool, first.url)).text();
    const originalClose = Agent.prototype.close;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    vi.spyOn(Agent.prototype, "close").mockImplementationOnce(async function () {
      await gate;
      return originalClose.call(this);
    });
    const caller = new AbortController();
    const reason = new Error("withdrawn before slot transfer");
    const cancelled = request(pool, `${second.url}/cancel`, { signal: caller.signal });
    const rejection = expect(cancelled).rejects.toBe(reason);
    const next = request(pool, `${second.url}/next`);
    try {
      await until(() => pool.stats().queued === 2);
      expect(pool.stats()).toMatchObject({ livePools: 1, readyPools: 0, active: 0 });
      await expect(request(pool, `${second.url}/overflow`)).rejects.toMatchObject({ cause: { code: "UPSTREAM_QUEUE_LIMIT" } });
      caller.abort(reason);
      await rejection;
      expect(pool.stats().queued).toBe(1);
      expect(visits).toEqual([]);
    } finally { release(); }
    expect(await (await next).text()).toBe("/next");
    expect(visits).toEqual(["/next"]);
    expect(pool.stats()).toMatchObject({ closed: 1, livePools: 1, readyPools: 1, queued: 0, active: 0 });
  });

  it("fails a waiting origin promptly if its predecessor cannot be disposed", async () => {
    const first = await serve();
    const visits = [];
    const second = await serve((req, res) => { visits.push(req.url); res.end(); });
    const pool = manager({ maxLivePools: 1 });
    await (await request(pool, first.url)).text();
    vi.spyOn(Agent.prototype, "close").mockRejectedValueOnce(new Error("close failed"));
    vi.spyOn(Agent.prototype, "destroy").mockRejectedValueOnce(new Error("destroy failed"));
    await expect(request(pool, second.url)).rejects.toMatchObject({ cause: { code: "UPSTREAM_POOL_LIMIT" } });
    expect(pool.stats()).toMatchObject({ livePools: 1, active: 0, queued: 0, disposalErrors: 2 });
    expect(visits).toEqual([]);
  });

  it("expires a reserved slot at the caller's header deadline and cancels its replacement on shutdown", async () => {
    const first = await serve();
    const visits = [];
    const second = await serve((req, res) => { visits.push(req.url); res.end(); });
    const pool = manager({ maxLivePools: 1, maxOriginsPerRoute: 1, maxQueuedTotal: 1 });
    await (await request(pool, first.url)).text();
    const originalClose = Agent.prototype.close;
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    vi.spyOn(Agent.prototype, "close").mockImplementationOnce(async function () {
      await gate;
      return originalClose.call(this);
    });
    let closing;
    try {
      await expect(request(pool, `${second.url}/expired`, {}, { headersTimeoutMs: 50 }))
        .rejects.toMatchObject({ cause: { code: "UND_ERR_HEADERS_TIMEOUT" } });
      expect(pool.stats().queued).toBe(0);
      const next = request(pool, `${second.url}/shutdown`);
      const rejection = expect(next).rejects.toMatchObject({ cause: { code: "UPSTREAM_POOL_CLOSED" } });
      await until(() => pool.stats().queued === 1);
      closing = pool.close();
      await rejection;
    } finally { release(); }
    expect(await closing).toMatchObject({ timedOut: false, livePools: 0, queued: 0 });
    expect(visits).toEqual([]);
  });

  it("expires idle pools and applies a runtime reuse-cap change only to new pools", async () => {
    let held;
    const fixture = await serve((req, res) => {
      if (req.url === "/held") { held = res; res.write("held"); }
      else res.end("ok");
    });
    const pool = manager({ poolIdleTimeoutMs: 25 });
    await (await request(pool, fixture.url)).text();
    await until(() => pool.stats().livePools === 0);
    const stream = await request(pool, `${fixture.url}/held`);
    expect(pool.configure({ keepAliveMaxTimeoutMs: 15, poolIdleTimeoutMs: 10 }).keepAliveMaxTimeoutMs).toBe(15);
    await delay(60);
    expect(held.destroyed).toBe(false);
    held.end();
    await stream.text();
    await until(() => pool.stats().livePools === 0);
  });

  it("enforces response-header deadlines at dispatch without turning them into active-stream idle deadlines", async () => {
    const hanging = await serve(() => {});
    const pool = manager({ headersTimeoutMs: 40 });
    const start = Date.now();
    await expect(request(pool, hanging.url)).rejects.toMatchObject({ cause: { code: "UND_ERR_HEADERS_TIMEOUT" } });
    expect(Date.now() - start).toBeLessThan(1000);
    await until(() => pool.stats().active === 0);
  });

  it("clears the dispatch header deadline once headers arrive and leaves a silent body alive", async () => {
    let held;
    const fixture = await serve((_req, res) => { held = res; res.write("headers-arrived"); });
    const pool = manager({ headersTimeoutMs: 40 });
    const response = await request(pool, fixture.url);
    await delay(120);
    expect(held.destroyed).toBe(false);
    expect(pool.stats().active).toBe(1);
    held.end("-finished");
    expect(await response.text()).toBe("headers-arrived-finished");
    expect(pool.stats().active).toBe(0);
  });

  it("awaits graceful close, rejects new work, and is idempotent", async () => {
    let held;
    const fixture = await serve((_req, res) => { held = res; res.write("held"); });
    const pool = manager();
    const stream = await request(pool, fixture.url);
    const body = stream.text();
    const closing = pool.close({ timeoutMs: 500 });
    expect(pool.close()).toBe(closing);
    await expect(pool.getDispatcher()).rejects.toMatchObject({ code: "UPSTREAM_POOL_CLOSED" });
    held.end("-end");
    expect(await body).toBe("held-end");
    expect(await closing).toMatchObject({ timedOut: false, active: 0, queued: 0, livePools: 0, closing: true });
  });

  it("cancels shutdown's queued work, destroys a hung body within the close deadline, and releases sockets", async () => {
    const fixture = await serve((_req, res) => res.write("hung"));
    const pool = manager();
    const stream = await request(pool, fixture.url);
    const reader = stream.body.getReader();
    await reader.read();
    const bodyFailure = expect(reader.read()).rejects.toThrow();
    const queued = request(pool, fixture.url);
    const queueFailure = expect(queued).rejects.toThrow();
    await until(() => pool.stats().queued === 1);
    const start = Date.now();
    const result = await pool.close({ timeoutMs: 100 });
    expect(Date.now() - start).toBeLessThan(400);
    await Promise.all([bodyFailure, queueFailure]);
    expect(result).toMatchObject({ timedOut: true, closing: true, queued: 0, forced: 1 });
    await until(() => pool.stats().livePools === 0 && pool.stats().active === 0);
  });

  it("catches asynchronous close rejection and awaits real destroy instead of leaking an unhandled promise", async () => {
    const fixture = await serve();
    const pool = manager();
    await (await request(pool, fixture.url)).text();
    const close = vi.spyOn(Agent.prototype, "close").mockRejectedValueOnce(new Error("synthetic async close rejection"));
    const result = await pool.close({ timeoutMs: 500 });
    close.mockRestore();
    expect(result).toMatchObject({ disposalErrors: 1, livePools: 0, active: 0 });
  });

  it("observes an asynchronous destroy failure, retries it at the deadline, and does not report a leaked pool as closed", async () => {
    const fixture = await serve();
    const pool = manager();
    await (await request(pool, fixture.url)).text();
    vi.spyOn(Agent.prototype, "close").mockRejectedValueOnce(new Error("synthetic close failure"));
    const destroy = vi.spyOn(Agent.prototype, "destroy").mockRejectedValueOnce(new Error("synthetic destroy failure"));
    const result = await pool.close({ timeoutMs: 200 });
    expect(destroy.mock.calls.filter(call => call.length === 1).map(([error]) => error?.code)).toEqual([
      "UPSTREAM_CLOSE_FAILED", "UPSTREAM_POOL_CLOSED",
    ]);
    expect(result).toMatchObject({ timedOut: true, disposalErrors: 2, livePools: 0, active: 0 });
  });
});
