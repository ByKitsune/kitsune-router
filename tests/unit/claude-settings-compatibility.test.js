import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { normalizeClaudeCodeBaseUrl } from "../../open-sse/utils/providerNodeUrl.js";
import { parseJSONC } from "confbox";

vi.mock("next/server", () => ({ NextResponse: { json: (body, init) => Response.json(body, init) } }));
const getApiKeys = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeys }));
import { DELETE, GET, POST } from "../../src/app/api/cli-tools/claude-settings/route.js";

let home, file;
const request = (env, options = {}) => POST(new Request("http://dashboard.example/settings", {
  method: "POST", body: JSON.stringify({ env, ...options }),
}));
const read = async () => JSON.parse(await readFile(file, "utf8"));

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "kitsune-claude-settings-"));
  file = path.join(home, ".claude", "settings.json");
  vi.spyOn(os, "homedir").mockReturnValue(home);
  vi.stubEnv("CLAUDE_CONFIG_DIR", undefined);
  vi.stubEnv("BASE_URL", "https://dashboard.example/proxy/gateway");
  vi.stubEnv("NEXT_PUBLIC_BASE_URL", "");
  vi.stubEnv("PORT", "20128");
  getApiKeys.mockReset().mockResolvedValue([{ isActive: true, key: "fixture-local-key" }]);
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await rm(home, { recursive: true, force: true }); });

