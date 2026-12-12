import fs from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawn } from "child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ directory: "", command: "" }));
vi.mock("@/lib/dataDir.mjs", () => ({ get DATA_DIR() { return fixture.directory; } }));
vi.mock("../../src/lib/headroom/detect.js", () => ({
  findHeadroomBinary: () => fixture.command,
  findHeadroomPython: () => fixture.command,
}));
vi.mock("child_process", async importOriginal => {
  const original = await importOriginal();
  return { ...original, spawn: vi.fn(original.spawn) };
});

const realDelay = globalThis.setTimeout;
const spawnForFixture = spawn.getMockImplementation();
let helper, profiles, children;

function mockSyntheticChild(source, prepare) {
  spawn.mockImplementationOnce((_binary, args, options) => {
    prepare?.(args);
    const child = spawnForFixture(process.execPath, ["--eval", source], options);
    children.push(child);
    return child;
  });
}

function mockProfileSetup({ failInstall = false } = {}) {
  mockSyntheticChild('console.log("create isolated environment");', args => {
    const [isolated, moduleFlag, moduleName, directory] = args;
    if (args.length !== 4 || isolated !== "-I" || moduleFlag !== "-m" || moduleName !== "venv"
      || dirname(directory) !== join(fixture.directory, "headroom")) {
      throw new Error("Unexpected virtual environment fixture target");
    }
    const { python, binary } = profiles.profileExecutables(directory);
    fs.mkdirSync(dirname(python), { recursive: true });
    fs.writeFileSync(python, "");
    fs.writeFileSync(binary, "");
  });
  mockSyntheticChild(failInstall ? 'process.exit(1);' : 'console.log("synthetic install");');
  if (!failInstall) mockSyntheticChild('console.log("dependencies verified");');
}

beforeEach(async () => {
  fixture.directory = fs.mkdtempSync(join(tmpdir(), "kitsune-headroom-process-"));
  fixture.command = process.execPath;
  children = [];
  vi.resetModules();
  spawn.mockReset().mockImplementation(spawnForFixture);
  helper = await import("../../src/lib/headroom/process.js");
  profiles = await import("../../src/lib/headroom/profile.js");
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
    mockSyntheticChild('console.log("synthetic stdout"); console.error("synthetic stderr"); setInterval(() => {}, 1000);');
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

  it("installs a checked, pinned profile without changing the host interpreter", async () => {
    mockProfileSetup();
    await expect(helper.installHeadroomExtras(["ml"])).resolves.toMatchObject({
      success: true, version: "0.46.0", managedProfile: true, extras: { code: false, ml: true },
    });
    const profile = profiles.readHeadroomProfile();
    expect(spawn.mock.calls.map(([command, args]) => [command, args])).toEqual([
      [fixture.command, ["-I", "-m", "venv", dirname(dirname(profile.python))]],
      [profile.python, ["-I", "-m", "pip", "--require-virtualenv", "install", "headroom-ai[proxy,ml]==0.46.0"]],
      [profile.python, ["-I", "-m", "pip", "--require-virtualenv", "check"]],
    ]);
    expect(helper.getInstallLogTail()).toBe("create isolated environment\nsynthetic install\ndependencies verified");
  });

  it("removes an extra by selecting another profile and retains the prior environment", async () => {
    mockProfileSetup();
    await helper.installHeadroomExtras(["code"]);
    const codeProfile = profiles.readHeadroomProfile();
    mockProfileSetup();
    await expect(helper.installHeadroomExtras(["ml"])).resolves.toMatchObject({
      extras: { code: true, ml: true },
    });
    const combinedProfile = profiles.readHeadroomProfile();
    expect(combinedProfile.directory).not.toBe(codeProfile.directory);
    spawn.mockClear();

    await expect(helper.uninstallHeadroomExtras(["ml"])).resolves.toMatchObject({
      extras: { code: true, ml: false },
    });
    expect(profiles.readHeadroomProfile()).toEqual(codeProfile);
    expect(fs.existsSync(combinedProfile.binary)).toBe(true);
    expect(spawn).not.toHaveBeenCalled();
  });

  it("upgrades a managed profile without changing its extras or old environment", async () => {
    const directory = "profile-abc123";
    const { binary, python } = profiles.profileExecutables(join(fixture.directory, "headroom", directory));
    fs.mkdirSync(dirname(binary), { recursive: true });
    fs.writeFileSync(binary, "");
    fs.writeFileSync(python, "");
    profiles.writeHeadroomProfile({ directory, version: "0.45.0", extras: ["code"] });

    mockProfileSetup();
    await expect(helper.installHeadroomExtras([])).resolves.toMatchObject({
      version: "0.46.0", extras: { code: true, ml: false },
    });
    expect(profiles.readHeadroomProfile().directory).not.toBe(directory);
    expect(fs.existsSync(binary)).toBe(true);
    expect(spawn.mock.calls[1][1]).toContain("headroom-ai[proxy,code]==0.46.0");
  });

  it("keeps the active profile when installation fails", async () => {
    mockProfileSetup();
    await helper.installHeadroomExtras([]);
    const base = profiles.readHeadroomProfile();

    mockProfileSetup({ failInstall: true });
    await expect(helper.installHeadroomExtras(["ml"])).rejects.toMatchObject({ code: "INSTALL_FAILED" });
    expect(profiles.readHeadroomProfile()).toEqual(base);
  });

  it("refuses to remove extras from an operator-managed installation", async () => {
    await expect(helper.uninstallHeadroomExtras(["ml"])).rejects.toMatchObject({ code: "MANAGED_PROFILE_REQUIRED" });
    expect(spawn).not.toHaveBeenCalled();
  });
});
