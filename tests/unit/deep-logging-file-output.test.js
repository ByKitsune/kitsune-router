import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const io = vi.hoisted(() => ({ open: null }));
vi.mock("node:fs/promises", async importOriginal => {
  const actual = await importOriginal();
  io.open = vi.fn(actual.open);
  return { ...actual, open: io.open };
});

const queueKey = Symbol.for("kitsunerouter.requestLogQueue");
let directory, previous;

beforeEach(async () => {
  previous = Object.getOwnPropertyDescriptor(globalThis, queueKey);
  delete globalThis[queueKey];
  directory = await mkdtemp(join(tmpdir(), "kitsune-deep-file-logs-"));
  await mkdir(join(directory, "state"));
  await mkdir(join(directory, "bundle"));
  vi.stubEnv("DATA_DIR", join(directory, "state"));
  vi.stubEnv("ENABLE_REQUEST_LOGS", "true");
  vi.stubEnv("KITSUNE_ROUTER_REQUEST_LOG_MAX_BYTES", "");
  vi.stubEnv("KITSUNE_ROUTER_LOG_OMIT_SENSITIVE_HEADERS", "0");
  vi.spyOn(process, "cwd").mockReturnValue(join(directory, "bundle"));
  vi.resetModules();
  io.open.mockClear();
});
afterEach(async () => {
  const logs = await import("open-sse/utils/requestLogger.js");
  await logs.flushRequestLogs({ deadline: Date.now() + 10_000, stop: true });
  if (previous) Object.defineProperty(globalThis, queueKey, previous);
  else delete globalThis[queueKey];
  vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.resetModules();
  await rm(directory, { recursive: true, force: true });
});

