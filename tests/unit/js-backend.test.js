import { afterEach, describe, expect, it } from "vitest";
import { connect } from "node:net";
import { once } from "node:events";
import { gzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { serveBackend } from "../../scripts/lib/backend.mjs";
import { routeTable } from "../../scripts/lib/route-table.mjs";

let relay, worker, proxy, origin;
const servers = handler => Bun.serve({ hostname: "127.0.0.1", port: 0, idleTimeout: 0, fetch: handler });
async function start(handler, env = {}) {
  worker = servers(handler);
  const source = pathToFileURL(resolve("scripts/lib/backend.mjs")).href;
  const code = 'import { serveBackend } from ' + JSON.stringify(source) + ';await serveBackend(0,"127.0.0.1:' + worker.port + '")';
  relay = Bun.spawn([process.execPath, "--no-env-file", "-e", code], {
    env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env }, stdout: "pipe", stderr: "pipe",
  });
  const line = new TextDecoder().decode((await relay.stdout.getReader().read()).value);
  origin = line.trim().split(" ").at(-1);
  expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
}

const send = (path, init = {}) => Bun.fetch(origin + path, {
  signal: AbortSignal.timeout(5000), redirect: "manual", proxy: false, ...init,
});
async function raw(target, headers = "Content-Length: 0", data = "", host = "127.0.0.1") {
  const socket = connect(Number(new URL(origin).port), "127.0.0.1");
  const signal = AbortSignal.timeout(5000);
  try {
    await once(socket, "connect", { signal });
    socket.write("POST " + target + " HTTP/1.1\r\nHost: " + host + "\r\n" + headers + "\r\nConnection: close\r\n\r\n" + data);
    const [chunk] = await once(socket, "data", { signal });
    return Number(chunk.toString().split(" ")[1]);
  } finally { socket.destroy(); }
}

afterEach(async () => {
  if (relay) {
    relay.kill("SIGTERM");
    const timer = setTimeout(() => relay.kill("SIGKILL"), 3000);
    try {
      expect(await relay.exited).toBe(0);
      expect(await new Response(relay.stderr).text()).toBe("");
    } finally { clearTimeout(timer); relay = undefined; }
  }
  await worker?.stop(true);
  await proxy?.stop(true);
  worker = proxy = undefined;
});

