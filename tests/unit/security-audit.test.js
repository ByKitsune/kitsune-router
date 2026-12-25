import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import vm from "node:vm";
import { startLocalServer } from "../../src/lib/oauth/utils/server.js";

// Resolve repo-root paths relative to this test file (CWD-independent).
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// AUDIT-002 is exercised against SQLite in usage-outbox-recovery.test.js
// and via the authenticated handlers in usage-key-report.test.js.

// ============================================================
// AUDIT-003 (#1961): Proxy URL validation
// ============================================================
describe("AUDIT-003: Proxy URL validation", () => {
  beforeEach(() => {
    delete process.env.HTTP_PROXY;
    delete process.env.HTTPS_PROXY;
    delete process.env.ALL_PROXY;
    delete process.env.KITSUNE_ROUTER_PROXY_MANAGED;
    delete process.env.KITSUNE_ROUTER_PROXY_URL;
    delete process.env.KITSUNE_ROUTER_NO_PROXY;
    delete process.env.NINE_ROUTER_PROXY_MANAGED;
    delete process.env.NINE_ROUTER_PROXY_URL;
    delete process.env.NINE_ROUTER_NO_PROXY;
    delete process.env.NO_PROXY;
  });

  it("source should contain validateProxyUrl function", () => {
    const source = fs.readFileSync(
      path.resolve(repoRoot, "src/lib/network/outboundProxy.js"),
      "utf-8"
    );
    expect(source).toContain("function validateProxyUrl");
    expect(source).toContain("ALLOWED_PROXY_SCHEMES");
  });

  it("should accept valid http proxy URLs", async () => {
    vi.resetModules();
    const { applyOutboundProxyEnv } = await import("../../src/lib/network/outboundProxy.js");
    applyOutboundProxyEnv({
      outboundProxyEnabled: true,
      outboundProxyUrl: "http://proxy.example.com:8080",
    });
    // new URL().href normalizes (adds trailing slash)
    expect(process.env.HTTP_PROXY).toContain("http://proxy.example.com:8080");
    expect(process.env.HTTPS_PROXY).toContain("http://proxy.example.com:8080");
  });

  it("should accept valid https proxy URLs", async () => {
    vi.resetModules();
    const { applyOutboundProxyEnv } = await import("../../src/lib/network/outboundProxy.js");
    applyOutboundProxyEnv({
      outboundProxyEnabled: true,
      outboundProxyUrl: "https://proxy.example.com:443",
    });
    // new URL().href normalizes (drops default port 443, adds trailing slash)
    expect(process.env.HTTP_PROXY).toContain("https://proxy.example.com");
  });

  it("should accept valid socks5 proxy URLs", async () => {
    vi.resetModules();
    const { applyOutboundProxyEnv } = await import("../../src/lib/network/outboundProxy.js");
    applyOutboundProxyEnv({
      outboundProxyEnabled: true,
      outboundProxyUrl: "socks5://proxy.example.com:1080",
    });
    expect(process.env.ALL_PROXY).toBe("socks5://proxy.example.com:1080");
  });

  it("should reject URLs with shell metacharacters (newline)", async () => {
    vi.resetModules();
    const { applyOutboundProxyEnv } = await import("../../src/lib/network/outboundProxy.js");
    applyOutboundProxyEnv({
      outboundProxyEnabled: true,
      outboundProxyUrl: "http://proxy.example.com:8080\nmalicious",
    });
    expect(process.env.HTTP_PROXY).toBeUndefined();
  });

  it("should reject URLs with shell metacharacters (backtick)", async () => {
    vi.resetModules();
    const { applyOutboundProxyEnv } = await import("../../src/lib/network/outboundProxy.js");
    applyOutboundProxyEnv({
      outboundProxyEnabled: true,
      outboundProxyUrl: "http://`whoami`.example.com:8080",
    });
    expect(process.env.HTTP_PROXY).toBeUndefined();
  });

  it("should reject URLs with shell metacharacters (dollar)", async () => {
    vi.resetModules();
    const { applyOutboundProxyEnv } = await import("../../src/lib/network/outboundProxy.js");
    applyOutboundProxyEnv({
      outboundProxyEnabled: true,
      outboundProxyUrl: "http://$(whoami).example.com:8080",
    });
    expect(process.env.HTTP_PROXY).toBeUndefined();
  });

  it("should reject non-allowed schemes (file://)", async () => {
    vi.resetModules();
    const { applyOutboundProxyEnv } = await import("../../src/lib/network/outboundProxy.js");
    applyOutboundProxyEnv({
      outboundProxyEnabled: true,
      outboundProxyUrl: "file:///etc/passwd",
    });
    expect(process.env.HTTP_PROXY).toBeUndefined();
  });

  it("should reject non-allowed schemes (javascript:)", async () => {
    vi.resetModules();
    const { applyOutboundProxyEnv } = await import("../../src/lib/network/outboundProxy.js");
    applyOutboundProxyEnv({
      outboundProxyEnabled: true,
      outboundProxyUrl: "javascript:alert(1)",
    });
    expect(process.env.HTTP_PROXY).toBeUndefined();
  });
});

