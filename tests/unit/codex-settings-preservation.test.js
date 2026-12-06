import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseTOML } from "confbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE, GET, POST } from "@/app/api/cli-tools/codex-settings/route";

let home;
let config;
let auth;
const apply = (baseUrl = "https://gateway.test/prefix/v1/") => POST(new Request("http://localhost/settings", {
  method: "POST",
  body: JSON.stringify({ model: "my-route", subagentModel: "sub-route", baseUrl, apiKey: "test-gateway-key" }),
}));

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "kitsune-codex-home-"));
  vi.stubEnv("CODEX_HOME", home);
  config = path.join(home, "config.toml");
  auth = path.join(home, "auth.json");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await fs.rm(home, { recursive: true, force: true });
});

describe("Codex custom gateway config", () => {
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
    const updated = parseTOML(status.config);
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
      agents: { subagent: { description: "User-defined role" } },
      model_providers: { other: { name: "Other" } },
    });
    expect(await fs.readFile(auth, "utf8")).toBe(credentials);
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
