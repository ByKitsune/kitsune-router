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
