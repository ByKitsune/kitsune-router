import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink } from "node:fs/promises";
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
    expect(await logs.flushRequestLogs()).toMatchObject({ drained: true, errors: 1, dropped: 1 });
    expect(await readdir(outside)).toEqual([]);
  });
});
