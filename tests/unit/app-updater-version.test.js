import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const registry = vi.hoisted(() => vi.fn());
vi.mock("@/shared/utils/ssrfGuard.js", () => ({ fetchPublic: registry }));
import { GET } from "@/app/api/version/route.js";
import { APP_CONFIG, NPM_PACKAGE_NAME } from "@/shared/constants/config.js";

const metadata = version => ({ name: NPM_PACKAGE_NAME, version });
const unavailable = { currentVersion: APP_CONFIG.version, latestVersion: null, hasUpdate: false };
let root;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kitsune-installed-version-"));
  mkdirSync(join(root, "app"));
  vi.spyOn(process, "cwd").mockReturnValue(join(root, "app"));
  vi.stubEnv("KITSUNE_ROUTER_INSTALL_TYPE", "cli");
  vi.stubEnv("KITSUNE_ROUTER_DISABLE_UPDATE_CHECK", "0");
  Object.assign(global.__npmVersionCache, { value: null, fetchedAt: 0 });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  registry.mockReset();
  Object.assign(global.__npmVersionCache, { value: null, fetchedAt: 0 });
  rmSync(root, { recursive: true, force: true });
});

function install(data) {
  writeFileSync(join(root, "package.json"), JSON.stringify(data));
}

async function version(signal) {
  const response = await GET({ signal });
  expect(response.headers.get("cache-control")).toBe("no-store");
  return response.json();
}

describe("installation-aware update notices", () => {
  it("uses the installed CLI even after a manual package replacement while npm latest is cached", async () => {
    install(metadata("1.9.9"));
    registry.mockResolvedValueOnce(Response.json(metadata("1.10.0")));
    expect(await version()).toEqual({ currentVersion: "1.9.9", latestVersion: "1.10.0", hasUpdate: true });
    install(metadata("1.10.0"));
    expect(await version()).toEqual({ currentVersion: "1.10.0", latestVersion: "1.10.0", hasUpdate: false });
    expect(registry).toHaveBeenCalledOnce();
    vi.stubEnv("KITSUNE_ROUTER_INSTALL_TYPE", "docker");
    expect(await version()).toEqual(unavailable);
  });

  it("never queries npm for an image, even with a newer nearby launcher", async () => {
    vi.stubEnv("KITSUNE_ROUTER_INSTALL_TYPE", "docker");
    install(metadata("100.0.0"));
    expect(await version()).toEqual(unavailable);
    expect(registry).not.toHaveBeenCalled();
  });

  it("keeps local version discovery when an operator opts out of notices", async () => {
    install(metadata("3.2.1"));
    vi.stubEnv("KITSUNE_ROUTER_DISABLE_UPDATE_CHECK", "1");
    expect(await version()).toEqual({ ...unavailable, currentVersion: "3.2.1" });
    expect(registry).not.toHaveBeenCalled();
  });

  it("never adopts a neighboring project or an invalid launcher version", async () => {
    install({ name: "unrelated-app", version: "99.0.0" });
    expect(await version()).toEqual(unavailable);
    install(metadata("3.2.1\nmalformed"));
    expect(await version()).toEqual(unavailable);
    expect(registry).not.toHaveBeenCalled();
    vi.stubEnv("KITSUNE_ROUTER_INSTALL_TYPE", "source");
    registry.mockResolvedValueOnce(Response.json(metadata(APP_CONFIG.version)));
    expect(await version()).toEqual({ ...unavailable, latestVersion: APP_CONFIG.version });
  });

  it("does not cache error documents, truncated transfers, invalid release identifiers or a different package", async () => {
    install(metadata(APP_CONFIG.version));
    const release = metadata("99.0.0");
    for (const response of [
      Response.json(release, { status: 503 }),
      Response.json(release, { status: 206 }),
      Response.json(release, { headers: { "Content-Length": "4096" } }),
      Response.json({ ...release, padding: "x".repeat(1024 * 1024) }),
      Response.json({ ...release, name: "unrelated-app" }),
      Response.json(metadata(["99.0.0"])),
      Response.json(metadata("99.0.0-beta.1")),
      new Response("{\"version\":"),
    ]) {
      registry.mockResolvedValueOnce(response);
      expect(await version()).toEqual(unavailable);
    }
    registry.mockResolvedValueOnce(Response.json(release));
    expect(await version()).toMatchObject({ latestVersion: "99.0.0", hasUpdate: true });
  });

  it("cancels a pending body read and never publishes the aborted result", async () => {
    install(metadata(APP_CONFIG.version));
    const controller = new AbortController();
    const cancel = vi.fn();
    registry.mockResolvedValueOnce(new Response(new ReadableStream({
      pull() { controller.abort(); }, cancel,
    }, { highWaterMark: 0 })));
    expect(await version(controller.signal)).toEqual(unavailable);
    expect(cancel).toHaveBeenCalledOnce();
    registry.mockResolvedValueOnce(Response.json(metadata("99.0.0")));
    expect(await version()).toMatchObject({ latestVersion: "99.0.0", hasUpdate: true });
  });
});
