import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { createSecureServer } from "node:http2";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import certificates from "../helpers/mitm-certificates.cjs";
import { fetchImageAsBase64 } from "../../open-sse/translator/concerns/image.js";

const HOST = "images.example";
const PUBLIC_IP = "93.184.216.34";
const PNG = Buffer.from("iVBORw0KGgo=", "base64");
let ca;

// Exercise the actual pinned lookup, mapping only its approved destination to
// our TLS fixture. Keep Undici's connector, ALPN, hostname and CA checks real.
function loopback(_host, options, callback) {
  if (options.all) callback(null, [{ address: "127.0.0.1", family: 4 }]);
  else callback(null, "127.0.0.1", 4);
}

vi.mock("node:dns/promises", () => ({ lookup: async () => [{ address: PUBLIC_IP, family: 4 }] }));
vi.mock("undici/index.js", async importOriginal => {
  const actual = await importOriginal();
  return {
    ...actual,
    Agent: class extends actual.Agent {
      constructor(options) {
        super({
          ...options,
          connect: {
            ...options.connect,
            ca,
            lookup(host, opts, callback) {
              options.connect.lookup(host, opts, (error, address, family) => {
                if (error) return callback(error);
                const records = opts.all ? address : [{ address, family }];
                if (host !== HOST || records.length !== 1 || records[0].address !== PUBLIC_IP || records[0].family !== 4) {
                  return callback(new Error("Unexpected image destination"));
                }
                loopback(host, opts, callback);
              });
            },
          },
        });
      }
    },
  };
});

const requests = [];
const sockets = new Set();
const errors = [];
const recordError = error => errors.push(error);
let server;
let base;
let sibling;

beforeAll(async () => {
  const authority = await certificates.authority();
  ca = authority.cert;
  server = createSecureServer({ ...await certificates.leaf(authority, HOST), allowHTTP1: true }, (request, response) => {
    requests.push({ path: request.url, version: request.httpVersion, alpn: request.socket.alpnProtocol });
    switch (request.url) {
      case "/missing.png":
        response.writeHead(404, { "content-type": "text/html" });
        response.end("x".repeat(20_000));
        return;
      case "/open.png":
        response.writeHead(404);
        response.write("x");
        return;
      case "/moved.png":
        response.writeHead(302, { location: "/image.png" });
        response.end("moved");
        return;
      case "/abort.png":
      case "/timeout.png":
        response.writeHead(200, { "content-length": PNG.length + 1 });
        response.write(PNG);
        return;
      case "/sibling.png":
        response.write(PNG.subarray(0, 4));
        sibling.resolve(response);
        return;
      default:
        response.end(PNG);
    }
  });
  server.on("secureConnection", socket => {
    sockets.add(socket);
    socket.on("error", recordError);
    socket.once("close", () => sockets.delete(socket));
  });
  server.on("tlsClientError", recordError);
  server.on("sessionError", recordError);
  await once(server.listen(0, "127.0.0.1"), "listening");
  base = `https://${HOST}:${server.address().port}`;
});

beforeEach(() => {
  requests.length = 0;
  sibling = Promise.withResolvers();
});

afterEach(() => {
  vi.useRealTimers();
  // Failed assertions must not leave the fixture serving an open body.
  for (const socket of sockets) socket.destroy();
});

afterAll(async () => {
  await new Promise(resolve => server.close(resolve));
  expect(errors).toEqual([]);
});

async function waitForDisconnects() {
  await Promise.all([...sockets].map(socket => once(socket, "close")));
  expect(sockets.size).toBe(0);
}

async function interruptDownload(path, byDeadline) {
  const caller = new AbortController();
  const prefix = Promise.withResolvers();
  const received = channel("undici:request:bodyChunkReceived");
  let bytes = 0;
  const observe = ({ request, chunk }) => {
    if (request.origin !== base || request.path !== path) return;
    bytes += chunk.byteLength;
    if (bytes >= PNG.length) prefix.resolve(bytes);
  };
  received.subscribe(observe);
  try {
    const timeoutMs = byDeadline ? 1000 : undefined;
    const download = fetchImageAsBase64(`${base}${path}`, { signal: caller.signal, timeoutMs });
    // The 200 must reach the client, including a valid signature, before
    // cancellation. An early TLS failure also returns null and must fail here.
    expect(await Promise.race([prefix.promise, download])).toBe(PNG.length);
    if (byDeadline) await vi.advanceTimersByTimeAsync(timeoutMs);
    else caller.abort(new Error("caller left"));
    expect(await download).toBeNull();
    expect(caller.signal.aborted).toBe(!byDeadline);
  } finally {
    received.unsubscribe(observe);
  }
}

describe("remote image fetch from an HTTP/2 host", () => {
  it("negotiates HTTP/2 with an unrestricted Undici client", async () => {
    const { Agent, fetch } = await vi.importActual("undici/index.js");
    const dispatcher = new Agent({ allowH2: true, connect: { ca, lookup: loopback } });
    try {
      const response = await fetch(`${base}/probe.png`, { dispatcher });
      expect(Buffer.from(await response.arrayBuffer())).toEqual(PNG);
    } finally {
      await dispatcher.close();
    }
    await waitForDisconnects();
    expect(requests).toEqual([{ path: "/probe.png", version: "2.0", alpn: "h2" }]);
  });

  it.each(["missing", "open", "moved", "abort", "timeout"])(
    "uses HTTP/1.1 and closes /%s.png without disrupting a sibling or following redirects",
    async kind => {
      if (kind === "timeout") vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const other = fetchImageAsBase64(`${base}/sibling.png`);
      const held = await Promise.race([sibling.promise, other]);
      expect(held).toBeTruthy();

      const path = `/${kind}.png`;
      try {
        if (kind === "abort" || kind === "timeout") await interruptDownload(path, kind === "timeout");
        else expect(await fetchImageAsBase64(`${base}${path}`)).toBeNull();
      } finally {
        held.end(PNG.subarray(4));
      }
      expect(await other).toEqual({ url: "data:image/png;base64,iVBORw0KGgo=", mimeType: "image/png" });
      await waitForDisconnects();
      expect(requests).toEqual([
        { path: "/sibling.png", version: "1.1", alpn: "http/1.1" },
        { path, version: "1.1", alpn: "http/1.1" },
      ]);
    },
  );
});
