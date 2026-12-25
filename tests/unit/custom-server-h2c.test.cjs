const assert = require("node:assert/strict");
const http = require("node:http");
const net = require("node:net");
const test = require("node:test");

test("serves h2c POST requests as HTTP/1.1", async () => {
  const originalCreateServer = http.createServer;
  delete require.cache[require.resolve("../../custom-server.js")];
  require("../../custom-server.js");

  const server = http.createServer(async (req, res) => {
    assert.equal(req.url, "/v1/chat/completions");
    assert.equal(req.headers.upgrade, undefined);
    assert.equal(req.headers["http2-settings"], undefined);
    assert.equal(req.headers.connection, "close");
    const body = [];
    for await (const chunk of req) body.push(chunk);
    assert.equal(Buffer.concat(body).toString("utf8"), '{"model":"test","stream":true}');
    res.setHeader("Content-Type", "text/event-stream");
    res.end("data: [DONE]\n\n");
  });
  server.on("upgrade", (_req, socket) => socket.destroy());

  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const port = server.address().port;

    const response = await new Promise((resolve, reject) => {
      const chunks = [];
      const socket = net.createConnection({ host: "127.0.0.1", port }, () => {
        const body = '{"model":"test","stream":true}';
        socket.write([
          "POST /v1/chat/completions HTTP/1.1",
          `Host: 127.0.0.1:${port}`,
          "Connection: Upgrade, HTTP2-Settings",
          "Upgrade: h2c",
          "HTTP2-Settings: AAEAAEAAAAIAAAAAAAMAAAAAAAQBAAAAAAUAAEAAAAYABgAA",
          `Content-Length: ${Buffer.byteLength(body)}`,
          "Content-Type: application/json",
          "",
          "",
        ].join("\r\n"));
        setImmediate(() => socket.write(body));
      });
      socket.setTimeout(2_000, () => {
        socket.destroy();
        reject(new Error("h2c fallback response timed out"));
      });
      socket.on("data", (chunk) => chunks.push(chunk));
      socket.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      socket.on("error", reject);
    });

    assert.match(response, /^HTTP\/1\.1 200 OK\r\n/);
    assert.match(response, /\r\nContent-Type: text\/event-stream\r\n/i);
    assert.match(response, /\r\nConnection: close\r\n/i);
    assert.match(response, /\r\n\r\ndata: \[DONE\]\n\n$/);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    http.createServer = originalCreateServer;
  }
});

test("ends an asynchronous downgraded catalog GET after the last response byte", async () => {
  const original = http.createServer;
  delete require.cache[require.resolve("../../custom-server.js")];
  require("../../custom-server.js");
  const payload = JSON.stringify({ data: Array.from({ length: 1000 }, (_, i) => ({ id: `fixture/model-${i}`, object: "model" })) });
  const server = http.createServer(async (req, res) => {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(req.method, "GET");
    assert.equal(req.headers.upgrade, undefined);
    res.writeHead(200, { "Content-Type": "application/json" });
    res.write(payload.slice(0, 4096));
    await new Promise(resolve => setImmediate(resolve));
    res.end(payload.slice(4096));
  });
  server.on("upgrade", (_req, socket) => socket.destroy());
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const result = await new Promise((resolve, reject) => {
      const chunks = [];
      const socket = net.createConnection({ host: "127.0.0.1", port }, () => socket.write([
        "GET /v1/models HTTP/1.1", `Host: 127.0.0.1:${port}`, "Connection: Upgrade, HTTP2-Settings",
        "Upgrade: h2c", "HTTP2-Settings: AAEAAEAAAAIAAAAA", "", "",
      ].join("\r\n")));
      socket.setTimeout(2000, () => socket.destroy(new Error("No EOF after async GET")));
      socket.on("data", chunk => chunks.push(chunk));
      socket.once("error", reject);
      socket.once("end", () => resolve(Buffer.concat(chunks).toString()));
    });
    assert.match(result, /^HTTP\/1\.1 200 OK/i);
    assert.match(result, /\r\nConnection: close\r\n/i);
    const body = result.slice(result.indexOf("\r\n\r\n") + 4);
    const decoded = /transfer-encoding: chunked/i.test(result) ? body.split("\r\n").filter((_, i) => i % 2).join("") : body;
    assert.equal(decoded, payload);
  } finally {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    http.createServer = original;
  }
});

test("idle keep-alive applies only between requests, not during a delayed response", async () => {
  const original = http.createServer;
  const key = "KITSUNE_ROUTER_HTTP_KEEP_ALIVE_MS";
  const saved = process.env[key];
  delete require.cache[require.resolve("../../custom-server.js")];
  require("../../custom-server.js");
  process.env[key] = "1000";
  let calls = 0;
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "Content-Length": "4" });
    if (++calls === 1) res.end("fast");
    else setTimeout(() => res.end("slow"), 1200);
  });
  try {
    await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    const result = await new Promise((resolve, reject) => {
      const request = `GET /api/health HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: keep-alive\r\n\r\n`;
      const socket = net.createConnection({ host: "127.0.0.1", port }, () => socket.write(request));
      let response = "";
      let reused = false;
      let finished;
      socket.setTimeout(3700, () => socket.destroy(new Error("Idle keep-alive was not closed")));
      socket.on("data", chunk => {
        response += chunk.toString();
        if (!reused && response.endsWith("fast")) {
          reused = true;
          socket.write(request);
        }
        if (response.endsWith("slow")) finished = performance.now();
      });
      socket.once("error", reject);
      socket.once("end", () => resolve({ response, idle: performance.now() - finished }));
    });
    assert.equal(calls, 2);
    assert.match(result.response, /fastHTTP\/1\.1 200 [\s\S]*slow$/);
    assert.ok(result.idle >= 800, `idle socket closed early: ${result.idle}ms`);
  } finally {
    server.closeAllConnections?.();
    await new Promise(resolve => server.close(resolve));
    http.createServer = original;
    if (saved == null) delete process.env[key]; else process.env[key] = saved;
  }
});

