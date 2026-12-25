import fs from "node:fs";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { spawn } from "child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({ directory: "", command: "", probe: vi.fn() }));
vi.mock("@/lib/dataDir.mjs", () => ({ get DATA_DIR() { return fixture.directory; } }));
vi.mock("../../src/lib/headroom/detect.js", () => ({
  findHeadroomBinary: () => fixture.command,
  findHeadroomPython: () => fixture.command,
  isLoopbackHeadroomUrl: url => ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname),
  probeProxyRunning: fixture.probe,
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
  fixture.probe.mockReset().mockResolvedValue(false);
  children = [];
  vi.resetModules();
  spawn.mockReset().mockImplementation(spawnForFixture);
  helper = await import("../../src/lib/headroom/process.js");
  profiles = await import("../../src/lib/headroom/profile.js");
});

afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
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
    const duplicate = helper.startHeadroomProxy();
    await vi.advanceTimersByTimeAsync(0);
    const child = children[0];
    child.ref();
    const logFd = spawn.mock.calls[0][2].stdio[1];
    expect(() => fs.fstatSync(logFd)).toThrow(expect.objectContaining({ code: "EBADF" }));
    expect(close.mock.calls.filter(([fd]) => fd === logFd)).toHaveLength(1);
    for (let attempt = 0; attempt < 200 && !helper.getHeadroomLogTail().includes("synthetic stderr"); attempt++) {
      await new Promise(resolve => realDelay(resolve, 10));
    }
    expect(helper.getHeadroomLogTail()).toContain("synthetic stdout");
    expect(helper.getHeadroomLogTail()).toContain("synthetic stderr");
    await vi.advanceTimersByTimeAsync(8000);
    expect(await starting).toEqual({ pid: child.pid, alreadyRunning: false, managed: true });
    expect(await duplicate).toMatchObject({ pid: child.pid, managed: true });
    expect(spawn).toHaveBeenCalledOnce();
    expect(helper.getManagedPid("http://localhost:8787")).toBe(child.pid);
    expect(helper.getManagedPid("http://localhost:8788")).toBeNull();
    expect(fs.readFileSync(pidFile, "utf8")).toBe(String(child.pid));

    // Simulate a replacement writing its own PID before the old exit event.
    fs.writeFileSync(pidFile, String(process.pid));
    expect(helper.getManagedPid()).toBeNull();
    close.mockClear();
    const exited = once(child, "exit");
    child.kill();
    await exited;
    expect(fs.readFileSync(pidFile, "utf8")).toBe(String(process.pid));
    expect(close.mock.calls.filter(([fd]) => fd === logFd)).toHaveLength(0);
  });

  it("reuses an externally supervised healthy proxy without CLI discovery or PID ownership", async () => {
    fixture.command = null;
    fixture.probe.mockResolvedValue(true);
    const url = "http://localhost:9090";
    await expect(helper.startHeadroomProxy({ url })).resolves.toEqual({ pid: null, alreadyRunning: true, managed: false });
    await expect(helper.restartHeadroomProxy({ url })).resolves.toMatchObject({ managed: false, alreadyRunning: true });
    await expect(helper.stopHeadroomProxy({ url })).resolves.toEqual({ stopped: false, reason: "not_running" });
    expect(fixture.probe).toHaveBeenCalledWith("http://127.0.0.1:9090/", { trustedLocal: true });
    expect(spawn).not.toHaveBeenCalled();
    expect(fs.existsSync(join(fixture.directory, "headroom", "proxy.pid"))).toBe(false);
  });

  it("ignores an unowned PID file without probing or signalling that process", async () => {
    fs.mkdirSync(join(fixture.directory, "headroom"));
    const pidFile = join(fixture.directory, "headroom", "proxy.pid");
    const kill = vi.spyOn(process, "kill").mockImplementation(() => true);
    for (const saved of ["-1", "0", String(process.pid), "1234 unrelated"]) {
      fs.writeFileSync(pidFile, saved);
      expect(helper.getManagedPid()).toBeNull();
      await expect(helper.stopHeadroomProxy()).resolves.toMatchObject({ stopped: false });
      expect(fs.readFileSync(pidFile, "utf8")).toBe(saved);
    }
    expect(kill).not.toHaveBeenCalled();
  });

  it("keeps ownership until an isolated child exits and never leaks server secrets", async () => {
    vi.stubEnv("JWT_SECRET", "synthetic-gateway-secret");
    vi.stubEnv("HEADROOM_API_KEY", "synthetic-client-secret");
    const url = "http://[::1]:9191";
    mockSyntheticChild("setInterval(() => {}, 1000)");
    vi.useFakeTimers();
    const starting = helper.startHeadroomProxy({ url });
    await vi.advanceTimersByTimeAsync(8000);
    const { pid } = await starting;
    vi.useRealTimers();
    const [, args, options] = spawn.mock.calls[0];
    expect(args).toEqual(["proxy", "--host", "::1", "--port", "9191"]);
    expect(options.env).not.toHaveProperty("JWT_SECRET");
    expect(options.env).not.toHaveProperty("HEADROOM_API_KEY");
    await expect(helper.stopHeadroomProxy({ url: "http://localhost:8080" })).resolves.toMatchObject({ stopped: false });
    expect(helper.getManagedPid(url)).toBe(pid);
    await expect(helper.stopHeadroomProxy({ url })).resolves.toEqual({ stopped: true, pid });
    expect(children[0].signalCode).toBe("SIGTERM");
    expect(fs.existsSync(join(fixture.directory, "headroom", "proxy.pid"))).toBe(false);
  });

  it.each([true, false])("rechecks health when a child loses the port race (healthy=%s)", async healthy => {
    fixture.probe.mockResolvedValueOnce(false).mockResolvedValueOnce(healthy);
    mockSyntheticChild("process.exit(3)");
    const starting = helper.startHeadroomProxy();
    if (healthy) await expect(starting).resolves.toEqual({ pid: null, alreadyRunning: true, managed: false });
    else await expect(starting).rejects.toMatchObject({ code: "EARLY_EXIT" });
    expect(helper.getManagedPid()).toBeNull();
    expect(fs.existsSync(join(fixture.directory, "headroom", "proxy.pid"))).toBe(false);
  });

  it("returns bounded, redacted installation diagnostics", () => {
    fs.mkdirSync(join(fixture.directory, "headroom"));
    fs.writeFileSync(join(fixture.directory, "headroom", "install.log"),
      `old records ${"x".repeat(80_000)}\nDownloading https://user:private@example.test/path?key=secret\nAuthorization: Bearer test-key\nInstallation failed`);
    const tail = helper.getInstallLogTail();
    expect(tail).toContain("Installation failed");
    expect(tail).not.toMatch(/old records|private|secret|test-key/);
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
