import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseTOML } from "confbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE, GET, POST } from "@/app/api/cli-tools/codex-settings/route";

const db = vi.hoisted(() => ({ getApiKeys: vi.fn() }));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => db);

let home;
let config;
let auth;
const apply = (baseUrl = "https://gateway.test/prefix/v1/", fields = {}) => POST(new Request("http://localhost/settings", {
  method: "POST",
  body: JSON.stringify({ model: "my-route", subagentModel: "sub-route", baseUrl, apiKey: "test-gateway-key", ...fields }),
}));

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "kitsune-codex-home-"));
  vi.stubEnv("CODEX_HOME", home);
  vi.stubEnv("PORT", "20128");
  vi.stubEnv("BASE_URL", "https://operator.example/gateway");
  vi.stubEnv("NEXT_PUBLIC_BASE_URL", "");
  db.getApiKeys.mockReset().mockResolvedValue([{ isActive: true, key: "local-db-fixture" }]);
  config = path.join(home, "config.toml");
  auth = path.join(home, "auth.json");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await fs.rm(home, { recursive: true, force: true });
});

describe("Codex custom gateway config", () => {
  it("preserves hand-written TOML and restores previous selectors after repeated Apply and Reset", async () => {
    const original = [
      "# Personal setup", "model = 'old-model' # my chat", 'model_provider = "personal"', 'model_reasoning_effort = "medium"',
      'service_tier = "flex"', "", "[agents] # Agent defaults", 'default_subagent_model = "personal-agent"',
      "[model_providers.personal]", 'name = "Personal"', 'env_key = "PRIVATE_KEY"',
      "[mcp_servers.personal]", "args = [", '  "# text", # essential option', "  'escaped\\literal',", "]", "",
    ].join("\r\n");
    await fs.writeFile(config, original);
    expect((await apply()).status).toBe(200);
    expect((await apply(undefined, { model: "next", subagentModel: undefined })).status).toBe(200);
    const active = await fs.readFile(config, "utf8");
    expect(active).toContain('model = "next" # my chat');
    expect(active).toContain(original.slice(original.indexOf("[model_providers.personal]")));
    expect(active).not.toMatch(/(?<!\r)\n/);
    expect(parseTOML(active)).toMatchObject({ agents: { default_subagent_model: "sub-route" }, model_reasoning_effort: "medium", service_tier: "flex" });
    expect((await DELETE()).status).toBe(200);
    const result = await fs.readFile(config, "utf8");
    expect(parseTOML(result)).toEqual(parseTOML(original));
    expect(result).toContain("# Personal setup");
    expect(result).toContain("# Agent defaults");
    expect(result).not.toContain("test-gateway-key");
  });

  it("updates an inline bearer table without losing auxiliary headers or comments, then strips old authentication on a move", async () => {
    const text = `model_provider = "kitsunerouter"
[model_providers.kitsunerouter]
base_url = "https://gateway.test/prefix/v1"
http_headers = { authorization = "Bearer old-key", X-Trace = "old-tenant" } # custom
[projects."/foo.bar"]
trust_level = 'untrusted' # keep
`;
    await fs.writeFile(config, text);
    expect((await apply()).status).toBe(200);
    const next = await fs.readFile(config, "utf8");
    expect(parseTOML(next).model_providers.kitsunerouter.http_headers).toEqual({ Authorization: "Bearer test-gateway-key", "X-Trace": "old-tenant" });
    expect(next).toContain("# custom");
    expect(next).toContain(text.slice(text.indexOf("[projects.")));
    expect((await apply("https://elsewhere.test", { apiKey: "replacement" })).status).toBe(200);
    expect(parseTOML(await fs.readFile(config, "utf8")).model_providers.kitsunerouter.http_headers).toEqual({ Authorization: "Bearer replacement" });
  });

  it("bootstraps the configured absolute CODEX_HOME even when its directory is not yet present", async () => {
    const fresh = path.join(home, "new", "codex");
    vi.stubEnv("CODEX_HOME", fresh);
    expect((await apply()).status).toBe(200);
    expect(parseTOML(await fs.readFile(path.join(fresh, "config.toml"), "utf8")).model).toBe("my-route");
    await expect(fs.stat(config)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("applies and resets the gateway in CODEX_HOME while preserving native credentials and named roles", async () => {
    const credentials = '{"auth_mode":"chatgpt","OPENAI_API_KEY":"fixture-openai","tokens":{"refresh_token":"fixture-token"}}\n';
    await fs.writeFile(auth, credentials);
    await fs.writeFile(config, `model_provider = "other"
[model_providers.other]
name = "Other"
[model_providers.kitsunerouter]
request_max_retries = 0
stream_idle_timeout_ms = 30000
[agents.subagent]
description = "User-defined role"
`);
    expect((await (await GET()).json()).hasKitsuneRouter).toBe(false);
    expect((await apply()).status).toBe(200);
    const status = await (await GET()).json();
    expect(status).toMatchObject({ installed: true, hasKitsuneRouter: true, configPath: config });
    expect(status.hasSavedCredential).toBe(true);
    expect(status.config).not.toContain("test-gateway-key");
    const updated = parseTOML(await fs.readFile(config, "utf8"));
    expect(updated).toMatchObject({
      model_provider: "kitsunerouter", model: "my-route",
      agents: { default_subagent_model: "sub-route", subagent: { description: "User-defined role" } },
      model_providers: {
        kitsunerouter: {
          request_max_retries: 0, stream_idle_timeout_ms: 30000, base_url: "https://gateway.test/prefix/v1",
          wire_api: "responses", http_headers: { Authorization: "Bearer test-gateway-key" },
        },
        other: { name: "Other" },
      },
    });
    expect((await DELETE()).status).toBe(200);
    expect(parseTOML(await fs.readFile(config, "utf8"))).toEqual({
      model_provider: "other",
      agents: { subagent: { description: "User-defined role" } },
      model_providers: { other: { name: "Other" } },
    });
    expect(await fs.readFile(auth, "utf8")).toBe(credentials);
  });

  it("redacts other providers, MCP and gateway credentials, and retains the credential only at its saved destination", async () => {
    const existing = `model_provider = "kitsunerouter"
model = "old"
[model_providers.kitsunerouter]
base_url = "https://gateway.test/prefix/v1"
[model_providers.kitsunerouter.http_headers]
Authorization = "Bearer saved-key-fixture"
[model_providers.unrelated.http_headers]
Authorization = "Bearer unrelated-key-fixture"
[mcp_servers.example.env]
SECRET = "private-mcp-fixture"
`;
    await fs.writeFile(config, existing, { mode: 0o644 });
    const response = await GET();
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body.hasSavedCredential).toBe(true);
    expect(parseTOML(body.config)).toEqual({
      model_provider: "kitsunerouter", model: "old",
      model_providers: { kitsunerouter: { base_url: "https://gateway.test/prefix/v1" } },
    });
    for (const secret of ["saved-key-fixture", "unrelated-key-fixture", "private-mcp-fixture"]) {
      expect(JSON.stringify(body)).not.toContain(secret);
    }
    const retain = { apiKey: undefined, preserveCredential: true };
    expect((await apply("https://other.test/v1", retain)).status).toBe(409);
    expect((await apply("https://gateway.test/different/v1", retain)).status).toBe(409);
    expect(await fs.readFile(config, "utf8")).toBe(existing);
    expect((await apply(undefined, retain)).status).toBe(200);
    if (process.platform !== "win32") expect((await fs.stat(config)).mode & 0o777).toBe(0o600);
    const updated = parseTOML(await fs.readFile(config, "utf8"));
    expect(updated.model).toBe("my-route");
    expect(updated.model_providers.kitsunerouter.http_headers.Authorization).toBe("Bearer saved-key-fixture");
    expect(updated.model_providers.unrelated.http_headers.Authorization).toBe("Bearer unrelated-key-fixture");
    expect(updated.mcp_servers.example.env.SECRET).toBe("private-mcp-fixture");
    expect((await apply(undefined, { apiKey: "replacement-fixture" })).status).toBe(200);
    const replaced = parseTOML(await fs.readFile(config, "utf8"));
    expect(replaced.model_providers.kitsunerouter.http_headers.Authorization).toBe("Bearer replacement-fixture");
  });

  it("refuses to follow config symlinks for status, apply and reset", async () => {
    const target = path.join(home, "operator.toml");
    const existing = 'model = "other"\n';
    await fs.writeFile(target, existing);
    await fs.symlink(target, config);
    for (const action of [GET, apply, DELETE]) expect((await action()).status).toBe(409);
    expect(await fs.readlink(config)).toBe(target);
    expect(await fs.readFile(target, "utf8")).toBe(existing);
  });

  it("looks up a dashboard key only for a known listener or configured gateway endpoint", async () => {
    for (const [base, key] of [["https://outside.example", "sk_kitsunerouter"], ["http://localhost:9999", undefined],
      ["https://operator.example/other", "sk_9router"], ["http://localhost/settings", undefined]]) {
      expect((await apply(base, { apiKey: key })).status).toBe(400);
    }
    expect(db.getApiKeys).not.toHaveBeenCalled();
    for (const base of ["http://localhost:20128/", "https://operator.example/gateway/v1/"]) {
      expect((await apply(base, { apiKey: undefined })).status).toBe(200);
      expect(parseTOML(await fs.readFile(config, "utf8")).model_providers.kitsunerouter.http_headers.Authorization).toBe("Bearer local-db-fixture");
    }
    expect(db.getApiKeys).toHaveBeenCalledTimes(2);
  });

  it("repairs stale credentials without erasing same-tenant command options, then removes them on a tenant switch", async () => {
    await fs.writeFile(config, `model_provider = "kitsunerouter"
[model_providers.kitsunerouter]
base_url = "http://localhost:20128/v1"
request_max_retries = 0
[model_providers.kitsunerouter.http_headers]
authorization = "Bearer sk_9router"
X-Trace = "same-tenant"
[mcp_servers.editor]
command = "fixture"
args = ["--text", "literal # [model_providers.kitsunerouter]"]
`);
    expect((await (await GET()).json()).hasSavedCredential).toBe(false);
    expect((await apply("http://localhost:20128", { apiKey: "" })).status).toBe(200);
    const result = parseTOML(await fs.readFile(config, "utf8"));
    expect(result.model_providers.kitsunerouter.http_headers).toEqual({ Authorization: "Bearer local-db-fixture", "X-Trace": "same-tenant" });
    expect((await apply("https://other.example/team")).status).toBe(200);
    const moved = parseTOML(await fs.readFile(config, "utf8"));
    expect(moved.model_providers.kitsunerouter.http_headers).toEqual({ Authorization: "Bearer test-gateway-key" });
    expect(moved.mcp_servers.editor).toEqual({ command: "fixture", args: ["--text", "literal # [model_providers.kitsunerouter]"] });
  });

  it("does not overwrite a config externally updated while the key is being selected", async () => {
    await fs.writeFile(config, 'model = "original"\n');
    const changed = 'model = "editor"\n';
    db.getApiKeys.mockImplementationOnce(async () => {
      await fs.writeFile(config, changed);
      return [{ isActive: true, key: "fixture-key" }];
    });
    expect((await apply("http://localhost:20128", { apiKey: undefined })).status).toBe(409);
    expect(await fs.readFile(config, "utf8")).toBe(changed);
    expect(await fs.readdir(home)).toEqual(["config.toml"]);
  });

  it("replaces the old gateway's model-only subagent role with the supported scalar", async () => {
    await fs.writeFile(config, '[agents.subagent]\nmodel = "old-route"\n');
    expect((await apply("http://localhost:20128/")).status).toBe(200);
    const parsed = parseTOML(await fs.readFile(config, "utf8"));
    expect(parsed.agents).toEqual({ default_subagent_model: "sub-route" });
    expect(parsed.model_providers.kitsunerouter.base_url).toBe("http://localhost:20128/v1");
  });

  it("preserves subagent settings when resetting an inactive gateway", async () => {
    await fs.writeFile(config, 'model_provider = "other"\n[agents]\ndefault_subagent_model = "own-route"\n[model_providers.kitsunerouter]\nname = "Kitsune Router"\n');
    expect((await DELETE()).status).toBe(200);
    const parsed = parseTOML(await fs.readFile(config, "utf8"));
    expect(parsed).toMatchObject({ model_provider: "other", agents: { default_subagent_model: "own-route" } });
    expect(parsed.model_providers?.kitsunerouter).toBeUndefined();
  });

  it("rejects malformed TOML or invalid URLs without replacing the configuration", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const malformed = 'model = "missing end';
    await fs.writeFile(config, malformed);
    expect((await apply("not-a-url")).status).toBe(400);
    expect((await apply()).status).toBe(500);
    expect(await fs.readFile(config, "utf8")).toBe(malformed);
  });
});
