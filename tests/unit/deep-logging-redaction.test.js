import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.stubEnv("LOG_LEVEL", "DEBUG");
  vi.stubEnv("NODE_ENV", "development");
  vi.resetModules();
  vi.spyOn(console, "log").mockImplementation(() => {});
  for (const method of ["warn", "info", "error", "debug"]) vi.spyOn(console, method).mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.resetModules(); });

describe("request diagnostics redact credentials and preserve useful metadata", () => {
  it("redacts nested credential fields while preserving zero/false counters and original objects", async () => {
    const log = await import("@/sse/utils/logger.js");
    const data = { authorization: "synthetic-authorization-canary", nested: { accessToken: "synthetic-access-canary", api_key: "synthetic-api-canary" }, prompt_tokens: 0, enabled: false, status: 429 };
    const before = structuredClone(data);
    log.warn("quota", "provider rejected request", data);
    const output = console.warn.mock.calls[0].join(" ");
    expect(output).not.toContain("synthetic-authorization-canary");
    expect(output).not.toContain("synthetic-access-canary");
    expect(output).not.toContain("synthetic-api-canary");
    expect(output).toContain('"prompt_tokens":0');
    expect(output).toContain('"enabled":false');
    expect(output).toContain("429");
    expect(data).toEqual(before);
  });

  it("redacts relay credentials in headers, assignments, tuples and both private URL descriptors", async () => {
    const log = await import("@/sse/utils/logger.js");
    const data = {
      providerSeed: "synthetic-relay-seed", relayToken: "synthetic-relay-token",
      headers: { "X-Kitsune-Router-Relay-Grant": "synthetic-relay-grant" },
      rawHeaders: [["x-kitsune-router-relay-grant", "synthetic-relay-tuple"]],
      status: 403,
    };
    for (const version of [1, 2]) {
      log.warn("PROXY", `https://relay.example/#kitsune-relay-v${version}=synthetic-relay-url `
        + `#kitsune-relay-v${version}=synthetic-relay-descriptor `
        + 'providerSeed=synthetic-relay-text "relayToken":"synthetic-relay-json" X-Kitsune-Router-Relay-Grant: synthetic-relay-header', data);
    }
    for (const [message] of console.warn.mock.calls) {
      expect(message).not.toContain("synthetic-relay-");
      expect(message).toContain('"status":403');
    }
  });

  it.each([0, false, null])("retains explicit diagnostic data %s", async data => {
    const log = await import("@/sse/utils/logger.js");
    log.info("metadata", "counter", data);
    expect(console.info.mock.calls[0][0]).toContain(`counter ${String(data)}`);
  });

  it("escapes injected lines and redacts Bearer and URL credentials in crash diagnostics", async () => {
    const log = await import("@/sse/utils/logger.js");
    log.errorLine("request-id", "failure", "upstream failed\n[FORGED] success Authorization: Bearer synthetic-bearer-canary https://user:synthetic-password-canary@example.invalid/v1?token=synthetic-query-canary&status=429");
    const output = console.error.mock.calls[0][0];
    expect(output).not.toContain("\n");
    expect(output).not.toContain("synthetic-bearer-canary");
    expect(output).not.toContain("synthetic-password-canary");
    expect(output).not.toContain("synthetic-query-canary");
    expect(output).toContain("status=429");
    expect(output).toContain("request-id");
  });

  it("drops native prompt fields, binary contents and serialized or malformed payload tails", async () => {
    const log = await import("@/sse/utils/logger.js");
    const sensitive = "private-canary";
    const bytes = new Uint8Array([42, 123, 153]);
    const large = new Array(1_000_000);
    large[0] = "first";
    Object.defineProperty(large, 2, { get() { throw new Error("unused"); }, enumerable: true });
    log.warn("TEST", "shape", { instructions: sensitive, input: sensitive, output: sensitive, status: 409,
      idToken: sensitive, accountId: sensitive, message: { content: sensitive }, headers: { custom: sensitive }, bytes, large });
    log.error("TEST", `upstream JSON: {"messages":[{"content":"${sensitive}`);
    log.error("TEST", "Authorization: Bearer", sensitive);
    log.error("TEST", "Proxy-Authorization: ApiKey", sensitive);
    log.error("TEST", "Prompt:", sensitive);
    log.error("TEST", `ID_TOKEN=${sensitive} x-session-id=${sensitive} https://example.invalid?q=${sensitive}&status=401`);
    log.request("POST", `/v1/chat\nforged?prompt=${sensitive}`, { systemInstruction: sensitive });
    const output = [console.info, console.error, console.warn].flatMap(method => method.mock.calls.flat()).join(" ");
    expect(output).not.toMatch(/canary|153|[\n\r]/);
    expect(output).toContain("[Binary]");
    expect(output).toContain('"status":409');
    expect(output).toContain("[truncated]");
    expect(output).toContain("status=401");
  });

  it("correlates concurrent dispatcher and fallback logs even before global console capture is installed", async () => {
    const logger = await import("@/sse/utils/logger.js");
    const { requestLogContext } = await import("open-sse/utils/requestLogContext.js");
    vi.stubGlobal("_consoleLogBufferState", undefined);
    try {
      await Promise.all(["one", "two"].map((id, i) => requestLogContext.run({ requestId: id, attempt: i + 1 }, async () => {
        await Promise.resolve();
        logger.line("tag", ">", `begin ${id}`);
        logger.info("COMBO", `fallback ${id}`);
        logger.codexDispatch("unknown-tier-canary", "unknown-effort-canary", 200);
      })));
      expect(console.log).toHaveBeenCalledTimes(2);
      expect(console.info).toHaveBeenCalledTimes(4);
      for (const [line] of [...console.log.mock.calls, ...console.info.mock.calls]) {
        expect(line).toMatch(/^\[request_id=(one|two)\] \[attempt=[12]\] /);
        if (line.includes("[WIRE]")) {
          expect(line).toContain("service_tier=unknown reasoning.effort=unknown");
          expect(line).not.toContain("canary");
        } else expect(line.endsWith("one") ? line.startsWith("[request_id=one] [attempt=1]") : line.startsWith("[request_id=two] [attempt=2]")).toBe(true);
      }
    } finally { vi.unstubAllGlobals(); }
  });

  it("applies the same credential and line boundary to development debug output", async () => {
    const log = await import("open-sse/utils/debugLog.js");
    log.dbg("FETCH", "Authorization: Bearer synthetic-debug-canary\r\nforged output");
    const output = console.debug.mock.calls[0][0];
    expect(output).not.toContain("synthetic-debug-canary");
    expect(output).not.toContain("\n");
    expect(output).not.toContain("\r");
    expect(output).toContain("FETCH");
  });

  it("keeps Error diagnostics useful and never invokes logging getters", async () => {
    const log = await import("@/sse/utils/logger.js");
    const getter = vi.fn(() => { throw new Error("getter executed"); });
    const data = { status: 502, error: new Error("upstream connection closed") };
    Object.defineProperty(data, "unsafe", { get: getter, enumerable: true });
    expect(() => log.error("provider", "failed", data)).not.toThrow();
    expect(getter).not.toHaveBeenCalled();
    expect(console.error.mock.calls[0][0]).toContain("upstream connection closed");
  });

  it("preserves authentication policy flags without exposing actual key assignments or swallowing delimiters", async () => {
    const log = await import("@/sse/utils/logger.js");
    log.warn("auth", "(requireApiKey=true) hasApiKey=false apiKey=synthetic-policy-canary)", { requireApiKey: true, hasApiKey: false, apiKey: "synthetic-object-policy-canary" });
    const output = console.warn.mock.calls[0][0];
    expect(output).toContain("(requireApiKey=true)");
    expect(output).toContain("hasApiKey=false");
    expect(output).toContain("apiKey=[REDACTED])");
    expect(output).toContain('"requireApiKey":true');
    expect(output).toContain('"hasApiKey":false');
    expect(output).not.toContain("synthetic-policy-canary");
    expect(output).not.toContain("synthetic-object-policy-canary");
  });
});

it("routes diagnostics to their severity and honors a quiet request log level", async () => {
  vi.stubEnv("LOG_LEVEL", "ERROR");
  const logger = await import("@/sse/utils/logger.js");
  const internal = await import("open-sse/utils/debugLog.js");
  logger.request("POST", "/v1/chat");
  logger.response(200, 5);
  logger.response(429, 5);
  logger.stream("chunk");
  internal.dbg("FETCH", "verbose");
  expect(console.info).not.toHaveBeenCalled();
  expect(console.warn).not.toHaveBeenCalled();
  expect(console.debug).not.toHaveBeenCalled();
  logger.response(503, 7);
  expect(console.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("503"));
});
