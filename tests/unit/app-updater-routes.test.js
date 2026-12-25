import { afterEach, describe, expect, it, vi } from "vitest";

const controls = vi.hoisted(() => ({
  headers: vi.fn(), local: vi.fn(), requestAppShutdown: vi.fn(), requestAppUpdate: vi.fn(),
}));
vi.mock("next/headers", () => ({ headers: controls.headers }));
vi.mock("@/dashboardGuard", () => ({ canAccessLocalOnlyRoute: controls.local }));
vi.mock("@/lib/appUpdater", () => controls);

import { POST as devShutdown } from "@/app/api/shutdown/route.js";
import { POST as shutdown } from "@/app/api/version/shutdown/route.js";
import { POST as update } from "@/app/api/version/update/route.js";

afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

describe("shutdown and update requests", () => {
  it("awaits development headers and requires the configured bearer without enabling production shutdown", async () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("SHUTDOWN_SECRET", "synthetic");
    controls.headers.mockResolvedValueOnce(new Headers({ authorization: "Bearer wrong" }));
    expect((await devShutdown()).status).toBe(401);
    expect(controls.requestAppShutdown).not.toHaveBeenCalled();
    controls.headers.mockResolvedValue(new Headers({ authorization: "Bearer synthetic" }));
    controls.requestAppShutdown.mockReturnValue(true);
    expect((await devShutdown()).status).toBe(202);
    vi.stubEnv("NODE_ENV", "production");
    expect((await devShutdown()).status).toBe(403);
    expect(controls.requestAppShutdown).toHaveBeenCalledOnce();
  });

  it("does not acknowledge an unavailable shutdown handler", async () => {
    controls.requestAppShutdown.mockReturnValue(false);
    const response = await shutdown();
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ success: false });
  });

  it("requires production and local authority and only acknowledges a confirmed handoff", async () => {
    const request = new Request("http://localhost/api/version/update", { method: "POST" });
    vi.stubEnv("NODE_ENV", "development");
    expect((await update(request)).status).toBe(403);
    vi.stubEnv("NODE_ENV", "production");
    controls.local.mockResolvedValue(false);
    expect((await update(request)).status).toBe(403);
    expect(controls.requestAppUpdate).not.toHaveBeenCalled();
    controls.local.mockResolvedValue(true);
    controls.requestAppUpdate.mockResolvedValueOnce(null);
    expect((await update(request)).status).toBe(503);
    controls.requestAppUpdate.mockResolvedValueOnce({ statusToken: "ephemeral", statusPort: 20129 });
    const accepted = await update(request);
    expect(accepted.status).toBe(202);
    expect(accepted.headers.get("cache-control")).toBe("no-store");
    expect(await accepted.json()).toMatchObject({ success: true, statusToken: "ephemeral", statusPort: 20129 });
  });
});
