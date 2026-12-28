import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const levels = ["log", "info", "warn", "error", "debug"];
let oldState;
let responses;

beforeEach(() => {
  oldState = Object.getOwnPropertyDescriptor(globalThis, "_consoleLogBufferState");
  delete globalThis._consoleLogBufferState;
  responses = [];
  vi.resetModules();
  vi.useFakeTimers();
  for (const level of levels) vi.spyOn(console, level).mockImplementation(() => {});
});

afterEach(async () => {
  for (const response of responses) await response.body?.cancel().catch(() => {});
  const state = globalThis._consoleLogBufferState;
  if (state?.flushTimer) clearTimeout(state.flushTimer);
  if (oldState) Object.defineProperty(globalThis, "_consoleLogBufferState", oldState);
  else delete globalThis._consoleLogBufferState;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.resetModules();
});

async function capture() {
  const captureModule = await import("@/lib/consoleLogBuffer.js");
  captureModule.initConsoleLogCapture();
  return captureModule;
}

describe("console diagnostics cannot break request processing", () => {
  it.each([undefined, Symbol("diagnostic"), () => {}, 123n])("accepts ordinary console values: %s", async value => {
    const log = await capture();
    expect(() => console.log(value)).not.toThrow();
    expect(log.getConsoleLogs()).toHaveLength(1);
    expect(typeof log.getConsoleLogs()[0]).toBe("string");
  });

  it("does not invoke application getters or toJSON while capturing a diagnostic", async () => {
    const log = await capture();
    const getter = vi.fn(() => { throw new Error("application getter must remain untouched"); });
    const toJSON = vi.fn(() => { throw new Error("application serializer must remain untouched"); });
    const value = { safe: "visible diagnostic", toJSON };
    Object.defineProperty(value, "dangerous", { enumerable: true, get: getter });
    expect(() => console.log(value)).not.toThrow();
    expect(getter).not.toHaveBeenCalled();
    expect(toJSON).not.toHaveBeenCalled();
    expect(log.getConsoleLogs()[0]).toContain("visible diagnostic");
  });

  it("bounds Unicode lines and the entire retained buffer by bytes", async () => {
    const log = await capture();
    for (let index = 0; index < 200; index++) console.log(`${index}:` + "界".repeat(50_000));
    const lines = log.getConsoleLogs();
    expect(lines.length).toBeLessThanOrEqual(200);
    expect(lines.length).toBeGreaterThan(0);
    expect(Math.max(...lines.map(line => Buffer.byteLength(line)))).toBeLessThanOrEqual(8192);
    expect(lines.reduce((sum, line) => sum + Buffer.byteLength(line), 0)).toBeLessThanOrEqual(512 * 1024);
    expect(lines.some(line => line.includes("[truncated]"))).toBe(true);
  });

  it("does not replay pre-clear pending lines to SSE subscribers", async () => {
    const log = await capture();
    const batches = [];
    log.getConsoleEmitter().on("lines", lines => batches.push(lines));
    console.log("before clear");
    log.clearConsoleLogs();
    await vi.advanceTimersByTimeAsync(150);
    expect(log.getConsoleLogs()).toEqual([]);
    expect(batches.flat()).toEqual([]);
  });

  it("isolates subscriber failures from console methods and subsequent subscribers", async () => {
    const log = await capture();
    const healthy = vi.fn();
    log.getConsoleEmitter().on("lines", () => { throw new Error("disconnected subscriber"); });
    log.getConsoleEmitter().on("lines", healthy);
    expect(() => { for (let i = 0; i < 50; i++) console.log(`line ${i}`); }).not.toThrow();
    expect(healthy).toHaveBeenCalledOnce();
    expect(healthy.mock.calls[0][0]).toHaveLength(50);
  });

  it("redacts both sinks, bounds structured payloads, and keeps console formatting", async () => {
    const stderr = console.error;
    const stdout = console.log;
    const log = await capture();
    console.error("Authorization: %s", "Bearer synthetic-split-canary");
    console.error("Cookie: first=first-canary; second=second-canary");
    console.error("GET https://user:bad@example.com/v1?key=query-canary&status=403#kitsune-relay-v1=fragment-canary", {
      requestBody: { messages: ["payload-canary"] }, accessToken: "field-canary", attempt: 2,
    });
    console.log("[DB] Driver: %s | file: %s", "bun:sqlite", "state.db");
    expect(stdout).toHaveBeenCalledWith("[DB] Driver: bun:sqlite | file: state.db");
    const output = stderr.mock.calls.flat().join(" ") + log.getConsoleLogs().join(" ");
    expect(output).not.toMatch(/canary|user:bad/);
    expect(output).toContain("status=403");
    expect(output).toContain("[ERROR]");
    expect(output).toContain("attempt");
    expect(globalThis._consoleLogBufferState.flushTimer).toBeNull();
  });

  it("keeps concurrent requests, late stream completion and unrelated logs distinct in both sinks", async () => {
    const stdout = console.log;
    const log = await capture();
    const { requestLogContext, bindRequestLogContext } = await import("open-sse/utils/requestLogContext.js");
    const callbacks = await Promise.all(["first", "second"].map((requestId, i) =>
      requestLogContext.run({ requestId, attempt: i + 1 }, async () => {
        await Promise.resolve();
        console.log(`started ${requestId}`);
        return bindRequestLogContext(() => console.log(`finished ${requestId}`));
      })));
    callbacks[1]();
    callbacks[0]();
    console.log("unrelated");
    const expected = [
      "[request_id=first] [attempt=1] started first", "[request_id=second] [attempt=2] started second",
      "[request_id=second] [attempt=2] finished second", "[request_id=first] [attempt=1] finished first", "unrelated",
    ];
    expect(stdout.mock.calls.map(([line]) => line)).toEqual(expected);
    expect(log.getConsoleLogs()).toEqual(expected.map(line => `[LOG] ${line}`));
  });

  it("does not lend a request ID to an unscoped reader or double-prefix structured stream diagnostics", async () => {
    const captureModule = await capture();
    const { requestLogContext, bindRequestLogContext } = await import("open-sse/utils/requestLogContext.js");
    const logger = await import("@/sse/utils/logger.js");
    const finish = bindRequestLogContext(() => console.log("unscoped completion"));
    const metadata = { outcome: "completed", firstByteMs: 0, terminalReceived: true, sent: 3 };
    await requestLogContext.run({ requestId: "owner", attempt: 2 }, async () => {
      await Promise.resolve();
      finish();
      logger.info("STREAM", JSON.stringify(metadata));
    });
    const [unscoped, scoped] = captureModule.getConsoleLogs();
    expect(unscoped).toBe("[LOG] unscoped completion");
    expect(scoped.match(/request_id=owner/g)).toHaveLength(1);
    expect(scoped).toContain(`[attempt=2]`);
    expect(scoped).toContain(`[STREAM] ${JSON.stringify(metadata)}`);
  });

  it("removes unlabelled credentials, signed links and split schemes before either sink", async () => {
    const stderr = console.error;
    const log = await capture();
    console.error("ya29.synthetic-canary 1//synthetic-canary sk-ant-synthetic-canary");
    console.error("GET https://example.invalid/review?plt=appeal-canary&status=403");
    console.error("Authorization: Bearer\t%s", "credential-canary");
    console.error("request ?plt=literal-canary", { "X-Api_Key": "field-canary" });
    const output = stderr.mock.calls.flat().join(" ") + log.getConsoleLogs().join(" ");
    expect(output).not.toContain("canary");
    expect(output).toContain("status=403");
    const { maskKey } = await import("@/sse/utils/logger.js");
    expect(maskKey("12345678")).toBe("***");
    expect(maskKey("界界界界界界界界")).toBe("***");
    const { truncateLogText } = await import("open-sse/utils/logSanitizer.js");
    for (const limit of [0, 4, 13, 25]) {
      const result = truncateLogText("界".repeat(1000), limit);
      expect(Buffer.byteLength(result)).toBeLessThanOrEqual(limit);
      expect(result).not.toContain("�");
    }
  });

  it.each([[true, undefined, true], [false, undefined, false], [true, "", false], [true, "1", false]])(
    "keeps color terminal-only with stderr TTY=%s and NO_COLOR=%j", async (tty, flag, color) => {
      const before = Object.getOwnPropertyDescriptor(process.stderr, "isTTY");
      vi.stubEnv("NO_COLOR", flag);
      vi.stubEnv("TERM", "xterm");
      try {
        Object.defineProperty(process.stderr, "isTTY", { configurable: true, value: tty });
        const warn = console.warn;
        const error = console.error;
        const log = await capture();
        console.warn("notice");
        console.error("failure");
        expect(warn).toHaveBeenCalledWith(color ? "\x1b[33mnotice\x1b[0m" : "notice");
        expect(error).toHaveBeenCalledWith(color ? "\x1b[31mfailure\x1b[0m" : "failure");
        expect(log.getConsoleLogs()).toEqual(["[WARN] notice", "[ERROR] failure"]);
      } finally {
        if (before) Object.defineProperty(process.stderr, "isTTY", before);
        else delete process.stderr.isTTY;
        vi.unstubAllEnvs();
      }
    });

  it("returns snapshots that cannot mutate retained history", async () => {
    const log = await capture();
    console.log("retained diagnostic");
    const snapshot = log.getConsoleLogs();
    snapshot.length = 0;
    snapshot.push("forged diagnostic");
    expect(log.getConsoleLogs()).toEqual(["[LOG] retained diagnostic"]);
  });
});