describe("Claude Code gateway settings", () => {
  it.each([
    ["https://v1", "https://v1"],
    ["https://v1/team/v1", "https://v1/team"],
    ["https://gateway.example/team/v1/v1/messages", "https://gateway.example/team/v1"],
    ["http://127.0.0.1:20128/", "http://127.0.0.1:20128"],
    ["https://gateway.example/proxy/team/v1/", "https://gateway.example/proxy/team"],
    ["https://gateway.example/proxy/team/v1/messages/", "https://gateway.example/proxy/team"],
    ["https://gateway.example/v1/services/team/", "https://gateway.example/v1/services/team"],
  ])("writes the SDK base for %s and preserves its prefix", async (input, expected) => {
    expect(normalizeClaudeCodeBaseUrl(input)).toBe(expected);
    const res = await request({ ANTHROPIC_BASE_URL: input, ANTHROPIC_AUTH_TOKEN: "fixture-explicit" });
    expect(res.status).toBe(200);
    expect((await read()).env).toEqual({
      ANTHROPIC_BASE_URL: expected, ANTHROPIC_AUTH_TOKEN: "fixture-explicit",
      ...(expected.startsWith("https:") ? { KITSUNE_ROUTER_CLAUDE_ENDPOINT: expected } : {}),
    });
    expect(getApiKeys).not.toHaveBeenCalled();
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });
  it.each(["https://name:pass@gateway.example", "https://gateway.example?key=x", "https://gateway.example/#token", "file:///no", "", null])(
    "rejects a non-base URL before writing or selecting a key", async (value) => {
      expect((await request({ ANTHROPIC_BASE_URL: value })).status).toBe(400);
      await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
      expect(getApiKeys).not.toHaveBeenCalled();
    }
  );

  it("limits status to visible settings and keeps unrelated fields and the old token at the same destination", async () => {
    const remote = "https://gateway.example/mount";
    const old = {
      hooks: { hidden: "hook-secret" },
      env: {
        ANTHROPIC_BASE_URL: remote + "/v1", ANTHROPIC_AUTH_TOKEN: "fixture-saved",
        ANTHROPIC_DEFAULT_FABLE_MODEL: "cc/fixture", CLAUDE_CODE_AUTO_COMPACT_WINDOW: "198000",
        CLOUD_TOKEN: "other-secret",
      },
    };
    await mkdir(path.dirname(file));
    await writeFile(file, JSON.stringify(old));
    await writeFile(path.join(home, ".claude.json"), JSON.stringify({ mcpServers: { exa: { headers: { Authorization: "mcp-secret" } } } }));
    const res = await GET();
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      // A foreign gateway URL is visible in settings but is NOT this Kitsune
      // Router connection (cheaper-inference/OmniRoute#22815).
      installed: true, settingsPath: file, hasKitsuneRouter: false, hasAuthToken: true, exaMcpEnabled: true,
      settings: { env: { ANTHROPIC_BASE_URL: remote + "/v1", ANTHROPIC_DEFAULT_FABLE_MODEL: "cc/fixture", CLAUDE_CODE_AUTO_COMPACT_WINDOW: "198000" } },
    });
    expect((await request({ ANTHROPIC_BASE_URL: remote, ANTHROPIC_DEFAULT_OPUS_MODEL: "cc/opus" })).status).toBe(200);
    expect(await read()).toMatchObject({ ...old, env: { ...old.env, ANTHROPIC_BASE_URL: remote, ANTHROPIC_DEFAULT_OPUS_MODEL: "cc/opus" } });
    expect(JSON.parse(await readFile(path.join(home, ".claude.json"), "utf8")).mcpServers.exa.headers.Authorization).toBe("mcp-secret");
    expect(getApiKeys).not.toHaveBeenCalled();
  });

  it("reports hasKitsuneRouter only for the trusted local gateway endpoint (OmniRoute#22815)", async () => {
    const local = { env: { ANTHROPIC_BASE_URL: "http://127.0.0.1:20128/v1", ANTHROPIC_AUTH_TOKEN: "fixture-local" } };
    await mkdir(path.dirname(file));
    await writeFile(file, JSON.stringify(local));
    await writeFile(path.join(home, ".claude.json"), JSON.stringify({}));
    const res = await GET();
    expect((await res.json()).hasKitsuneRouter).toBe(true);
  });

  it("selects a database key only for its approved endpoint and requires explicit selection for other gateways", async () => {
    const local = "https://dashboard.example/proxy/gateway";
    const other = "https://other.example/team/gateway";
    expect((await request({ ANTHROPIC_BASE_URL: local + "/v1" })).status).toBe(200);
    expect((await read()).env.ANTHROPIC_AUTH_TOKEN).toBe("fixture-local-key");
    getApiKeys.mockClear();
    expect((await request({ ANTHROPIC_BASE_URL: other, ANTHROPIC_AUTH_TOKEN: "sk_kitsunerouter" })).status).toBe(400);
    expect((await read()).env.ANTHROPIC_BASE_URL).toBe(local);
    expect((await request({ ANTHROPIC_BASE_URL: other, ANTHROPIC_AUTH_TOKEN: "fixture-destination-key" })).status).toBe(200);
    expect((await read()).env).toEqual({ ANTHROPIC_BASE_URL: other, ANTHROPIC_AUTH_TOKEN: "fixture-destination-key", KITSUNE_ROUTER_CLAUDE_ENDPOINT: other });
    expect((await (await GET()).json()).hasKitsuneRouter).toBe(true);
    expect(getApiKeys).not.toHaveBeenCalled();
  });

  it("preserves an independent API credential and hides legacy URL credentials from status", async () => {
    await mkdir(path.dirname(file));
    const content = JSON.stringify({ env: { ANTHROPIC_API_KEY: "fixture-private", ANTHROPIC_BASE_URL: "https://user:pass@example.test?api_key=abc" } });
    await writeFile(file, content);
    expect((await (await GET()).json()).settings).toEqual({ env: {} });
    expect((await request({ ANTHROPIC_BASE_URL: "https://gateway.example", ANTHROPIC_AUTH_TOKEN: "fixture-explicit" })).status).toBe(409);
    expect(await readFile(file, "utf8")).toBe(content);
  });

  it("reads, applies, and resets the configured profile while preserving the default profile", async () => {
    const profile = path.join(home, "work-profile");
    const profileSettings = path.join(profile, "settings.json");
    const profileConfig = path.join(profile, ".claude.json");
    const defaultConfig = path.join(home, ".claude.json");
    const endpoint = "https://gateway.example/team";
    const unrelatedSettings = { model: "fixture-model", env: { ANTHROPIC_BASE_URL: "https://default.example", ENV_UNRELATED: "preserved" } };
    const unrelatedConfig = { mcpServers: { exa: { url: "https://default-mcp.example" } } };
    const profileMcp = { mcpServers: { other: { type: "http", url: "https://other-mcp.example" } } };
    await mkdir(path.dirname(file));
    await mkdir(profile);
    await writeFile(file, JSON.stringify(unrelatedSettings));
    await writeFile(defaultConfig, JSON.stringify(unrelatedConfig));
    await writeFile(profileSettings, JSON.stringify({ env: { ENV_UNRELATED: "preserved" } }));
    await writeFile(profileConfig, JSON.stringify(profileMcp));
    vi.stubEnv("CLAUDE_CONFIG_DIR", profile);

    expect(await (await GET()).json()).toMatchObject({ installed: true, settingsPath: profileSettings, exaMcpEnabled: false });
    expect((await request({ ANTHROPIC_BASE_URL: endpoint, ANTHROPIC_AUTH_TOKEN: "fixture-profile-key" }, { exaMcpEnabled: true })).status).toBe(200);
    expect(await (await GET()).json()).toMatchObject({ installed: true, settingsPath: profileSettings, hasAuthToken: true, exaMcpEnabled: true, settings: { env: { ANTHROPIC_BASE_URL: endpoint } } });
    const readJson = async (filePath) => JSON.parse(await readFile(filePath, "utf8"));
    expect((await readJson(profileConfig)).mcpServers).toMatchObject({ ...profileMcp.mcpServers, exa: { type: "http" } });
    expect((await DELETE()).status).toBe(200);
    expect((await readJson(profileSettings)).env).toEqual({ ENV_UNRELATED: "preserved" });
    expect(await readJson(profileConfig)).toEqual(profileMcp);
    expect(await read()).toEqual(unrelatedSettings);
    expect(await readJson(defaultConfig)).toEqual(unrelatedConfig);
  });

  it("serializes concurrent model-only changes without altering comments, command literals, custom Exa or unrelated environment entries", async () => {
    const custom = '{"mcpServers":{"exa":{"command":"operator","args":["--custom"]}}}';
    const pathToMcp = path.join(home, ".claude.json");
    await mkdir(path.dirname(file));
    await writeFile(pathToMcp, custom);
    await writeFile(file, `{
      // Keep this command exactly.
      "hooks": {"end": {"command": "printf 'literal ,} // ,]'",},},
      "env": {"ANTHROPIC_BASE_URL":"http://localhost:20128", "KEEP":"true",},
    }`);
    const updates = await Promise.all([
      request({ ANTHROPIC_DEFAULT_HAIKU_MODEL: "cc/a" }, { exaMcpEnabled: true }),
      request({ ANTHROPIC_DEFAULT_OPUS_MODEL: "cc/b" }, { exaMcpEnabled: false }),
    ]);
    expect(updates.map(res => res.status)).toEqual([200, 200]);
    const text = await readFile(file, "utf8");
    expect(text).toContain("// Keep this command exactly.");
    expect(parseJSONC(text, { allowTrailingComma: true })).toMatchObject({
      hooks: { end: { command: "printf 'literal ,} // ,]'" } },
      env: { ANTHROPIC_DEFAULT_HAIKU_MODEL: "cc/a", ANTHROPIC_DEFAULT_OPUS_MODEL: "cc/b", KEEP: "true" },
    });
    expect((await DELETE()).status).toBe(200);
    expect(parseJSONC(await readFile(file, "utf8"), { allowTrailingComma: true }).env).toEqual({ KEEP: "true" });
    expect(await readFile(pathToMcp, "utf8")).toBe(custom);
  });

  it("rejects a malformed MCP document before changing the active profile", async () => {
    const original = '{"env":{"ANTHROPIC_BASE_URL":"http://localhost:20128"}}';
    await mkdir(path.dirname(file));
    await writeFile(file, original);
    await writeFile(path.join(home, ".claude.json"), '{"mcpServers":{"private":"fixture-secret"');
    for (const action of [GET, () => request({ ANTHROPIC_DEFAULT_HAIKU_MODEL: "cc/haiku" }, { exaMcpEnabled: true }), DELETE]) {
      const response = await action();
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(await response.text()).not.toContain("fixture-secret");
      expect(await readFile(file, "utf8")).toBe(original);
    }
  });

  it("leaves unowned settings untouched during a reset and rejects unrelated environment writes", async () => {
    const original = '{"env":{"ANTHROPIC_BASE_URL":"https://localhost.other.example","ANTHROPIC_AUTH_TOKEN":"fixture-private","KITSUNE_ROUTER_CLAUDE_ENDPOINT":"https://gateway.example"}}';
    await mkdir(path.dirname(file));
    await writeFile(file, original);
    expect((await DELETE()).status).toBe(200);
    expect((await request({ UNRELATED: "change" })).status).toBe(400);
    expect((await request({ ANTHROPIC_AUTH_TOKEN: "sk_kitsunerouter" })).status).toBe(400);
    expect(await readFile(file, "utf8")).toBe(original);
  });

  it("does not create an MCP config when applying or resetting with Exa disabled", async () => {
    const profile = path.join(home, "new-profile");
    vi.stubEnv("CLAUDE_CONFIG_DIR", profile);
    const response = await request({ ANTHROPIC_BASE_URL: "https://gateway.example", ANTHROPIC_AUTH_TOKEN: "fixture-profile-key" }, { exaMcpEnabled: false });
    expect(response.status).toBe(200);
    expect((await DELETE()).status).toBe(200);
    await expect(stat(path.join(profile, ".claude.json"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
  });
});
