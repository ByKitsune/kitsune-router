import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const fixture = vi.hoisted(() => ({ settings: {}, fetch: vi.fn() }));
vi.mock("@/lib/localDb", () => ({ getSettings: async () => fixture.settings }));
vi.mock("@/lib/headroom/detect", () => ({ DEFAULT_HEADROOM_URL: "http://127.0.0.1:8787" }));

import { GET } from "../../src/app/api/headroom/proxy/[...path]/route.js";

const credentials = {
  "x-kitsune-router-peer-token": "synthetic-router-peer-secret",
  "x-kitsune-router-cli-token": "synthetic-router-cli-secret",
  "x-kitsune-router-password": "synthetic-router-password-secret",
  "x-kitsune-router-real-ip": "192.0.2.10",
  "x-kitsune-router-via-proxy": "1",
};
const apiCredentials = {
  cookie: "auth_token=synthetic-dashboard-secret",
  authorization: "Bearer synthetic-gateway-secret",
  "x-api-key": "synthetic-openai-secret",
  "api-key": "synthetic-azure-secret",
  "x-goog-api-key": "synthetic-google-secret",
};

beforeEach(() => {
  fixture.fetch.mockReset().mockResolvedValue(new Response('{"ok":true}', {
    status: 200, headers: { "content-type": "application/json" },
  }));
  vi.stubGlobal("fetch", fixture.fetch);
});
afterEach(() => { vi.unstubAllGlobals(); });

function request() {
  return new NextRequest("http://localhost:20128/api/headroom/proxy/stats?period=24h", { headers: {
    ...credentials, ...apiCredentials, accept: "application/json", "x-request-id": "synthetic-request-id",
    "user-agent": "synthetic-ui-client", connection: "keep-alive, range", range: "bytes=1-10",
  } });
}

async function dispatch(target) {
  fixture.settings = { headroomUrl: target };
  const response = await GET(request(), { params: Promise.resolve({ path: ["stats"] }) });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: true });
  expect(fixture.fetch).toHaveBeenCalledOnce();
  const [url, init] = fixture.fetch.mock.calls[0];
  expect(url.pathname).toBe("/stats");
  expect(url.search).toBe("?period=24h");
  expect(init.redirect).toBe("manual");
  return init.headers;
}

describe("Headroom reverse-proxy credential boundary", () => {
  it.each(["http://127.0.0.1:8787", "http://localhost:8787", "http://[::1]:8787"])(
    "isolates router and viewer credentials even for a loopback compressor at %s", async target => {
      const headers = await dispatch(target);
      for (const name of [...Object.keys(credentials), ...Object.keys(apiCredentials), "range", "connection", "host"]) {
        expect(headers.has(name), name).toBe(false);
      }
      expect(headers.get("accept")).toBe("application/json");
      expect(headers.get("user-agent")).toBe("synthetic-ui-client");
      expect(headers.get("x-request-id")).toBe("synthetic-request-id");
    },
  );
});

describe("Headroom proxy target boundary", () => {
  it.each([
    "https://compressor.example.invalid:8787",
    "http://169.254.169.254/latest/meta-data/",
    "http://[::ffff:127.0.0.1]:8787",
  ])("refuses to relay to a non-loopback target %s", async target => {
    fixture.settings = { headroomUrl: target };
    const response = await GET(request(), { params: Promise.resolve({ path: ["stats"] }) });
    expect(response.status).toBe(500);
    expect((await response.json()).error).toMatch(/loopback/);
    expect(fixture.fetch).not.toHaveBeenCalled();
  });

  it("refuses credentials in the configured target URL", async () => {
    fixture.settings = { headroomUrl: "http://user:pass@127.0.0.1:8787" };
    const response = await GET(request(), { params: Promise.resolve({ path: ["stats"] }) });
    expect(response.status).toBe(500);
    expect((await response.json()).error).toMatch(/without credentials/);
    expect(fixture.fetch).not.toHaveBeenCalled();
  });
});