describe("console SSE lifecycle and slow consumers", () => {
  it("does not register listeners for an already-aborted request", async () => {
    const log = await capture();
    const route = await import("@/app/api/translator/console-logs/stream/route.js");
    const controller = new AbortController();
    controller.abort(new Error("caller already left"));
    const response = await route.GET(new Request("http://localhost/api/translator/console-logs/stream", { signal: controller.signal }));
    responses.push(response);
    expect(log.getConsoleEmitter().listenerCount("lines")).toBe(0);
    const reader = response.body.getReader();
    expect(await reader.read()).toEqual({ done: true, value: undefined });
    reader.releaseLock();
  });

  it("sends only new lines after a subscriber receives its snapshot mid-batch", async () => {
    const log = await capture();
    log.getConsoleEmitter().on("lines", () => {});
    console.warn("before connection");
    const route = await import("@/app/api/translator/console-logs/stream/route.js");
    const response = await route.GET(new Request("http://localhost/api/translator/console-logs/stream"));
    const reader = response.body.getReader();
    const frame = async () => JSON.parse(new TextDecoder().decode((await reader.read()).value).slice(6));
    try {
      expect(await frame()).toEqual({ type: "init", logs: ["[WARN] before connection"] });
      console.warn("after connection");
      await vi.advanceTimersByTimeAsync(150);
      expect(await frame()).toEqual({ type: "lines", lines: ["[WARN] after connection"] });
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
  });

  it("removes its abort handler on ordinary stream cancellation", async () => {
    const log = await capture();
    const route = await import("@/app/api/translator/console-logs/stream/route.js");
    const controller = new AbortController();
    const request = new Request("http://localhost/api/translator/console-logs/stream", { signal: controller.signal });
    const remove = vi.spyOn(request.signal, "removeEventListener");
    const response = await route.GET(request);
    await response.body.cancel();
    expect(log.getConsoleEmitter().listenerCount("lines")).toBe(0);
    expect(remove).toHaveBeenCalledWith("abort", expect.any(Function));
  });

  it("closes a slow subscriber rather than accumulating an unbounded live queue", async () => {
    const log = await capture();
    console.log("initial history");
    await vi.advanceTimersByTimeAsync(150);
    const route = await import("@/app/api/translator/console-logs/stream/route.js");
    const response = await route.GET(new Request("http://localhost/api/translator/console-logs/stream"));
    responses.push(response);
    for (let i = 0; i < 100; i++) console.log(`live diagnostic ${i}`);
    expect(log.getConsoleEmitter().listenerCount("lines")).toBe(0);
    const reader = response.body.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain("initial history");
    expect(await reader.read()).toEqual({ done: true, value: undefined });
    reader.releaseLock();
  });
});
