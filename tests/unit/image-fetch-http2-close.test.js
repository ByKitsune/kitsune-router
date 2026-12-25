import { createSecureServer } from "node:http2";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import certificates from "../helpers/mitm-certificates.cjs";

// Production logged `AssertionError: false == true` from Undici's HTTP/2 client
// as an uncaught exception. An image host that answers over HTTP/2 with an
// error page or a redirect gives the same stack on Bun.
// Keep Undici, TLS and the image fetch real; only DNS and the CA are synthetic.
const HOST = "images.example";
const edge = vi.hoisted(() => ({ ca: "" }));
vi.mock("node:dns/promises", () => ({ lookup: async () => [{ address: "93.184.216.34", family: 4 }] }));
vi.mock("undici/index.js", async importOriginal => {
  const actual = await importOriginal();
  return { ...actual, Agent: class extends actual.Agent {
    constructor(options) {
      super({ ...options, connect: { ca: edge.ca, lookup: (_host, opts, callback) => opts.all
        ? callback(null, [{ address: "127.0.0.1", family: 4 }]) : callback(null, "127.0.0.1", 4) } });
    }
  } };
});

import { fetchImageAsBase64 } from "../../open-sse/translator/concerns/image.js";

const PNG = Buffer.from("iVBORw0KGgo=", "base64");
const sessions = new Set();
let server;
let base;
beforeAll(async () => {
  const ca = await certificates.authority();
  edge.ca = ca.cert;
  server = createSecureServer({ ...await certificates.leaf(ca, HOST), allowHTTP1: true }, (request, response) => {
    switch (request.url) {
      case "/missing.png": response.writeHead(404, { "content-type": "text/html" }); response.end("x".repeat(20_000)); return;
      case "/open.png": response.writeHead(404); response.write("x"); return;
      case "/moved.png": response.writeHead(302, { location: "/image.png" }); response.end("moved"); return;
      case "/slow.png": response.writeHead(200); response.write(PNG.subarray(0, 4)); setTimeout(() => response.end(PNG.subarray(4)), 150); return;
      default: response.writeHead(200); response.end(PNG);
    }
  });
  server.on("session", session => { sessions.add(session); session.on("error", () => {}); });
  server.on("sessionError", () => {});
  server.on("secureConnection", socket => socket.on("error", () => {}));
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `https://${HOST}:${server.address().port}`;
});
afterAll(async () => {
  for (const session of sessions) session.destroy();
  server.closeAllConnections?.();
  await new Promise(resolve => server.close(resolve));
});

describe("remote image fetch from an HTTP/2 host", () => {
  it("abandons an unread error page without an uncaught exception or an effect on another download", async () => {
    const uncaught = [];
    const listeners = process.listeners("uncaughtException");
    process.removeAllListeners("uncaughtException");
    process.on("uncaughtException", error => uncaught.push(error.message));
    try {
      const other = fetchImageAsBase64(`${base}/slow.png`);
      for (const path of ["missing", "open", "moved"]) {
        expect(await fetchImageAsBase64(`${base}/${path}.png`)).toBeNull();
      }
      expect(await other).toEqual({ url: "data:image/png;base64,iVBORw0KGgo=", mimeType: "image/png" });
      await new Promise(resolve => setTimeout(resolve, 100));
    } finally {
      process.removeAllListeners("uncaughtException");
      for (const listener of listeners) process.on("uncaughtException", listener);
    }
    expect(uncaught).toEqual([]);
  });
});