describe("Headroom dashboard links", () => {
  it("keeps local redirects under the mount and refuses cross-origin locations, credentials and cookies", async () => {
    fixture.settings = { headroomUrl: "http://127.0.0.1:8787/service" };
    const proxy = location => {
      fixture.fetch.mockResolvedValueOnce(new Response(null, { status: 303, headers: {
        location, "set-cookie": "auth_token=untrusted", "x-kitsune-router-password": "secret",
      } }));
      return GET(request(), { params: { path: ["dashboard"] } });
    };
    const redirected = await proxy("/service/dashboard/settings?tab=profile");
    expect(redirected.headers.get("location")).toBe("/api/headroom/proxy/dashboard/settings?tab=profile");
    expect(redirected.headers.has("set-cookie")).toBe(false);
    expect(redirected.headers.has("x-kitsune-router-password")).toBe(false);
    for (const address of ["//unrelated.example/dashboard", "/other/dashboard", "http://user@127.0.0.1:8787/service/dashboard"]) {
      const response = await proxy(address);
      expect(response.status).toBe(502);
      expect(response.headers.has("location")).toBe(false);
    }
    expect(fixture.fetch).toHaveBeenCalledTimes(4);
  });

  it("cancels oversized HTML instead of proxying partial content or leaving the stream alive", async () => {
    fixture.settings = {};
    const cancel = vi.fn();
    fixture.fetch.mockResolvedValueOnce(new Response(new ReadableStream({
      start(controller) { controller.enqueue(new Uint8Array(2 * 1024 * 1024 + 1)); }, cancel,
    }), { headers: { "content-type": "text/html" } }));
    const response = await GET(request(), { params: { path: ["dashboard"] } });
    expect(response.status).toBe(502);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("cancels a pending HTML body on browser disconnect", async () => {
    fixture.settings = {};
    const abort = new AbortController();
    const client = new NextRequest(request(), { signal: abort.signal });
    const ready = Promise.withResolvers();
    const cancel = vi.fn();
    fixture.fetch.mockResolvedValueOnce(new Response(new ReadableStream({
      pull() { ready.resolve(); }, cancel,
    }, { highWaterMark: 0 }), { headers: { "content-type": "text/html" } }));
    const pending = GET(client, { params: { path: ["dashboard"] } });
    await ready.promise;
    abort.abort();
    expect((await pending).status).toBe(499);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each([
    [["dashboard"], "/dashboard/settings"],
    [["dashboard", "settings"], "/dashboard"],
  ])("keeps links inside the mounted Headroom dashboard for %j", async (path, href) => {
    fixture.settings = { headroomUrl: "http://127.0.0.1:8787" };
    fixture.fetch.mockResolvedValueOnce(new Response(
      `<a href="${href}">Headroom</a><form action='/dashboard/settings'></form><img src=/icon.png>
      <a href="//static.example.invalid/a">CDN</a><a href="relative">Relative</a>
      <img src="/api/headroom/proxy/icon.png"><script>fetch("/stats-history"); fetch('/transformations/feed'); new EventSource('/transformations/feed?live=1')</script>`,
      {
        headers: {
          "content-type": "text/html",
          "content-length": "456",
          "content-encoding": "gzip",
          etag: '"original"',
        },
      },
    ));
    const request = new NextRequest(`http://localhost:20128/api/headroom/proxy/${path.join("/")}`);
    const response = await GET(request, { params: Promise.resolve({ path }) });
    const html = await response.text();
    expect(html).toContain(`href="/api/headroom/proxy${href}"`);
    expect(html).toContain("action='/api/headroom/proxy/dashboard/settings'");
    expect(html).toContain("src=/api/headroom/proxy/icon.png");
    expect(html).toContain('href="//static.example.invalid/a"');
    expect(html).toContain('href="relative"');
    expect(html).toContain('fetch("/api/headroom/proxy/stats-history")');
    expect(html).toContain("fetch('/api/headroom/proxy/transformations/feed')");
    expect(html).toContain("EventSource('/api/headroom/proxy/transformations/feed?live=1')");
    expect(html).not.toContain("/api/headroom/proxy/api/headroom/proxy");
    expect(response.headers.has("content-length")).toBe(false);
    expect(response.headers.has("content-encoding")).toBe(false);
    expect(response.headers.has("etag")).toBe(false);
  });
});
