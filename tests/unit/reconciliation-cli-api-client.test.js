import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const filename = new URL("../../cli/src/cli/api/client.js", import.meta.url);
const source = fs.readFileSync(filename, "utf8");
const MACHINE_ID = "fixture-cli-machine-id";
const CLI_SECRET = "fixture-cli-shared-secret-not-real";
const PRIVATE = "private-response-canary";
let home;
const servers = new Set();
const sockets = new Set();

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), "reconciliation-cli-home-"));
  fs.mkdirSync(path.join(home, "auth"));
  fs.writeFileSync(path.join(home, "machine-id"), MACHINE_ID);
  fs.writeFileSync(path.join(home, "auth", "cli-secret"), CLI_SECRET, { mode: 0o600 });
});

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const socket of sockets) socket.destroy();
  await Promise.all([...servers].map(server => new Promise(resolve => server.close(resolve))));
  servers.clear();
  fs.rmSync(home, { recursive: true, force: true });
});

async function listen(server) {
  servers.add(server);
  server.on("connection", socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {}); // Client cancellation may reset the fixture socket.
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return server.address().port;
}

// Isolate the module's identity cache without replacing Bun's transport, OS
// interfaces or installation-secret reader. The wire peer is always disposable.
function loadClient(port, fetcher = fetch) {
  const fixture = { exports: {} };
  vm.runInNewContext(source, {
    module: fixture, fetch: fetcher, TextDecoder, AbortController, URL, setTimeout, clearTimeout,
    require(name) {
      if (name === "../../../hooks/dataDirectory") return { resolveDataDirectory: () => home };
      if (name === "../../../hooks/installationIdentity") return require("../../cli/hooks/installationIdentity.js");
      if (name === "node:os") return os;
      if (name === "node:net") return net;
      throw new Error(`Unexpected dependency: ${name}`);
    },
  }, { filename: filename.pathname });
  fixture.exports.configure({ host: "127.0.0.1", port });
  return fixture.exports;
}

async function rawPeer(send) {
  return listen(net.createServer(socket => socket.once("data", () => send(socket))));
}

function rawResponse(headers, body, status = "200 OK") {
  return `HTTP/1.1 ${status}\r\nConnection: close\r\n${headers}\r\n\r\n${body}`;
}

async function promptly(promise) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Pending CLI operation")), 1000); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

const jsonHeader = "Content-Type: application/json";
const valid = '{"connections":[]}';

