import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const bridge = { sessions: new Map(), nextSid: 0 };

vi.mock("@/lib/mcp/stdioSseBridge", () => ({
  findPlugin: (name) => (name === "known" ? { name, command: "node", args: [] } : null),
  registerSession: (name, sendFn) => {
    const sid = `sid-${bridge.nextSid++}`;
    bridge.sessions.set(sid, { name, sendFn });
    return sid;
  },
  unregisterSession: (name, sid) => { bridge.sessions.delete(sid); },
}));

vi.mock("@/dashboardGuard", () => ({
  hasValidCliToken: async () => true,
}));

beforeEach(() => { bridge.sessions.clear(); bridge.nextSid = 0; });
afterEach(() => { bridge.sessions.clear(); });

async function openMcpStream(signal) {
  const { GET } = await import("@/app/api/mcp/[plugin]/sse/route.js");
  const request = new Request("http://localhost/api/mcp/known/sse", { signal });
  return GET(request, { params: Promise.resolve({ plugin: "known" }) });
}

describe("MCP SSE session lifecycle", () => {
  it("unregisters session when client request aborts", async () => {
    const controller = new AbortController();
    const response = await openMcpStream(controller.signal);
    expect(response.status).toBe(200);
    expect(bridge.sessions.size).toBe(1);

    controller.abort();
    expect(bridge.sessions.size).toBe(0);
  });

  it("does not open a bridge for an already-aborted request", async () => {
    const response = await openMcpStream(AbortSignal.abort());
    expect(await response.text()).toBe("");
    expect(bridge.sessions.size).toBe(0);
  });

  it("closes existing MCP streams before the HTTP drain and releases late requests", async () => {
    const { registerShutdownHook, runShutdownHooks } = await import("@/lib/shutdownLifecycle.js");
    const lifecycle = globalThis[Symbol.for("kitsunerouter.shutdown.lifecycle")];
    const previous = { ...lifecycle };
    Object.assign(lifecycle, { hooks: new Map(), draining: false, pending: null });
    let reader;
    try {
      const response = await openMcpStream();
      reader = response.body.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toContain("event: endpoint\ndata: /api/mcp/known/message?sessionId=sid-0");
      const drain = vi.fn(async () => {
        expect(await reader.read()).toEqual({ done: true, value: undefined });
        expect(bridge.sessions.size).toBe(0);
        expect(await (await openMcpStream()).text()).toBe("");
        expect(bridge.nextSid).toBe(1);
      });
      registerShutdownHook("fixture-http-drain", 20, drain);
      await runShutdownHooks({ deadlineMs: 1000 });
      expect(drain).toHaveBeenCalledOnce();
    } finally {
      await reader?.cancel();
      Object.assign(lifecycle, previous);
    }
  });

  it("keeps the replacement MCP bridge when a disconnected child exits after reconnect", () => {
    const spawn = vi.fn(() => Object.assign(new EventEmitter(), {
      stdout: new EventEmitter(),
      stderr: new EventEmitter(),
      exitCode: null,
      killed: false,
      kill() { this.killed = true; },
    }));
    const cjs = { exports: {} };
    const dependencies = {
      child_process: { spawn },
      crypto: { randomUUID },
      "@/shared/constants/coworkPlugins": { LOCAL_STDIO_PLUGINS: [{ name: "known", command: "node", args: [] }] },
    };
    const source = readFileSync(new URL("../../src/lib/mcp/stdioSseBridge.js", import.meta.url), "utf8");
    runInNewContext(source, { module: cjs, require: name => dependencies[name], process, console: { log: () => {} } });
    const bridgeApi = cjs.exports;
    const previousSid = bridgeApi.registerSession("known", vi.fn());
    bridgeApi.unregisterSession("known", previousSid);
    const nextSid = bridgeApi.registerSession("known", vi.fn());
    const [previousChild, nextChild] = spawn.mock.results.map(({ value }) => value);

    previousChild.emit("exit", 0);

    expect(bridgeApi.isRunning("known")).toBe(true);
    expect(bridgeApi.getOrSpawn("known").proc).toBe(nextChild);
    expect(spawn).toHaveBeenCalledTimes(2);
    bridgeApi.unregisterSession("known", nextSid);
    expect(nextChild.killed).toBe(true);
  });
});