describe("loopback backend relay", () => {
  it("refuses any non-literal, remote, zero, self-referential or decorated destination", async () => {
    for (const backend of ["localhost:80", "0.0.0.0:80", "127.0.0.2:80", "203.0.113.10:1234", "127.0.0.1:0",
      "127.0.0.1:65536", "127.0.0.1:80", "127.0.0.1:81/other", "127.0.0.1:81@other.invalid", "http://127.0.0.1:81"]) {
      await expect(serveBackend(80, backend)).rejects.toThrow();
    }
  });

  it("forwards all declared methods and routes with the original query and byte body", async () => {
    const calls = [];
    await start(async request => {
      const url = new URL(request.url);
      calls.push([request.method, url.pathname + url.search, await request.text()]);
      return new Response("ok", { status: 202 });
    });
    for (const row of await routeTable()) {
      const path = row.path.split("/").map(token => token.startsWith("[...") ? "org/variant%2B1:generateContent"
        : token.startsWith("[") ? "mock%20value" : token).join("/");
      for (const method of row.methods) {
        const target = path + "?q=a+b&q=%2F%3D&empty=&lang=id";
        const body = ["POST", "PUT", "PATCH", "DELETE"].includes(method) ? "payload" : undefined;
        const response = await send(target, { method, body });
        expect(response.status, method + " " + target).toBe(202);
        await response.text();
        expect(calls.at(-1)).toEqual([method, target, body || ""]);
      }
    }
    expect(calls.length).toBeGreaterThan(200);
  }, 30000);

  it("preserves auth, multiple cookies and bytes while scrubbing hop headers and forged proxy claims", async () => {
    let received;
    const binary = new Uint8Array([0, 255, 13, 10, 97, 0, 128]);
    await start(async req => {
      received = req.headers;
      const headers = new Headers({
        connection: "x-remove-response", "x-remove-response": "private", "x-kitsune-router-peer-token": "hidden",
        "x-worker": "ok", "content-type": "application/octet-stream",
      });
      headers.append("set-cookie", "a=one; Path=/; HttpOnly");
      headers.append("set-cookie", "b=two; Path=/; SameSite=Lax");
      return new Response(await req.arrayBuffer(), { headers });
    });
    const response = await send("/api/v1/audio/transcriptions", { method: "POST", body: binary, headers: {
      cookie: "a=1; b=2", authorization: "Bearer fixture", "x-api-key": "fixture-key",
      connection: "x-remove-request, x-forwarded-for", "x-remove-request": "hidden",
      "x-forwarded-for": "192.0.2.4", "x-real-ip": "192.0.2.4", "x-forwarded-host": "other.invalid",
      "x-kitsune-router-peer-token": "forged", "x-kitsune-router-real-ip": "127.0.0.1",
      "x-kitsune-router-via-proxy": "forged", "proxy-authorization": "Bearer hidden",
    } });
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(binary);
    expect(received.get("cookie")).toBe("a=1; b=2");
    expect(received.get("authorization")).toBe("Bearer fixture");
    expect(received.get("x-api-key")).toBe("fixture-key");
    expect(received.get("x-forwarded-for")).toBe("127.0.0.1");
    for (const name of ["x-remove-request", "x-kitsune-router-peer-token", "x-kitsune-router-real-ip", "x-kitsune-router-via-proxy",
      "x-forwarded-host", "x-real-ip", "proxy-authorization"]) expect(received.get(name), name).toBeNull();
    expect(response.headers.get("x-remove-response")).toBeNull();
    expect(response.headers.get("x-kitsune-router-peer-token")).toBeNull();
    expect(response.headers.get("x-worker")).toBe("ok");
    expect(response.headers.getSetCookie()).toEqual(["a=one; Path=/; HttpOnly", "b=two; Path=/; SameSite=Lax"]);
  });

  it("ignores ambient proxies, leaves compressed bodies untouched and never follows redirects or resends POSTs", async () => {
    let caught = 0;
    proxy = servers(() => { caught++; return new Response("unexpected"); });
    const calls = [];
    const target = proxy.url.toString();
    const compressed = gzipSync("already compressed");
    await start(request => {
      calls.push(request.method);
      if (request.method === "POST") return new Response("redirect", { status: 307, headers: { location: target } });
      return new Response(compressed, { headers: { "content-encoding": "gzip" } });
    }, { HTTP_PROXY: target, http_proxy: target, HTTPS_PROXY: target, ALL_PROXY: target, NO_PROXY: "", no_proxy: "" });
    const response = await send("/api/login", { method: "POST", body: "form" });
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(target);
    expect(await response.text()).toBe("redirect");
    const asset = await send("/_next/static/app.js?build=a%2Fb", { decompress: false });
    expect(asset.headers.get("content-encoding")).toBe("gzip");
    expect(Buffer.from(await asset.arrayBuffer()).equals(compressed)).toBe(true);
    expect(calls).toEqual(["POST", "GET"]);
    expect(caught).toBe(0);
  });

  it("rejects absolute URLs, authority swaps, nonlocal hosts and dot normalization before the worker", async () => {
    let calls = 0;
    await start(() => { calls++; return new Response("unexpected"); });
    for (const path of ["http://remote.invalid/", "//remote.invalid/foo", "/v1/%2e%2e/x", "/v1/../x", "/bad\\x", "/x#fragment"]) {
      expect(await raw(path), path).toBe(400);
    }
    expect(await raw("/dashboard", "Content-Length: 0", "", "other.invalid")).toBe(400);
    expect(calls).toBe(0);
  });

  it("bounds declared and chunked uploads and times out an incomplete body without dispatching it", async () => {
    let calls = 0;
    await start(() => { calls++; return new Response("ok"); }, {
      KITSUNE_ROUTER_HTTP_MAX_BODY_BYTES: "8", KITSUNE_ROUTER_HTTP_BODY_DEADLINE_MS: "180",
    });
    expect(await raw("/slow", "Content-Length: 6", "12")).toBe(408);
    expect(await raw("/huge", "Content-Length: 9")).toBe(413);
    expect(await raw("/chunked", "Transfer-Encoding: chunked", "7\r\n1234567\r\n3\r\nabc\r\n0\r\n\r\n")).toBe(413);
    expect(calls).toBe(0);
    expect(await (await send("/responses", { method: "POST", body: "12345678" })).text()).toBe("ok");
    expect(calls).toBe(1);
  });

  it("streams SSE incrementally and stops upstream work on client disconnect", async () => {
    const cancelled = Promise.withResolvers();
    let input;
    await start(request => {
      request.signal.addEventListener("abort", () => cancelled.resolve(), { once: true });
      return new Response(new ReadableStream({
        start(controller) { input = controller; controller.enqueue(Buffer.from("data: 1\n\n")); },
        cancel() { cancelled.resolve(); },
      }), { headers: { "content-type": "text/event-stream" } });
    });
    const controller = new AbortController();
    const response = await send("/v1/chat/completions", { method: "POST", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]) });
    const reader = response.body.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: 1\n\n");
    input.enqueue(Buffer.from("data: 2\n\n"));
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("data: 2\n\n");
    controller.abort();
    await cancelled.promise;
  });

  it("returns a generic request ID and no local worker detail when unavailable", async () => {
    await start(() => new Response("unused"));
    await worker.stop(true);
    const response = await send("/v1/models?key=private");
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({ error: { code: "worker_unavailable", message: "The gateway worker is unavailable",
      type: "server_error", request_id: response.headers.get("x-request-id") } });
  });
});
