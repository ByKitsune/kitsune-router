import { describe, it, expect, vi, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  execFileSync: vi.fn(() => Buffer.from(JSON.stringify([
    { name: "headroom-ai", version: "0.45.0" },
    { name: "tree-sitter", version: "0.26.0" },
    { name: "tree-sitter-language-pack", version: "0.10.0" },
    { name: "transformers", version: "5.5.0" },
    { name: "huggingface-hub", version: "1.5.0" },
  ]))),
}));

vi.mock("child_process", () => ({ execFileSync: mocks.execFileSync }));
vi.mock("@/lib/dataDir.mjs", () => ({ DATA_DIR: "/kitsune-headroom-detect-test" }));

import { findHeadroomPython, getHeadroomStatus, getInstalledHeadroomExtras, isLoopbackHeadroomUrl } from "../../src/lib/headroom/detect.js";

afterEach(() => {
  vi.clearAllMocks();
});

describe("headroom detect", () => {
  it("detects installed Headroom without mistaking proxy dependencies for the ML extra", () => {
    const result = getInstalledHeadroomExtras("python3");

    expect(mocks.execFileSync).toHaveBeenCalledWith(
      "python3",
      ["-m", "pip", "list", "--format=json", "--disable-pip-version-check"],
      expect.objectContaining({ windowsHide: true, timeout: 8000 }),
    );
    expect(result).toEqual({
      installed: true,
      version: "0.45.0",
      managedProfile: false,
      extras: { code: true, ml: false },
    });
  });

  it("prefers the interpreter that actually has headroom-ai installed", () => {
    // headroom binary lives in a bin dir; the python next to it has headroom-ai.
    const isWin = process.platform === "win32";
    const binPython = isWin ? "\\opt\\hr\\bin\\python.exe" : "/opt/hr/bin/python3";
    mocks.execFileSync.mockImplementation((py, args) => {
      if (py === "where" || py === "which") return Buffer.from("/opt/hr/bin/headroom\n");
      if (args[0] === "--version") return Buffer.from("Python 3.13.0\n");
      if (args.join(" ") === "-m pip show headroom-ai") {
        if (py === binPython) return Buffer.from("Name: headroom-ai\nVersion: 0.26.0\n");
        throw new Error(`not installed in ${py}`);
      }
      throw new Error(`unexpected execFileSync: ${py} ${args.join(" ")}`);
    });

    expect(findHeadroomPython()).toBe(binPython);
  });

  it("requires Python 3.11 for a managed profile and checks executables without a shell", () => {
    mocks.execFileSync.mockImplementation((_py, args) => {
      if (args[0] === "--version") return Buffer.from("Python 3.10.18\n");
      throw new Error("Unexpected executable probe");
    });
    expect(findHeadroomPython({ preferHeadroom: false })).toBeNull();
    expect(mocks.execFileSync).toHaveBeenCalledWith(
      expect.any(String), ["--version"], expect.objectContaining({ timeout: 2000 }),
    );
  });

  it("keeps top-level installed flag true when extras are readable", async () => {
    global.fetch = vi.fn(async () => new Response("ok", { status: 200 }));
    mocks.execFileSync.mockImplementation((py, args) => {
      if (py === "where" || py === "which") return Buffer.from("C:/Python/Scripts/headroom.exe\n");
      if (["python3", "python"].includes(py) && args[0] === "--version") return Buffer.from("Python 3.13.0\n");
      if (py === "python3" && args.join(" ") === "-m pip show headroom-ai") throw new Error("not installed in python3");
      if (py === "python" && args.join(" ") === "-m pip show headroom-ai") return Buffer.from("Name: headroom-ai\nVersion: 0.26.0\n");
      if (py === "python" && args.join(" ").startsWith("-m pip list ")) return Buffer.from(JSON.stringify([
        { name: "headroom-ai", version: "0.26.0" },
        { name: "tree-sitter", version: "0.25.0" },
        { name: "tree-sitter-language-pack", version: "0.10.0" },
      ]));
      throw new Error(`unexpected execFileSync: ${py} ${args.join(" ")}`);
    });

    const status = await getHeadroomStatus("http://localhost:8787");

    expect(status.installed).toBe(true);
    expect(status.version).toBe("0.26.0");
    expect(status.extras).toEqual({ code: true, ml: false });
  });

  it("treats a reachable external proxy as running without local CLI", async () => {
    global.fetch = vi.fn(async () => new Response("ok", { status: 200 }));
    mocks.execFileSync.mockImplementation(() => { throw new Error("pip unavailable"); });

    const status = await getHeadroomStatus("http://headroom:8787");

    expect(status.installed).toBe(false);
    expect(status.running).toBe(true);
    expect(status.localUrl).toBe(false);
    expect(status.canStart).toBe(false);
    expect(global.fetch).toHaveBeenCalledWith("http://headroom:8787/health", expect.any(Object));
  });

  it("recognizes loopback URLs for managed local mode", () => {
    expect(isLoopbackHeadroomUrl("http://localhost:8787")).toBe(true);
    expect(isLoopbackHeadroomUrl("http://127.0.0.1:8787")).toBe(true);
    expect(isLoopbackHeadroomUrl("http://headroom:8787")).toBe(false);
    expect(isLoopbackHeadroomUrl("not-a-url")).toBe(false);
  });
});
