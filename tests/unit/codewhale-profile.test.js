import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ getApiKeys: vi.fn() }));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => db);
vi.mock("next/server", () => ({
  NextResponse: { json: (body, init) => Response.json(body, init) },
}));

import { DELETE, GET, POST } from "../../src/app/api/cli-tools/deepseek-tui-settings/route.js";
import { buildCodewhaleProfile } from "../../src/shared/utils/codewhaleConfig.js";

const baseUrl = "https://kitsune.example/api/v1/";
const apiKey = 'fixture-"key';
const model = "provider/model";
const post = (fields = {}) => POST(new Request("http://gateway.example/profile", {
  method: "POST", body: JSON.stringify({ baseUrl, apiKey, model, ...fields }),
}));
let home;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "codewhale-config-"));
  vi.spyOn(os, "homedir").mockReturnValue(home);
  vi.stubEnv("CODEWHALE_HOME", "");
  vi.stubEnv("PORT", "20128");
  vi.stubEnv("BASE_URL", "https://operator.example/router");
  vi.stubEnv("NEXT_PUBLIC_BASE_URL", "");
  db.getApiKeys.mockReset().mockResolvedValue([{ isActive: true, key: "local-db-fixture" }]);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await rm(home, { recursive: true, force: true });
});

describe("Codewhale and DeepSeek TUI profiles", () => {
  it("writes the dedicated current profile, retains the primary and reads back no keys", async () => {
    const dir = path.join(home, "my install");
    vi.stubEnv("CODEWHALE_HOME", dir);
    await mkdir(dir);
    const primary = path.join(dir, "config.toml");
    const existing = '# primary\nprovider = "custom"\n';
    await writeFile(primary, existing);
    const profile = path.join(dir, "kitsune-router.toml");
    expect((await post()).status).toBe(200);
    expect(await readFile(profile, "utf8")).toBe(buildCodewhaleProfile(baseUrl, apiKey, model));
    expect((await stat(profile)).mode & 0o777).toBe(0o600);
    const status = await (await GET()).json();
    expect(status).toMatchObject({ installed: true, client: "codewhale", configPath: profile, hasKitsuneRouter: true });
    expect(status.settings["providers.openai"]).toEqual({ base_url: "https://kitsune.example/api/v1", model });
    expect(JSON.stringify(status)).not.toContain("api_key");
    expect((await DELETE()).status).toBe(200);
    await expect(stat(profile)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(primary, "utf8")).toBe(existing);
  });

  it("protects a manually extended profile on both apply and reset", async () => {
    const dir = path.join(home, ".codewhale");
    await mkdir(dir);
    const profile = path.join(dir, "kitsune-router.toml");
    const existing = buildCodewhaleProfile(baseUrl, apiKey, model) + '\n[tools]\nenabled = true\n';
    await writeFile(profile, existing);
    expect((await post()).status).toBe(409);
    expect((await DELETE()).status).toBe(409);
    const status = await (await GET()).json();
    expect(status.hasKitsuneRouter).toBe(false);
    expect(status.settings["providers.openai"].model).toBe(model);
    expect(await readFile(profile, "utf8")).toBe(existing);
  });

  it("retains the historical path and reset format for an existing legacy-only install", async () => {
    const dir = path.join(home, ".deepseek");
    await mkdir(dir);
    const config = path.join(dir, "config.toml");
    await writeFile(config, 'provider = "deepseek"\r\n');
    expect((await post()).status).toBe(200);
    expect(await (await GET()).json()).toMatchObject({ client: "deepseek", hasKitsuneRouter: true, configPath: config });
    expect((await DELETE()).status).toBe(200);
    expect(await readFile(config, "utf8")).toBe('provider = "deepseek"\n');
  });

  it("rejects invalid gateway URLs before creating a profile", async () => {
    const url = "file:///not-http";
    expect(buildCodewhaleProfile(url, apiKey, model)).toBeNull();
    const result = await POST(new Request("http://gateway.example/profile", {
      method: "POST", body: JSON.stringify({ baseUrl: url, apiKey, model }),
    }));
    expect(result.status).toBe(400);
    await expect(stat(path.join(home, ".codewhale"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([".deepseek", ".codewhale"])("withholds credential-bearing URLs in both managed and custom %s profiles", async (layout) => {
    const dir = path.join(home, layout);
    await mkdir(dir);
    const profile = path.join(dir, layout === ".deepseek" ? "config.toml" : "kitsune-router.toml");
    for (const url of ["https://user:url-secret@example.test/v1", "https://example.test/v1?token=url-secret", "https://example.test/v1#url-secret"]) {
      for (const extra of ["", "\n[tools]\nenabled = true\n"]) {
        await writeFile(profile, buildCodewhaleProfile(baseUrl, apiKey, model).replace("https://kitsune.example/api/v1", url) + extra);
        const res = await GET();
        const body = await res.json();
        expect(body.settings["providers.openai"]).toEqual({ model });
        expect(JSON.stringify(body)).not.toContain("url-secret");
      }
    }
  });

  it.each([".deepseek", ".codewhale"])("limits automatic keys in %s to verified endpoints, preserves explicit choices", async (layout) => {
    const dir = path.join(home, layout);
    await mkdir(dir);
    const profile = path.join(dir, layout === ".deepseek" ? "config.toml" : "kitsune-router.toml");
    if (layout === ".deepseek") await writeFile(profile, 'provider = "deepseek"\n');
    for (const baseUrl of ["https://gateway.example", "http://localhost:20129", "https://operator.example/another"]) {
      expect((await post({ baseUrl, apiKey: undefined })).status).toBe(400);
      expect((await post({ baseUrl, apiKey: "sk_9router" })).status).toBe(400);
    }
    expect(db.getApiKeys).not.toHaveBeenCalled();
    expect((await post({ baseUrl: "https://outside.example/v1", apiKey: "operator-supplied" })).status).toBe(200);
    expect((await post({ baseUrl: "https://outside.example/v1", apiKey: undefined, model: "updated" })).status).toBe(200);
    expect(await readFile(profile, "utf8")).toContain('api_key = "operator-supplied"');
    expect(db.getApiKeys).not.toHaveBeenCalled();
    for (const baseUrl of ["http://localhost:20128", "https://operator.example/router/v1"]) {
      expect((await post({ baseUrl, apiKey: undefined })).status).toBe(200);
      expect(await readFile(profile, "utf8")).toContain('api_key = "local-db-fixture"');
    }
    expect(db.getApiKeys).toHaveBeenCalledTimes(2);
  });

  it("honors an explicit Codewhale home even when the legacy client has existing state", async () => {
    const dir = path.join(home, ".deepseek");
    await mkdir(dir);
    const legacy = path.join(dir, "config.toml");
    await writeFile(legacy, "# independent settings");
    const isolated = path.join(home, "isolated");
    vi.stubEnv("CODEWHALE_HOME", isolated);
    expect((await post()).status).toBe(200);
    expect(await readFile(path.join(isolated, "kitsune-router.toml"), "utf8")).toContain("providers.openai");
    expect(await readFile(legacy, "utf8")).toBe("# independent settings");
  });
});