describe("CLI API response lifecycle on a real Bun socket (#4832)", () => {
  it.each([
    ["before headers", ""],
    ["headers only", rawResponse(`${jsonHeader}\r\nContent-Length: 100`, "")],
    ["partial JSON", rawResponse(`${jsonHeader}\r\nContent-Length: 100`, '{"connections":[')],
    ["parseable but truncated", rawResponse(`${jsonHeader}\r\nContent-Length: 100`, valid)],
    ["unfinished chunk", rawResponse(`${jsonHeader}\r\nTransfer-Encoding: chunked`, `30\r\n${valid}`)],
    ["missing terminal chunk", rawResponse(`${jsonHeader}\r\nTransfer-Encoding: chunked`, `${valid.length.toString(16)}\r\n${valid}\r\n`)],
  ])("settles a disconnect %s without accepting partial JSON", async (_name, response) => {
    const api = loadClient(await rawPeer(socket => socket.end(response)));
    expect(await promptly(api.getProviders())).toMatchObject({ success: false, error: expect.stringMatching(/^Network error:/) });
  });

  it("preserves split UTF-8 in vendor JSON, with a synthetic local token and no proxy forwarding", async () => {
    let forwarded = false;
    const proxy = await listen(http.createServer((_req, res) => { forwarded = true; res.writeHead(403).end(); }));
    for (const key of ["HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"]) vi.stubEnv(key, `http://127.0.0.1:${proxy}`);
    for (const key of ["NO_PROXY", "no_proxy"]) vi.stubEnv(key, "");
    let seen;
    const data = { connections: [{ name: "東京" }] };
    const json = Buffer.from(JSON.stringify(data));
    const split = json.indexOf("東") + 1;
    let finish;
    const port = await listen(http.createServer((req, res) => {
      seen = { url: req.url, method: req.method, headers: req.headers };
      res.writeHead(200, { "Content-Type": 'Application/Vnd.Router+JSON; Charset = "UTF-8"' });
      finish = () => res.end(json.subarray(split));
      res.write(json.subarray(0, split));
    }));
    const api = loadClient(port, async (...args) => {
      const response = await fetch(...args);
      finish();
      return response;
    });
    expect(await promptly(api.getProviders())).toEqual({ success: true, data, statusCode: 200 });
    expect(forwarded).toBe(false);
    expect(seen).toMatchObject({ method: "GET", url: "/api/providers", headers: { "content-type": "application/json" } });
    expect(seen.headers["x-kitsune-router-cli-token"]).toBe("658f6080f5e9bc03");
    expect(seen.headers.authorization).toBeUndefined();
    expect(fs.readFileSync(path.join(home, "auth", "cli-secret"), "utf8")).toBe(CLI_SECRET);
  });

  it("returns a local setup error without sending a request or replacing existing files", async () => {
    let requests = 0;
    const port = await rawPeer(socket => { requests++; socket.end(); });
    const target = path.join(home, "auth", "cli-secret");
    fs.writeFileSync(target, "");
    expect(await loadClient(port).getProviders()).toMatchObject({ success: false, error: expect.stringMatching(/local CLI authentication/) });
    expect(requests).toBe(0);
    expect(fs.statSync(target).size).toBe(0);
  });

  it("rejects remote destinations, unsafe path segments and pre-cancelled work before dispatch", async () => {
    const transport = vi.fn(() => { throw new Error("No external network permitted"); });
    const api = loadClient(20128, transport);
    for (const host of ["remote.example", "localhost.invalid", "127.0.0.1@remote.example", "192.0.2.13"]) {
      api.configure({ host });
      expect((await api.getApiKeys()).success).toBe(false);
    }
    api.configure({ host: "127.0.0.1", protocol: "file:" });
    expect((await api.getApiKeys()).success).toBe(false);
    api.configure({ protocol: "http:" });
    for (const id of ["..", "../settings", "key?secret", "%2e%2e", "\u0000"]) {
      expect((await api.deleteApiKey(id)).success).toBe(false);
    }
    expect(await api.getProviders({ signal: AbortSignal.abort(PRIVATE) })).toEqual({ success: false, error: "Request cancelled" });
    expect(transport).not.toHaveBeenCalled();
  });

  it.each([
    ["302 Found", `Location: /login?token=${PRIVATE}`, /redirect/i],
    ["307 Temporary Redirect", `Location: /api/settings?secret=${PRIVATE}`, /redirect/i],
    ["401 Unauthorized", "Content-Type: text/html", /authentication/i],
    ["403 Forbidden", jsonHeader, /denied/i],
    ["429 Too Many Requests", "Content-Length: 0", /HTTP 429/],
    ["503 Unavailable", jsonHeader, /HTTP 503/],
    ["206 Partial Content", jsonHeader, /partial/i],
    ["200 OK", "Content-Type: text/html", /JSON/],
    ["200 OK", "Content-Type: text/event-stream", /JSON/],
    ["200 OK", "Content-Type: application/json; charset=iso-8859-1", /JSON/],
    ["200 OK", `Content-Length: ${64 * 1024 * 1024}`, /size limit/],
  ])("reports %s %s from the headers and releases the socket without waiting for an error body", async (status, headers, expected) => {
    let requests = 0;
    const closed = Promise.withResolvers();
    const port = await rawPeer(socket => {
      requests++;
      socket.once("close", closed.resolve);
      socket.write(rawResponse(headers, status.startsWith("429") ? "" : PRIVATE, status));
    });
    const result = await promptly(loadClient(port).getProviders());
    expect(result).toMatchObject({ success: false, statusCode: parseInt(status), error: expect.stringMatching(expected) });
    expect(JSON.stringify(result)).not.toContain(PRIVATE);
    await promptly(closed.promise);
    expect(requests).toBe(1);
  });

  it.each([
    ["", /empty/i], ["   ", /parse/], [`{\"key\":\"${PRIVATE}\"`, /parse/], ["null", /invalid/i], ["[]", /invalid/i],
    ['{"connections":{}}', /invalid/i], ['{"connections":[null]}', /invalid/i], ['{"success":false}', /rejected/i],
    [JSON.stringify({ error: { message: PRIVATE } }), /rejected/i],
    [JSON.stringify({ error: `${PRIVATE}\u001b[31m` }), /rejected/i],
  ])("distinguishes complete but invalid data from disconnection: %s", async (body, expected) => {
    const port = await rawPeer(socket => socket.end(rawResponse(jsonHeader, body)));
    const result = await promptly(loadClient(port).getProviders());
    expect(result).toMatchObject({ success: false, error: expect.stringMatching(expected), statusCode: 200 });
    expect(JSON.stringify(result)).not.toContain(PRIVATE);
  });

  it("rejects a malformed UTF-8 string even if a lossy decoder could parse the object", async () => {
    const port = await rawPeer(socket => socket.end(Buffer.concat([
      Buffer.from(rawResponse(jsonHeader, '{"connections":[{"name":"')), Buffer.from([0xff]), Buffer.from('"}]}'),
    ])));
    expect(await promptly(loadClient(port).getProviders())).toMatchObject({ success: false, error: expect.stringMatching(/UTF-8/) });
  });

  it("accepts legacy JSON without a media type and permits bodyless deletes, not missing list data", async () => {
    let count = 0;
    const port = await rawPeer(socket => socket.end(count++ === 0 ? rawResponse("Content-Length: " + valid.length, valid)
      : rawResponse("Content-Length: 0", "", "204 No Content")));
    const api = loadClient(port);
    expect((await api.getProviders()).data).toEqual({ connections: [] });
    expect(await api.deleteApiKey("item")).toEqual({ success: true, statusCode: 204, data: {} });
    expect(await api.getProviders()).toMatchObject({ success: false, statusCode: 204 });
  });

  it.each(["before headers", "while trickling"])('bounds a request %s and closes the transport', async phase => {
    const closed = Promise.withResolvers();
    const port = await rawPeer(socket => {
      socket.once("close", closed.resolve);
      if (phase === "before headers") return;
      socket.write(rawResponse(`${jsonHeader}\r\nTransfer-Encoding: chunked`, "1\r\n{\r\n"));
      const interval = setInterval(() => socket.write("1\r\n \r\n"), 10);
      socket.once("close", () => clearInterval(interval));
    });
    const api = loadClient(port);
    expect(await promptly(api.getProviders({ timeoutMs: 150 }))).toEqual({ success: false, error: "Request timeout" });
    await promptly(closed.promise);
  });

  it("cancels an in-progress chunked body without cancelling another request or exposing the reason", async () => {
    const ready = Promise.withResolvers();
    const closed = Promise.withResolvers();
    let count = 0;
    const port = await rawPeer(socket => {
      if (count++) return socket.end(rawResponse(jsonHeader, valid));
      socket.once("close", closed.resolve);
      socket.write(rawResponse(`${jsonHeader}\r\nTransfer-Encoding: chunked`, "1\r\n{\r\n"));
    });
    const api = loadClient(port, async (...args) => {
      const response = await fetch(...args);
      ready.resolve();
      return response;
    });
    const controller = new AbortController();
    const pending = api.getProviders({ signal: controller.signal });
    await promptly(ready.promise);
    const other = api.getProviders();
    controller.abort(new Error(PRIVATE));
    expect(await promptly(pending)).toEqual({ success: false, error: "Request cancelled" });
    await promptly(closed.promise);
    expect((await promptly(other)).data).toEqual({ connections: [] });
    expect(count).toBe(2);
  });

  it("sends a sparse JSON PATCH once and keeps the supplied values immutable", async () => {
    const writes = [];
    const port = await listen(http.createServer(async (req, res) => {
      let body = "";
      for await (const chunk of req) body += chunk;
      writes.push({ method: req.method, url: req.url, body: JSON.parse(body), length: Number(req.headers["content-length"]) });
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ node: { id: "team", name: "東京", apiType: "responses" } }));
    }));
    const patch = Object.freeze({ name: "東京", updatedAt: "snapshot" });
    const api = loadClient(port);
    expect((await api.updateProviderNode("team", patch)).data.node.apiType).toBe("responses");
    expect(writes).toEqual([{ method: "PATCH", url: "/api/provider-nodes/team", body: patch, length: Buffer.byteLength(JSON.stringify(patch)) }]);
  });

  it("uses the reviewed provider version and requires an acknowledged deletion", async () => {
    const paths = [];
    const port = await listen(http.createServer((req, res) => {
      paths.push(req.url);
      res.writeHead(paths.length === 1 ? 409 : 200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(paths.length === 3 ? { success: true } : { note: PRIVATE }));
    }));
    const api = loadClient(port);
    const version = "2026-12-28T10:30:00+05:30";
    const stale = await api.deleteProviderNode("team", version);
    expect(stale).toMatchObject({ success: false, statusCode: 409 });
    expect(JSON.stringify(stale)).not.toContain(PRIVATE);
    expect((await api.deleteProviderNode("team", version)).success).toBe(false);
    expect((await api.deleteProviderNode("team", version)).success).toBe(true);
    expect((await api.deleteProviderNode("bad/prefix", version)).success).toBe(false);
    expect(paths).toHaveLength(3);
    for (const path of paths) {
      const url = new URL(path, "http://localhost");
      expect(url.pathname).toBe("/api/provider-nodes/team");
      expect(url.searchParams.getAll("updatedAt")).toEqual([version]);
    }
  });

  it("does not replay an ambiguous key creation or print a response fragment", async () => {
    let requests = 0;
    const port = await rawPeer(socket => {
      requests++;
      socket.end(rawResponse(`${jsonHeader}\r\nContent-Length: 500`, `{"key":"${PRIVATE}"}`));
    });
    const result = await promptly(loadClient(port).createApiKey("New key"));
    expect(result.success).toBe(false);
    expect(JSON.stringify(result)).not.toContain(PRIVATE);
    expect(requests).toBe(1);
  });

  it("preserves device authorization polling and the provider-specific loopback callback", async () => {
    const redirects = [];
    const port = await listen(http.createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      if (req.url.endsWith("/poll")) return res.end(JSON.stringify({ success: false, error: "slow_down", pending: true }));
      if (req.url.endsWith("/device-code")) {
        return res.end(JSON.stringify({ device_code: PRIVATE, verification_uri: "https://login.invalid/", user_code: "abc\x1b[1m" }));
      }
      const redirectUri = new URL(req.url, "http://localhost").searchParams.get("redirect_uri");
      redirects.push(redirectUri);
      res.end(JSON.stringify({ authUrl: "https://login.invalid/", redirectUri }));
    }));
    const api = loadClient(port);
    expect(await api.pollOAuthToken("github", { deviceCode: "test" })).toMatchObject({ success: false, error: "slow_down", pending: true });
    expect(await api.getOAuthDeviceCode("github")).toEqual({ success: false, error: "Invalid API response", statusCode: 200 });
    expect((await api.getOAuthAuthUrl("codex")).success).toBe(true);
    expect((await api.getOAuthAuthUrl("claude")).success).toBe(true);
    expect(redirects).toEqual(["http://localhost:1455/auth/callback", `http://localhost:${port}/callback`]);
  });
});
