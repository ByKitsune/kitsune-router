import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

let root, directory, file, stats, logs, append, globals;
const keys = [Symbol.for("kitsunerouter.pxpipe.events"), Symbol.for("kitsunerouter.pxpipe.control")];
const maxBytes = 5 * 1024 * 1024;
const summary = { applied: true, tokensBeforeEst: 100, tokensAfterEst: 75, durationMs: 13, imageCount: 1 };
const secrets = { model: "sensitive-model", provider: "sensitive-provider", detail: "sensitive error", headers: { authorization: "Bearer sensitive" } };

beforeEach(async () => {
  root = fs.mkdtempSync(join(tmpdir(), "kitsune-pxpipe-events-"));
  vi.stubEnv("DATA_DIR", root);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-01T12:00:00.000Z"));
  directory = join(root, "pxpipe");
  file = join(directory, "events.jsonl");
  globals = keys.map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  vi.resetModules();
  append = (await import("@/lib/pxpipe/events.js")).appendPxpipeEvent;
  stats = (await import("@/app/api/pxpipe/stats/route.js")).GET;
  logs = (await import("@/app/api/pxpipe/logs/route.js")).GET;
});

afterEach(() => {
  for (const [key, descriptor] of globals) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else delete globalThis[key];
  }
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.resetModules();
  fs.rmSync(root, { recursive: true, force: true });
});

async function read(route, limit = 100, status = 200) {
  const result = await route(new Request(`http://localhost/api/pxpipe/activity?limit=${limit}`));
  const raw = await result.text();
  expect(result.status).toBe(status);
  expect(raw).not.toContain("sensitive");
  expect(raw).not.toContain(root);
  return JSON.parse(raw);
}

describe("PXPIPE bounded private activity", () => {
  it("projects before enqueueing, rotates privately and reports separate estimates, skips and failures", async () => {
    fs.mkdirSync(directory);
    fs.writeFileSync(file, "", { mode: 0o644 });
    fs.truncateSync(file, maxBytes - 200);
    fs.appendFileSync(file, `\n${JSON.stringify({ ts: Date.now() - 1, applied: false, reason: "timeout", ...secrets })}\n`);
    const event = { ...summary, ...secrets, tokensSavedEst: 999, ts: -1 };
    const pending = append(event);
    event.tokensBeforeEst = 500;
    await Promise.all([pending, append({ applied: false, reason: "sensitive", ...secrets }),
      append({ applied: false, reason: "below_threshold" }), append({ applied: false, reason: "invalid_history" })]);
    const disk = fs.readFileSync(file, "utf8");
    expect(disk).not.toContain("sensitive");
    expect(JSON.parse(disk.split("\n")[0])).toMatchObject({ tokensBeforeEst: 100, tokensSavedEst: 25 });
    if (process.platform !== "win32") {
      for (const log of [file, `${file}.1`]) expect(fs.statSync(log).mode & 0o777).toBe(0o600);
    }
    const [result, history] = await Promise.all([read(stats), read(logs)]);
    expect(result.windows.all).toMatchObject({ requests: 5, compressed: 1, errors: 2, bypassed: 2,
      tokensBeforeEst: 100, tokensAfterEst: 75, tokensSavedEst: 25, savedPct: 25, avgCompressionMs: 13, imagesGenerated: 1 });
    expect(result.timeline.at(-1)).toMatchObject({ compressed: 1, tokensSavedEst: 25 });
    expect(history.events).toEqual(result.recent);
    expect(history.events.map(event => event.reason)).toEqual(["invalid_history", "below_threshold", "passthrough", "applied", "timeout"]);
  });

  it("limits tail reads and result counts and ignores corrupt or overflowing legacy metadata", async () => {
    fs.mkdirSync(directory);
    const ts = Date.now() - 2000;
    fs.writeFileSync(file, `${JSON.stringify({ ts, ...summary })}\n`);
    fs.truncateSync(file, maxBytes + 1);
    fs.appendFileSync(file, `\nnot JSON\n${JSON.stringify({ ts, ...summary, tokensBeforeEst: "sensitive" })}\n`);
    fs.appendFileSync(file, `${JSON.stringify({ ts: 1e30, ...summary })}\n`);
    fs.appendFileSync(file, `${JSON.stringify({ ts, ...summary, padding: "x".repeat(75000) })}\n`);
    const rows = Array.from({ length: 520 }, (_, index) => JSON.stringify({
      ts: ts + index, ...secrets, applied: false, reason: index % 2 ? "below_min_chars" : "sensitive", durationMs: "sensitive",
    }));
    fs.appendFileSync(file, `${rows.join("\n")}\n`);
    const installLog = join(directory, "install.log");
    fs.writeFileSync(installLog, `[2026-01-01T00:00:00.000Z] Activated pxpipe-proxy@0.18.4\n${"x".repeat(70_000)}\n`);
    fs.appendFileSync(installLog, `[2026-12-01T00:00:00.000Z] Failed: sensitive\nBearer sensitive\n[2026-12-01T00:00:00.000Z] Activated pxpipe-proxy@0.18.4\n`);
    const [limited, history, malformed] = await Promise.all([read(stats, 2), read(logs, 999999), read(logs, -1)]);
    expect(limited.windows.all).toMatchObject({ requests: 520, bypassed: 520, tokensSavedEst: 0 });
    expect(limited.recent).toEqual([
      { ts: ts + 519, applied: false, reason: "below_min_chars", durationMs: null },
      { ts: ts + 518, applied: false, reason: "passthrough", durationMs: null },
    ]);
    expect(history.events).toHaveLength(500);
    expect(malformed.events).toHaveLength(100);
    expect(history.installLog).toBe("[2026-12-01T00:00:00.000Z] Activated pxpipe-proxy@0.18.4");
  });

  it.skipIf(process.platform === "win32")("never reads or modifies linked event files or directories, even through rotation", async () => {
    const external = join(root, "fixture");
    const target = join(external, "events.jsonl");
    fs.mkdirSync(external);
    fs.writeFileSync(target, "sensitive");
    fs.symlinkSync(external, directory, "dir");
    await append(summary);
    await read(stats, 100, 500);
    fs.unlinkSync(directory);
    fs.mkdirSync(directory);
    fs.symlinkSync(target, file);
    await append(summary);
    await read(logs, 100, 500);
    fs.unlinkSync(file);
    fs.linkSync(target, file);
    await append(summary);
    await read(stats, 100, 500);
    expect(fs.readFileSync(target, "utf8")).toBe("sensitive");
  });
});
