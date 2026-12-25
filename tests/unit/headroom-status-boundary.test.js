import { describe, expect, it, vi } from "vitest";

const fixture = vi.hoisted(() => ({
  status: vi.fn(), settings: { headroomUrl: "http://localhost:8787?token=private-canary" },
  start: vi.fn(), restart: vi.fn(), stop: vi.fn(), install: vi.fn(), remove: vi.fn(),
}));
vi.mock("@/lib/localDb", () => ({ getSettings: async () => fixture.settings }));
vi.mock("@/lib/headroom/detect", () => ({
  DEFAULT_HEADROOM_URL: "http://localhost:8787", getHeadroomStatus: fixture.status,
  isLoopbackHeadroomUrl: url => new URL(url).hostname === "localhost",
}));
vi.mock("@/lib/headroom/process", () => ({
  getManagedPid: () => 987654, startHeadroomProxy: fixture.start, restartHeadroomProxy: fixture.restart,
  stopHeadroomProxy: fixture.stop, installHeadroomExtras: fixture.install, uninstallHeadroomExtras: fixture.remove,
}));
vi.mock("@/lib/headroom/profile", () => ({ HEADROOM_COMPRESSION_EXTRAS: ["code", "ml"] }));
vi.mock("@/dashboardGuard", () => ({ isLocalRequest: () => false, canAccessLocalOnlyRoute: async () => false }));

import { GET } from "@/app/api/headroom/status/route.js";
import { POST as start } from "@/app/api/headroom/start/route.js";
import { POST as restart } from "@/app/api/headroom/restart/route.js";
import { POST as stop } from "@/app/api/headroom/stop/route.js";
import { POST as install, DELETE as remove } from "@/app/api/headroom/extras/route.js";

describe("passive compression discovery", () => {
  it("exposes installed extras without the interpreter, local paths, PID or configured query string", async () => {
    fixture.status.mockResolvedValueOnce({ installed: true, running: true, python: "/private-canary/python", path: "/private-canary/bin",
      localUrl: true, extras: { code: true, ml: false }, version: "0.46.0" });
    const response = await GET(new Request("http://localhost/api/headroom/status"));
    expect(response.headers.get("cache-control")).toBe("no-store");
    const result = await response.json();
    expect(result).toMatchObject({ installed: true, running: true, python: true, managed: true, canManage: false, canStart: false, extras: { code: true, ml: false } });
    expect(JSON.stringify(result)).not.toMatch(/private-canary|987654/);
  });

  it("never signals external endpoints or returns a successful restart for an unowned healthy process", async () => {
    const saved = fixture.settings;
    fixture.settings = { headroomUrl: "http://headroom:8787" };
    try {
      for (const route of [start, restart, stop]) {
        const response = await route();
        expect(response.status).toBe(400);
        expect((await response.json()).code).toBe("EXTERNAL_PROXY");
      }
      for (const operation of [fixture.start, fixture.restart, fixture.stop]) expect(operation).not.toHaveBeenCalled();
      fixture.settings = { headroomUrl: "http://localhost:8989", headroomCodeAware: true, headroomKompress: false };
      fixture.restart.mockResolvedValueOnce({ managed: false, alreadyRunning: true });
      expect((await restart()).status).toBe(409);
      fixture.start.mockResolvedValueOnce({ managed: true, pid: 987654 });
      const started = await start();
      expect(fixture.start).toHaveBeenCalledWith({ url: "http://localhost:8989", codeAware: true, kompress: false });
      expect(await started.json()).toEqual({ success: true, managed: true });
      fixture.stop.mockResolvedValueOnce({ stopped: false });
      expect((await stop()).status).toBe(409);
      fixture.stop.mockRejectedValueOnce(new Error("private-canary"));
      const failed = await stop();
      expect(failed.status).toBe(500);
      expect(await failed.text()).not.toContain("private-canary");
    } finally {
      fixture.settings = saved;
      vi.clearAllMocks();
    }
  });

  it("cannot remove an empty selection and reports conflicting profile operations as 409", async () => {
    const request = value => new Request("http://localhost/api/headroom/extras", { method: "POST", body: JSON.stringify(value) });
    expect((await remove(request({ extras: [] }))).status).toBe(400);
    expect(fixture.remove).not.toHaveBeenCalled();
    fixture.install.mockRejectedValueOnce(Object.assign(new Error("busy"), { code: "INSTALL_BUSY" }));
    expect((await install(request({ extras: ["ml"] }))).status).toBe(409);
    fixture.install.mockRejectedValueOnce(new Error("private-canary"));
    expect(await (await install(request({ extras: [] }))).text()).not.toContain("private-canary");
  });

  it("reports a failed status read as unavailable rather than a fresh not-installed result", async () => {
    fixture.status.mockRejectedValueOnce(new Error("private-canary"));
    const response = await GET(new Request("http://localhost/api/headroom/status"));
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("private-canary");
  });
});