describe("bounded private request-log output", () => {
  it("writes metadata inside the authoritative DATA_DIR, not the installed bundle directory", async () => {
    const logs = await import("open-sse/utils/requestLogger.js");
    const logger = await logs.createRequestLogger("openai", "claude", "model");
    expect(logger.sessionPath).toMatch(new RegExp(`^${join(directory, "state", "logs")}`));
    logger.logTargetRequest("https://example.invalid/v1/chat", {}, { messages: ["private prompt"] });
    expect(await logs.flushRequestLogs()).toMatchObject({ drained: true, errors: 0 });
    expect(await readdir(join(directory, "bundle"))).toEqual([]);
    const file = join(logger.sessionPath, "4_req_target.json");
    expect(await readFile(file, "utf8")).not.toContain("private prompt");
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it("does not spool a large body, inspect error details or create a logging directory when disabled", async () => {
    vi.stubEnv("ENABLE_REQUEST_LOGS", "false");
    const logs = await import("open-sse/utils/requestLogger.js");
    const logger = await logs.createRequestLogger("openai", "claude", "model");
    const inspect = vi.fn(() => { throw new Error("must not read a capture"); });
    const input = Object.defineProperty({}, "error", { get: inspect });
    logger.logClientRawRequest("/v1/responses", "private".repeat(200_000));
    logger.logProviderResponse(429, "Too Many Requests", {}, input);
    logs.logError("provider", input);
    expect(await logs.flushRequestLogs()).toMatchObject({ drained: true, accepted: 0, errors: 0 });
    expect(inspect).not.toHaveBeenCalled();
    expect(await readdir(join(directory, "state"))).toEqual([]);
  });

  it("retains only protocol fields for malformed headers, status text and binary request metadata", async () => {
    const logs = await import("open-sse/utils/requestLogger.js");
    const getter = vi.fn(() => { throw new Error("must not be invoked"); });
    const tuple = ["accept", "application/json"];
    Object.defineProperty(tuple, 1, { get: getter });
    const headers = [undefined, tuple, ["ChatGPT-Account-ID", "account-canary"], ["x-project", "project-canary"],
      ["content-type", "application/json; boundary=boundary-canary"], ["user-agent", "private-canary"]];
    const logger = await logs.createRequestLogger("openai", "claude", "sk-synthetic-canary");
    const bytes = new Uint8Array(1024 * 1024);
    Object.defineProperty(bytes, "byteLength", { get: getter });
    const error = Object.defineProperty({}, "name", { get: getter });
    const body = Object.defineProperty({ toJSON: getter }, "message", { get: getter });
    logger.logClientRawRequest("https://user:credential-canary@example.invalid/path-canary", bytes, headers);
    logger.logTargetRequest("https://example.invalid/token/opaque-canary?prompt=body-canary", { entries: getter }, body);
    logger.logProviderResponse(500, "private-canary", { "set-cookie": "private-canary" }, body);
    logger.logError(error);
    expect(await logs.flushRequestLogs()).toMatchObject({ drained: true, written: 4, errors: 0 });
    expect(getter).not.toHaveBeenCalled();
    const captures = await Promise.all((await readdir(logger.sessionPath)).map(async name =>
      JSON.parse(await readFile(join(logger.sessionPath, name), "utf8"))));
    expect(JSON.stringify([logger.sessionPath, captures])).not.toContain("canary");
    expect(captures).toContainEqual(expect.objectContaining({
      body: { present: true, type: "bytes", size: bytes.length },
      headers: expect.objectContaining({ "content-type": "application/json", "ChatGPT-Account-ID": "[REDACTED]" }),
    }));
  });

  it("keeps credential retry handoffs distinct and correlated without copying arbitrary upstream headers", async () => {
    const logs = await import("open-sse/utils/requestLogger.js");
    const { requestLogContext } = await import("open-sse/utils/requestLogContext.js");
    const context = { requestId: "request-a", attempt: 3 };
    const logger = await requestLogContext.run(context, () => logs.createRequestLogger("openai", "claude", "model"));
    const started = Date.parse("2026-12-01T00:00:00.000Z");
    const response = new Headers({ "content-type": "application/json", "x-request-id": "foreign-canary",
      "retry-after": "8", "set-cookie": "cookie-canary" });
    logger.logTargetRequest("https://example.invalid/v1/messages", {}, {}, 401, response, started);
    context.attempt = 4;
    response.set("retry-after", "999");
    logger.logTargetRequest("https://example.invalid/v1/messages", {}, {}, 200, new Headers({ "content-type": "text/event-stream" }), started);
    expect(await logs.flushRequestLogs()).toMatchObject({ written: 2, dropped: 0, errors: 0 });
    const first = JSON.parse(await readFile(join(logger.sessionPath, "4_req_target.json"), "utf8"));
    const second = JSON.parse(await readFile(join(logger.sessionPath, "4_req_target_2.json"), "utf8"));
    expect(first).toMatchObject({ requestId: "request-a", attempt: 3, dispatch: 1, attemptStartedAt: new Date(started).toISOString() });
    expect(first.response).toEqual({ status: 401, "content-type": "application/json", "retry-after": "8" });
    expect(second).toMatchObject({ requestId: "request-a", attempt: 3, dispatch: 2, response: { status: 200, "content-type": "text/event-stream" } });
  });

  it("stops at the optional shared byte budget including older nested logs, never evicts or splits a record", async () => {
    const root = join(directory, "state", "logs");
    const older = join(root, "archive", "day");
    await mkdir(older, { recursive: true });
    const old = join(older, "operator.log");
    await writeFile(old, "saved");
    const chunk = JSON.stringify({ size: 1 }) + "\n";
    vi.stubEnv("KITSUNE_ROUTER_REQUEST_LOG_MAX_BYTES", String(5 + 2 * chunk.length));
    const logs = await import("open-sse/utils/requestLogger.js");
    const [first, second] = await Promise.all([1, 2].map(() => logs.createRequestLogger("openai", "claude", "model")));
    first.appendProviderChunk("x");
    second.appendConvertedChunk("y");
    second.appendConvertedChunk("z");
    const results = await Promise.all([logs.flushRequestLogs(), logs.flushRequestLogs()]);
    for (const result of results) {
      expect(result).toMatchObject({ written: 2, budget_drops: 1, dropped: 1, budget_remaining_bytes: 0, errors: 0, drained: true });
    }
    first.appendProviderChunk("w");
    expect(await logs.flushRequestLogs()).toMatchObject({ written: 2, dropped: 2, budget_drops: 2 });
    expect(await readFile(join(first.sessionPath, "5_res_provider.txt"), "utf8")).toBe(chunk);
    expect(await readFile(join(second.sessionPath, "7_res_client.txt"), "utf8")).toBe(chunk);
    expect(await readFile(old, "utf8")).toBe("saved");
  });

  it("never truncates an existing session record", async () => {
    const logs = await import("open-sse/utils/requestLogger.js");
    const logger = await logs.createRequestLogger("openai", "claude", "model");
    await mkdir(logger.sessionPath, { recursive: true });
    const existing = join(logger.sessionPath, "2_req_source.json");
    await writeFile(existing, "operator copy");
    logger.logRawRequest({});
    expect(await logs.flushRequestLogs()).toMatchObject({ written: 0, dropped: 1, errors: 1 });
    expect(await readFile(existing, "utf8")).toBe("operator copy");
  });

  it("bounds metadata appended by a long-lived stream without deleting existing logs", async () => {
    const logs = await import("open-sse/utils/requestLogger.js");
    const logger = await logs.createRequestLogger("openai", "claude", "model");
    for (let batch = 0; batch < 10; batch++) {
      for (let chunk = 0; chunk < 700; chunk++) logger.appendConvertedChunk("generated content".repeat(16));
      expect(await logs.flushRequestLogs()).toMatchObject({ drained: true });
    }
    const file = join(logger.sessionPath, "7_res_client.txt");
    expect((await stat(file)).size).toBeLessThanOrEqual(64 * 1024);
    expect((await stat(file)).size).toBeGreaterThan(0);
    expect(logs.getRequestLogQueueMetrics().dropped).toBeGreaterThan(0);
    expect(await readFile(file, "utf8")).not.toContain("generated content");
  });

  it("masks credential headers beyond OAuth token/API-key names", async () => {
    const logs = await import("open-sse/utils/requestLogger.js");
    const result = logs.maskSensitiveHeaders({ password: "synthetic-password-canary", "x-auth": "synthetic-auth-canary", "x-session-id": "synthetic-session-canary", accept: "application/json" });
    expect(result).toEqual({ password: "[REDACTED]", "x-auth": "[REDACTED]", "x-session-id": "[REDACTED]", accept: "application/json" });
  });

  it("writes redacted relay headers and fragment-free paths in request and response captures", async () => {
    const logs = await import("open-sse/utils/requestLogger.js");
    const logger = await logs.createRequestLogger("openai", "openai", "model");
    const headers = [["x-kitsune-router-relay-grant", "synthetic-grant"], ["content-type", "application/json"]];
    logger.logClientRawRequest("/endpoint#kitsune-relay-v2=synthetic-seed", null, headers);
    logger.logTargetRequest("https://relay.example/#kitsune-relay-v1=synthetic-token", new Headers(headers), {});
    logger.logProviderResponse(403, "Forbidden", Object.fromEntries(headers), {});
    expect(await logs.flushRequestLogs()).toMatchObject({ drained: true });
    for (const name of ["1_req_client.json", "4_req_target.json", "5_res_provider.json"]) {
      const capture = await readFile(join(logger.sessionPath, name), "utf8");
      expect(capture).not.toContain("synthetic-");
      expect(JSON.parse(capture).headers).toEqual({ "x-kitsune-router-relay-grant": "[REDACTED]", "content-type": "application/json" });
    }
  });

  it("omits private header names only in opted-in logs and retains the creating attempt across late callbacks", async () => {
    vi.stubEnv("KITSUNE_ROUTER_LOG_OMIT_SENSITIVE_HEADERS", "1");
    const logs = await import("open-sse/utils/requestLogger.js");
    const { requestLogContext } = await import("open-sse/utils/requestLogContext.js");
    const logger = await requestLogContext.run({ requestId: "server-id", attempt: 2 }, () =>
      logs.createRequestLogger("openai", "claude", "model"));
    const entries = [["content-type", "application/json"], ["x-cpa-private", "control-canary"],
      ["authorization", "Bearer auth-canary"], ["x-kitsune-router-token-saver", "off"], ["x-api_key", "key-canary"],
      ["x-forwarded-for", "ip-canary"], ["x-session-id", "session-canary"], ["cookie", "session=cookie-canary"], ["accept", "*/*"]];
    const headers = new Headers(entries);
    logger.logClientRawRequest("/v1/responses", {}, entries);
    logger.logTargetRequest("https://example.invalid/chat?plt=token-canary", headers, {});
    logger.logProviderResponse(401, "ya29.reason-canary", Object.fromEntries(entries), null);
    expect((await logs.flushRequestLogs()).errors).toBe(0);
    for (const name of ["1_req_client.json", "4_req_target.json", "5_res_provider.json"]) {
      const raw = await readFile(join(logger.sessionPath, name), "utf8");
      expect(raw).not.toContain("canary");
      const record = JSON.parse(raw);
      expect(record).toMatchObject({ requestId: "server-id", attempt: 2 });
      expect(Object.keys(record.headers)).toEqual(["accept", "content-type"]);
    }
    expect(headers.get("authorization")).toBe("Bearer auth-canary");
    expect(entries[3][1]).toBe("off");
  });

  it("records UTF-8 byte sizes accurately without retaining content", async () => {
    const logs = await import("open-sse/utils/requestLogger.js");
    expect(logs.safePayloadMetadata("界😀")).toEqual({ present: true, type: "bytes", size: 7 });
    const logger = await logs.createRequestLogger("openai", "claude", "model");
    logger.appendProviderChunk("界😀");
    await logs.flushRequestLogs();
    expect(JSON.parse((await readFile(join(logger.sessionPath, "5_res_provider.txt"), "utf8")).trim())).toEqual({ size: 7 });
  });

  it("coalesces queued metadata writes while retaining every admitted chunk record", async () => {
    const logs = await import("open-sse/utils/requestLogger.js");
    const logger = await logs.createRequestLogger("openai", "claude", "model");
    for (let index = 0; index < 1000; index++) logger.appendProviderChunk("text");
    expect(await logs.flushRequestLogs()).toMatchObject({ drained: true, written: 1000, dropped: 0 });
    const records = (await readFile(join(logger.sessionPath, "5_res_provider.txt"), "utf8")).trim().split("\n");
    expect(records).toHaveLength(1000);
    expect(records.every(line => JSON.parse(line).size === 4)).toBe(true);
    expect(io.open.mock.calls.length).toBeLessThanOrEqual(25);
  });

  it.skipIf(process.platform === "win32")("refuses a symbolic-link log directory instead of writing outside private state", async () => {
    const outside = join(directory, "outside");
    await mkdir(outside);
    await symlink(outside, join(directory, "state", "logs"), "dir");
    vi.mocked(process.cwd).mockReturnValue(join(directory, "state"));
    const logs = await import("open-sse/utils/requestLogger.js");
    const logger = await logs.createRequestLogger("openai", "claude", "model");
    logger.logRawRequest({ private: "not retained" });
    const drains = await Promise.all([logs.flushRequestLogs(), logs.flushRequestLogs({ stop: true })]);
    for (const result of drains) expect(result).toMatchObject({ drained: true, errors: 1, dropped: 1 });
    expect(await readdir(outside)).toEqual([]);
  });
});