// ============================================================
// AUDIT-018 (#1972): The callback must never render provider input.
// ============================================================
describe("AUDIT-018: OAuth callback privacy", () => {
  const state = "opaque-receipt-state";
  const proof = `local-canary<&"'>`;
  async function callback(server, params, status) {
    const url = `http://127.0.0.1:${server.port}/callback?${new URLSearchParams(params)}`;
    const response = await fetch(url, { redirect: "error" });
    const html = await response.text();
    expect(response.status).toBe(status);
    expect(response.headers.get("content-type")).toMatch(/^text\/html/);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(html).not.toMatch(/opaque-receipt-state|local-canary|foreign-state/);
    return html;
  }

  it("does not reflect markup, identifiers or error details from the provider", async () => {
    const server = await startLocalServer({ state, provider: "codex" });
    try {
      const html = await callback(server, { state, error: "access_denied", error_description: proof }, 400);
      expect(html).toContain("Authorization was declined");
      expect(html).not.toContain("<script");
      expect(await server.result).toEqual({ error: "Authorization was declined. Start a new login to try again." });
    } finally { server.close(); }
  });

  it("keeps the listener available for its owner after a foreign callback", async () => {
    const server = await startLocalServer({ state, provider: "codex" });
    try {
      const html = await callback(server, { state: "foreign-state", code: proof }, 400);
      expect(html).toContain("Invalid callback");
      expect(html).not.toContain("<script");
      await callback(server, { state, code: "valid" }, 200);
      expect(await server.result).toEqual({ state, code: "valid" });
    } finally { server.close(); }
  });

  it("delivers an opaque code only to the terminal, not the confirmation page", async () => {
    const server = await startLocalServer({ state, provider: "codex" });
    try {
      const html = await callback(server, { state, code: proof }, 200);
      expect(html).toContain("Authorization received");
      expect(await server.result).toEqual({ state, code: proof });
    } finally { server.close(); }
  });
});

// ============================================================
// AUDIT-004 (#1963): TOCTOU race - atomic lock file
// ============================================================
describe("AUDIT-004: Atomic lock file for MITM startup", () => {
  it("manager.js should define LOCK_FILE constant", () => {
    const source = fs.readFileSync(
      path.resolve(repoRoot, "src/mitm/manager.js"),
      "utf-8"
    );
    expect(source).toContain("LOCK_FILE");
    expect(source).toContain(".mitm.lock");
  });

  it("should use O_EXCL flag (wx) for atomic creation", () => {
    const source = fs.readFileSync(
      path.resolve(repoRoot, "src/mitm/manager.js"),
      "utf-8"
    );
    expect(source).toContain('"wx"');
    expect(source).toContain("EEXIST");
  });

  it("should clean up lock file on all exit paths", () => {
    const source = fs.readFileSync(
      path.resolve(repoRoot, "src/mitm/manager.js"),
      "utf-8"
    );
    const matches = source.match(/unlinkSync\(LOCK_FILE\)/g);
    expect(matches).not.toBeNull();
    expect(matches.length).toBeGreaterThanOrEqual(4);
  });
});