test("applies a body limit and an absolute read deadline before handling h2c requests", async () => {
  const originalCreateServer = http.createServer;
  const maxBodyKey = "KITSUNE_ROUTER_H2C_MAX_BODY_BYTES";
  const deadlineKey = "KITSUNE_ROUTER_H2C_READ_DEADLINE_MS";
  const previous = [process.env[maxBodyKey], process.env[deadlineKey]];
  process.env[maxBodyKey] = "8";
  process.env[deadlineKey] = "250";
  delete require.cache[require.resolve("../../custom-server.js")];
  require("../../custom-server.js");
  let handled = 0;
  const server = http.createServer((req, res) => {
    handled++;
    req.resume();
    res.end("ok");
  });
  server.on("upgrade", (_req, socket) => socket.destroy());

  function upgrade(length, data = "") {
    const port = server.address().port;
    return new Promise((resolve, reject) => {
      const chunks = [];
      const socket = net.createConnection({ host: "127.0.0.1", port }, () => {
        socket.write([
          "POST /check HTTP/1.1",
          `Host: 127.0.0.1:${port}`,
          "Connection: Upgrade, HTTP2-Settings",
          "Upgrade: h2c",
          "HTTP2-Settings: AAEAAEAAAAIAAAAAAAMAAAAAAAQBAAAAAAUAAEAAAAYABgAA",
          `Content-Length: ${length}`,
          "",
          data,
        ].join("\r\n"));
      });
      socket.setTimeout(2_000, () => {
        socket.destroy();
        reject(new Error("h2c fixture exceeded its deadline"));
      });
      socket.on("data", (chunk) => chunks.push(chunk));
      socket.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      socket.on("error", reject);
    });
  }

  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    assert.match(await upgrade(9), /^HTTP\/1\.1 413 /);
    assert.match(await upgrade(2, "{"), /^HTTP\/1\.1 408 /);
    assert.equal(handled, 0);
    assert.match(await upgrade(2, "{}"), /^HTTP\/1\.1 200 /);
    assert.equal(handled, 1);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    http.createServer = originalCreateServer;
    for (const [index, key] of [maxBodyKey, deadlineKey].entries()) {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    }
  }
});

test("bounds ordinary request bodies while preserving streaming delivery", async () => {
  const originalCreateServer = http.createServer;
  const keys = ["KITSUNE_ROUTER_HTTP_MAX_BODY_BYTES", "KITSUNE_ROUTER_HTTP_BODY_DEADLINE_MS"];
  const previous = keys.map(key => process.env[key]);
  process.env[keys[0]] = "8";
  process.env[keys[1]] = "250";
  delete require.cache[require.resolve("../../custom-server.js")];
  require("../../custom-server.js");
  const received = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    try {
      for await (const chunk of req) chunks.push(chunk);
    } catch {
      return;
    }
    if (res.headersSent) return;
    received.push(Buffer.concat(chunks).toString());
    res.end(received.at(-1));
  });

  function request(headers, parts = []) {
    const port = server.address().port;
    return new Promise((resolve, reject) => {
      const response = [];
      const socket = net.createConnection({ host: "127.0.0.1", port }, () => {
        socket.write([
          "POST /v1/chat/completions HTTP/1.1",
          `Host: 127.0.0.1:${port}`,
          "Connection: close",
          ...headers,
          "",
          ...parts,
        ].join("\r\n"));
      });
      socket.setTimeout(2000, () => socket.destroy(new Error("HTTP fixture exceeded its deadline")));
      socket.on("data", chunk => response.push(chunk));
      socket.on("end", () => resolve(Buffer.concat(response).toString()));
      socket.on("error", reject);
    });
  }

  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    assert.match(await request(["Content-Length: 9"], [""]), /^HTTP\/1\.1 413 /);
    assert.match(await request(["Content-Length: 8"], ["short"]), /^HTTP\/1\.1 408 /);
    assert.match(await request(["Transfer-Encoding: chunked"], ["5", "hello", "4", "word", "0", "", ""]), /^HTTP\/1\.1 413 /);
    assert.match(await request(["Transfer-Encoding: chunked"], ["4", "hell", "4", "owrd", "0", "", ""]), /^HTTP\/1\.1 200 /);
    assert.deepEqual(received, ["hellowrd"]);
  } finally {
    await new Promise(resolve => server.close(resolve));
    http.createServer = originalCreateServer;
    for (const [index, key] of keys.entries()) {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    }
  }
});
