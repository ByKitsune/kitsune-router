import fs from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ directory: "", command: "" }));
vi.mock("@/lib/dataDir.mjs", () => ({ get DATA_DIR() { return fixture.directory; } }));
vi.mock("../../src/lib/headroom/detect.js", () => ({
  findHeadroomBinary: () => fixture.command,
  findPython310: () => fixture.command,
  HEADROOM_COMPRESSION_EXTRAS: ["ml"],
  EXTRA_MARKERS: { ml: ["torch"] },
  getInstalledHeadroomExtras: () => ({ version: "fixture" }),
}));
vi.mock("child_process", async importOriginal => {
  const original = await importOriginal();
  return { ...original, spawn: vi.fn(original.spawn) };
});

const realDelay = globalThis.setTimeout;
let helper, children;

function useSyntheticChild(source) {
  const realSpawn = spawn.getMockImplementation();
  spawn.mockImplementationOnce((_binary, _args, options) => {
    const child = realSpawn(process.execPath, ["--eval", source], options);
    children.push(child);
    return child;
  });
}

beforeEach(async () => {
  fixture.directory = fs.mkdtempSync(join(tmpdir(), "kitsune-headroom-process-"));
  fixture.command = process.execPath;
  children = [];
  vi.resetModules();
  spawn.mockClear();
  helper = await import("../../src/lib/headroom/process.js");
});

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  for (const child of children) {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      child.ref();
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }
  }
  fs.rmSync(fixture.directory, { recursive: true, force: true });
});

describe("Headroom child stdio ownership", () => {
  it("keeps a detached child's stdout and stderr live after closing the parent fd once", async () => {
    useSyntheticChild('console.log("synthetic stdout"); console.error("synthetic stderr"); setInterval(() => {}, 1000);');
    const close = vi.spyOn(fs, "closeSync");
    const pidFile = join(fixture.directory, "headroom", "proxy.pid");
    vi.useFakeTimers();
    const starting = helper.startHeadroomProxy();
    const child = children[0];
    child.ref();
    const logFd = spawn.mock.calls[0][2].stdio[1];
    expect(() => fs.fstatSync(logFd)).toThrow(expect.objectContaining({ code: "EBADF" }));
    for (let attempt = 0; attempt < 200 && !helper.getHeadroomLogTail().includes("synthetic stderr"); attempt++) {
      await new Promise(resolve => realDelay(resolve, 10));
    }
    expect(helper.getHeadroomLogTail()).toContain("synthetic stdout");
    expect(helper.getHeadroomLogTail()).toContain("synthetic stderr");
    await vi.advanceTimersByTimeAsync(8000);
    expect(await starting).toEqual({ pid: child.pid, alreadyRunning: false });
    expect(fs.readFileSync(pidFile, "utf8")).toBe(String(child.pid));

    // Simulate a replacement writing its own PID before the old exit event.
    fs.writeFileSync(pidFile, String(process.pid));
    const exited = once(child, "exit");
    child.kill();
    await exited;
    expect(fs.readFileSync(pidFile, "utf8")).toBe(String(process.pid));
    expect(close.mock.calls.filter(([fd]) => fd === logFd)).toHaveLength(1);
  });

  it("handles the missing executable error without a PID or an unhandled event", async () => {
    fixture.command = join(fixture.directory, "missing-executable");
    await expect(helper.startHeadroomProxy()).rejects.toMatchObject({ code: "SPAWN_FAILED", cause: { code: "ENOENT" } });
    expect(helper.getManagedPid()).toBeNull();
  });

  it("closes a descriptor on synchronous spawn failure", async () => {
    const failure = new Error("synthetic synchronous spawn failure");
    spawn.mockImplementationOnce(() => { throw failure; });
    const close = vi.spyOn(fs, "closeSync");
    await expect(helper.startHeadroomProxy()).rejects.toMatchObject({ code: "SPAWN_FAILED", cause: failure });
    const fd = spawn.mock.calls[0][2].stdio[1];
    expect(close.mock.calls.filter(([closedFd]) => closedFd === fd)).toHaveLength(1);
    expect(() => fs.fstatSync(fd)).toThrow(expect.objectContaining({ code: "EBADF" }));
  });

  it("retains the pip exit result and install log after releasing the parent fd", async () => {
    useSyntheticChild('console.log("synthetic install");');
    await expect(helper.installHeadroomExtras(["ml"])).resolves.toMatchObject({ success: true, version: "fixture" });
    expect(helper.getInstallLogTail()).toBe("synthetic install");
  });
});
