import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { parseTOML } from "confbox";
import * as claude from "@/app/api/cli-tools/claude-settings/route.js";
import * as codex from "@/app/api/cli-tools/codex-settings/route.js";
import * as opencode from "@/app/api/cli-tools/opencode-settings/route.js";
import * as hermes from "@/app/api/cli-tools/hermes-settings/route.js";
import { matchKnownEndpoint } from "@/app/(dashboard)/dashboard/cli-tools/components/cliEndpointMatch.js";
import { isTrustedGatewayEndpoint } from "@/lib/cliTools/trustedGatewayEndpoint.js";

const getApiKeys = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeys }));

describe("CLI Tools API key resolution (#4399)", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("matches the actual local port and exact configured gateway routes independently of the caller", () => {
    vi.stubEnv("PORT", "30130");
    vi.stubEnv("BASE_URL", "https://gateway.example/prefix/");
    vi.stubEnv("NEXT_PUBLIC_BASE_URL", "https://alternate.example:4444");
    for (const base of ["http://localhost:30130", "http://127.0.0.1:30130/api/v1", "http://[::1]:30130/v1",
      "https://gateway.example/prefix/v1", "https://alternate.example:4444/v1"]) expect(isTrustedGatewayEndpoint(base)).toBe(true);
    for (const base of ["http://localhost:20128", "http://gateway.example/prefix", "https://gateway.example/other",
      "http://localhost:30130/other", "https://name@alternate.example:4444/v1", "https://alternate.example/v1"]) {
      expect(isTrustedGatewayEndpoint(base)).toBe(false);
    }
  });

  it("compares the exact local listener or tunnel route instead of matching host and path substrings", () => {
    const opts = { tunnelPublicUrl: "https://gateway.example/mount/" };
    for (const base of ["http://127.0.0.1:20128/api/v1", "http://[::1]:20128", "https://gateway.example/mount/v1/"]) {
      expect(matchKnownEndpoint(base, opts)).toBe(true);
    }
    for (const base of ["http://localhost.example:20128", "https://example/127.0.0.1", "http://localhost:20129",
      "https://gateway.example/mount-extra", "https://gateway.example/mount/other", "https://user@gateway.example/mount"]) {
      expect(matchKnownEndpoint(base, opts)).toBe(false);
    }
  });
});

const tools = [
  ["codex", codex, "config.toml", content => parseTOML(content).model_providers.kitsunerouter.http_headers.Authorization],
  ["claude", claude, "settings.json", content => JSON.parse(content).env.ANTHROPIC_AUTH_TOKEN],
  ["opencode", opencode, "opencode/opencode.json", content => JSON.parse(content).provider.kitsunerouter.options.apiKey],
  ["hermes", hermes, ".env", content => content.trim()],
];

describe.each(tools)("%s gateway key resolution", (tool, route, filename, credential) => {
  let dir;
  const local = "http://localhost:20128";
  const apply = (apiKey, baseUrl = local) => route.POST(new Request("http://localhost/settings", {
    method: "POST",
    body: JSON.stringify(tool === "claude"
      ? { env: { ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_AUTH_TOKEN: apiKey } }
      : { baseUrl, model: "team/route", apiKey }),
  }));

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "kitsune-cli-key-"));
    vi.spyOn(os, "homedir").mockReturnValue(dir);
    for (const name of ["CODEX_HOME", "CLAUDE_CONFIG_DIR", "XDG_CONFIG_HOME", "HERMES_HOME"]) vi.stubEnv(name, dir);
    vi.stubEnv("PORT", "20128");
    vi.stubEnv("BASE_URL", "");
    vi.stubEnv("NEXT_PUBLIC_BASE_URL", "");
    vi.stubEnv("PATH", "");
    getApiKeys.mockReset();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await rm(dir, { force: true, recursive: true });
  });

  it("uses a usable active key for a trusted endpoint and never transfers it to another destination", async () => {
    getApiKeys.mockResolvedValue([
      { isActive: false, key: "fixture-disabled" }, { isActive: true, key: "sk_9router" },
      { isActive: true, key: " " }, { isActive: true, key: "fixture-active" },
    ]);
    expect((await apply(" sk_kitsunerouter ")).status).toBe(200);
    const file = path.join(dir, filename);
    const original = await readFile(file, "utf8");
    expect(credential(original)).toBe(tool === "codex" ? "Bearer fixture-active" : tool === "hermes" ? "KITSUNE_ROUTER_API_KEY=fixture-active" : "fixture-active");
    expect((await apply("sk_9router", "https://localhost.other.example")).status).toBe(tool === "hermes" ? 409 : 400);
    expect(await readFile(file, "utf8")).toBe(original);
    expect(getApiKeys).toHaveBeenCalledOnce();
    const response = await route.GET();
    expect(response.headers.get("cache-control")).toBe("no-store");
    const result = await response.json();
    expect(result).toMatchObject({ installed: true, hasKitsuneRouter: true });
    expect(JSON.stringify(result)).not.toContain("fixture-active");
  });

  it("does not create a config without a real key, including on database failure", async () => {
    getApiKeys.mockResolvedValue([{ isActive: true, key: "sk_kitsunerouter" }, { isActive: false, key: "fixture-disabled" }]);
    expect((await apply(undefined)).status).toBe(400);
    expect((await apply("<API_KEY_FROM_DASHBOARD>")).status).toBe(400);
    getApiKeys.mockRejectedValueOnce(new Error("fixture-private-database-error"));
    const failure = await apply("sk_9router");
    expect(failure.status).toBe(500);
    expect(await failure.text()).not.toContain("fixture-private");
    expect(await readdir(dir)).toEqual([]);
  });
});