// ============================================================
// AUDIT-001 (#1965): Race condition in retry tracking
// ============================================================
function restartFixture() {
  const source = fs.readFileSync(path.resolve(repoRoot, "src/mitm/manager.js"), "utf8");
  const lifecycleStart = source.indexOf('const helperLifecycle = globalThis[Symbol.for("kitsunerouter.helper.lifecycle")]');
  const scopeStart = source.indexOf('const mitmScope = helperLifecycle.scope("mitm")', lifecycleStart);
  const restartStart = source.indexOf("function scheduleMitmRestart(apiKey)");
  const restartEnd = source.indexOf("\n}\n", restartStart) + 2;
  expect(lifecycleStart).toBeGreaterThan(-1);
  expect(scopeStart).toBeGreaterThan(lifecycleStart);
  expect(restartStart).toBeGreaterThan(scopeStart);
  expect(restartEnd).toBeGreaterThan(restartStart);
  const context = vm.createContext({
    setTimeout, clearTimeout, Promise, Date, Symbol, Map, Set,
    MITM_RESTART_RESET_MS: 60000, MITM_MAX_RESTARTS: 5, MITM_RESTART_DELAYS_MS: [1],
    _getSettings: async () => ({ mitmEnabled: false }), getCachedPassword: () => "fixture",
    loadEncryptedPassword: async () => "fixture", IS_WIN: false,
    startServer: vi.fn(async () => {}), err: vi.fn(),
  });
  vm.runInContext(`${source.slice(lifecycleStart, scopeStart)}\nconst mitmScope = helperLifecycle.scope("mitm");\nmitmScope.data.restartCount = 0;\nmitmScope.data.lastStartTime = Date.now();\n${source.slice(restartStart, restartEnd)}\nglobalThis.fixture = { helperLifecycle, mitmScope, scheduleMitmRestart };`, context);
  return { ...context.fixture, errors: context.err, start: context.startServer };
}

describe("AUDIT-001: Synchronous restart guard", () => {
  it("mitmIsRestarting should be set before first await expression", async () => {
    const fixture = restartFixture();
    let release;
    fixture.helperLifecycle.delay = () => new Promise(resolve => { release = resolve; });
    const first = fixture.scheduleMitmRestart("fixture-key");
    expect(fixture.mitmScope.pending.get("restart")).toBe(first);
    expect(fixture.scheduleMitmRestart("duplicate-key")).toBe(first);
    for (let turn = 0; turn < 4; turn++) await Promise.resolve();
    expect(fixture.scheduleMitmRestart("while-delayed")).toBe(first);
    expect(fixture.mitmScope.data.restartCount).toBe(1);
    release();
    await first;
    expect(fixture.mitmScope.pending.has("restart")).toBe(false);
    expect(fixture.start).not.toHaveBeenCalled();
  });

  it("mitmIsRestarting should be reset on max-restarts early return", async () => {
    const fixture = restartFixture();
    fixture.mitmScope.data.restartCount = 5;
    const first = fixture.scheduleMitmRestart("fixture-key");
    expect(fixture.mitmScope.pending.get("restart")).toBe(first);
    await first;
    expect(fixture.errors).toHaveBeenCalledWith("Max restart attempts reached. Giving up.");
    expect(fixture.mitmScope.pending.has("restart")).toBe(false);
    const next = fixture.scheduleMitmRestart("next-key");
    expect(next).not.toBe(first);
    await next;
    expect(fixture.mitmScope.pending.has("restart")).toBe(false);
    expect(fixture.start).not.toHaveBeenCalled();
  });
});
