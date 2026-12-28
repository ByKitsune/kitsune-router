import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseJSONC } from "confbox";
import { GET, POST, PATCH, DELETE } from "../../src/app/api/cli-tools/opencode-settings/route.js";

const getApiKeys = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeys }));

const sandbox = "/tmp/opencode/zen-wave-20261019/opencode";
const endpoint = "http://localhost/api/cli-tools/opencode-settings";
const applyBody = {
  baseUrl: "http://localhost:20128",
  apiKey: "fixture-key",
  models: ["update", "added"],
  activeModel: "added",
  subagentModel: "added",
};
const source = `// Keep the user's banner.
{
  "$schema": "https://opencode.ai/config.json",
  // Keep this legacy preference and its comment.
  "theme": "catppuccin",
  "permission": { "bash": "ask" },
  "permissions": [{ "action": "shell", "resource": "*", "effect": "ask" }],
  "providers": { "openai": { "settings": { "apiKey": "{env:OPENAI_API_KEY}" } } },
  "agents": { "reviewer": { "description": "Keep native agent" } },
  "plugins": ["custom-plugin",],
  "instructions": ["literal ,} and ,]", "https://example.test/a//b", "quote: \\\" /* not a comment */"],
  "mcp": { "local": { "type": "local", "command": ["fixture",], }, },
  "provider": {
    // Keep the other provider.
    "other": { "options": { "baseURL": "https://example.test/a//b", }, },
    "kitsunerouter": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "My router",
      "options": { "baseURL": "http://old/v1", "apiKey": "old-key", "headers": { "x-custom": "keep" }, },
      "models": {
        // Keep custom model metadata.
        "update": { "name": "My model", "limit": { "context": 32000 }, "modalities": { "input": ["text"], "output": ["text"] }, },
        "keep": { "name": "Keep", },
      },
    },
  },
  "model": "kitsunerouter/update",
  "agent": {
    "reviewer": { "model": "other/review", "prompt": "Keep reviewer" },
    "explorer": { "description": "My explorer", "mode": "subagent", "model": "kitsunerouter/update", "prompt": "Keep explorer", },
  },
}
`;

let dir;
let configDir;

function request(method, body, query = "") {
  return new Request(endpoint + query, {
    method,
    ...(body === undefined ? {} : {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
}

const operations = {
  GET: () => GET(),
  POST: () => POST(request("POST", applyBody)),
  PATCH: () => PATCH(request("PATCH", { clearActiveModel: true })),
  DELETE: () => DELETE(request("DELETE")),
};

async function seed(content = source, name = "opencode.json") {
  await fs.mkdir(configDir, { recursive: true });
  const file = path.join(configDir, name);
  await fs.writeFile(file, content, { mode: 0o600 });
  return file;
}

async function readConfig(file) {
  return parseJSONC(await fs.readFile(file, "utf8"), { allowTrailingComma: true });
}

function expectUnrelated(config) {
  expect(config).toMatchObject({
    $schema: "https://opencode.ai/config.json",
    theme: "catppuccin",
    permission: { bash: "ask" },
    permissions: [{ action: "shell", resource: "*", effect: "ask" }],
    providers: { openai: { settings: { apiKey: "{env:OPENAI_API_KEY}" } } },
    agents: { reviewer: { description: "Keep native agent" } },
    plugins: ["custom-plugin"],
    instructions: ["literal ,} and ,]", "https://example.test/a//b", 'quote: " /* not a comment */'],
    mcp: { local: { type: "local", command: ["fixture"] } },
    provider: { other: { options: { baseURL: "https://example.test/a//b" } } },
    agent: { reviewer: { model: "other/review", prompt: "Keep reviewer" } },
  });
}

beforeEach(async () => {
  getApiKeys.mockReset();
  await fs.mkdir(sandbox, { recursive: true });
  dir = await fs.mkdtemp(path.join(sandbox, "case-"));
  const home = path.join(dir, "home");
  await fs.mkdir(home);
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  // Bun caches the OS home independently of process.env changes in a running process.
  vi.spyOn(os, "homedir").mockReturnValue(home);
  vi.stubEnv("DATA_DIR", path.join(dir, "data"));
  vi.stubEnv("XDG_CONFIG_HOME", "");
  // Exercise config-based installation detection, without invoking an installed CLI.
  vi.stubEnv("PATH", "");
  configDir = path.join(home, ".config", "opencode");
  vi.spyOn(console, "log").mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fs.rm(dir, { recursive: true, force: true });
});

describe("OpenCode settings preserve existing JSONC", () => {
  it.each(["opencode.json", "opencode.jsonc"])("GET reads %s with comments and trailing commas without modifying it", async (name) => {
    const file = await seed(source, name);
    const response = await GET();
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data).toMatchObject({ installed: true, hasKitsuneRouter: true, configPath: file,
      opencode: { models: ["update", "keep"], activeModel: "update", baseURL: "http://old/v1" } });
    expect(data.config).toEqual({ provider: { kitsunerouter: { models: {
      update: { modalities: { input: ["text"], output: ["text"] } }, keep: {},
    } } } });
    expectUnrelated(await readConfig(file));
    expect(await fs.readFile(file, "utf8")).toBe(source);
  });

  it("GET does not strip comma/bracket sequences or comment markers inside JSON strings", async () => {
    const text = String.raw`{"instructions":["literal ,} and ,]","https://example.test//path","escaped \" // /* string */","backslash \\"]}`;
    const file = await seed(text);
    const response = await GET();
    expect(response.status).toBe(200);
    expect((await response.json()).config).toEqual({ provider: {} });
    expect(await readConfig(file)).toEqual(JSON.parse(text));
    expect(await fs.readFile(file, "utf8")).toBe(text);
  });

  it.each(["opencode.json", "opencode.jsonc"])("POST merges into %s while preserving custom settings and comments", async (name) => {
    const file = await seed(source, name);
    const response = await operations.POST();
    expect(response.status).toBe(200);
    expect((await response.json()).configPath).toBe(file);
    const config = await readConfig(file);
    expectUnrelated(config);
    expect(config.provider.kitsunerouter).toMatchObject({
      npm: "@ai-sdk/openai-compatible",
      name: "My router",
      options: { baseURL: "http://localhost:20128/v1", apiKey: "fixture-key" },
      models: {
        update: { name: "My model", limit: { context: 32000 }, modalities: { input: ["text"], output: ["text"] } },
        keep: { name: "Keep" },
        added: { name: "added" },
      },
    });
    expect(config.provider.kitsunerouter.options).not.toHaveProperty("headers");
    expect(config.model).toBe("kitsunerouter/added");
    expect(config.agent.explorer).toEqual({ description: "My explorer", mode: "subagent", model: "kitsunerouter/added", prompt: "Keep explorer" });
    const written = await fs.readFile(file, "utf8");
    for (const comment of ["// Keep the user's banner.", "// Keep this legacy preference and its comment.", "// Keep the other provider.", "// Keep custom model metadata."]) {
      expect(written).toContain(comment);
    }
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    expect(await fs.readdir(configDir)).toEqual([name]);
  });

  it.each([["providers", "settings", "capabilities"], ["provider", "options", "modalities"]])(
    "projects only safe %s fields and confines credentials to their original endpoint", async (providers, settings, modalities) => {
      const baseUrl = "https://gateway.example.test/tenant-a/v1";
      const file = await seed(JSON.stringify({
        mcp: { private: { environment: { PASSWORD: "fixture-mcp-secret" } } },
        [providers]: {
          other: { [settings]: { apiKey: "fixture-unrelated-secret" } },
          kitsunerouter: {
            [settings]: { baseURL: baseUrl, apiKey: "fixture-saved-secret", headers: { cookie: "fixture-cookie-secret" }, timeout: 3000 },
            env: ["FIXTURE_PROVIDER_TOKEN"], headers: { Authorization: "fixture-provider-secret" },
            models: { update: { name: "model label", limit: { context: 10000 }, headers: { "X-Model-Key": "fixture-model-secret" },
              [settings]: { token: "fixture-model-option" }, body: { auth: "fixture-request-secret" },
              variants: [{ id: "fast", headers: { foo: "fixture-variant-secret" } }],
              [modalities]: { input: ["text", "fixture-hidden"], output: ["text"], unrelated: "fixture-hidden" },
            } },
          },
        },
      }));
      const before = await fs.readFile(file, "utf8");
      const status = await (await GET()).json();
      expect(JSON.stringify(status)).not.toMatch(/fixture-|FIXTURE_PROVIDER_TOKEN/i);
      expect(status.config[providers].kitsunerouter.models.update[modalities]).toEqual({ input: ["text"], output: ["text"] });

      const changed = { ...applyBody, baseUrl: "https://gateway.example.test/tenant-b/v1" };
      expect((await POST(request("POST", { ...changed, apiKey: "sk_kitsunerouter" }))).status).toBe(400);
      expect(await fs.readFile(file, "utf8")).toBe(before);
      expect((await POST(request("POST", { ...applyBody, baseUrl, apiKey: undefined }))).status).toBe(200);
      const same = (await readConfig(file))[providers].kitsunerouter;
      expect(same[settings]).toMatchObject({ apiKey: "fixture-saved-secret", headers: { cookie: "fixture-cookie-secret" } });
      expect(same.models.update.variants[0].headers.foo).toBe("fixture-variant-secret");

      expect((await POST(request("POST", changed))).status).toBe(200);
      const stored = await readConfig(file);
      const current = stored[providers].kitsunerouter;
      expect(current[settings]).toEqual({ baseURL: changed.baseUrl, apiKey: applyBody.apiKey, timeout: 3000 });
      expect(current).not.toHaveProperty("headers");
      expect(current).not.toHaveProperty("env");
      expect(current.models.update.variants).toEqual([{ id: "fast" }]);
      expect(JSON.stringify(current)).not.toMatch(/fixture-(?:saved|cookie|provider|model|request|variant)-/);
      expect(stored[providers].other[settings].apiKey).toBe("fixture-unrelated-secret");
      expect(stored.mcp.private.environment.PASSWORD).toBe("fixture-mcp-secret");
    }
  );

  it("uses a stored gateway API key only on the server-configured endpoint", async () => {
    vi.stubEnv("BASE_URL", "https://router.example.test/tenant-a");
    vi.stubEnv("NEXT_PUBLIC_BASE_URL", "");
    getApiKeys.mockResolvedValue([{ key: "fixture-db-credential", isActive: true }]);
    const custom = { ...applyBody, baseUrl: "https://router.example.test/tenant-b", apiKey: undefined };
    expect((await POST(request("POST", custom))).status).toBe(400);
    expect(getApiKeys).not.toHaveBeenCalled();
    const trusted = await POST(request("POST", { ...custom, baseUrl: "https://router.example.test/tenant-a/v1" }));
    expect(trusted.status).toBe(200);
    expect(getApiKeys).toHaveBeenCalledOnce();
    const { configPath } = await trusted.json();
    expect((await readConfig(configPath)).provider.kitsunerouter.options.apiKey).toBe("fixture-db-credential");
    expect(JSON.stringify(await (await GET()).json())).not.toContain("fixture-db-credential");
  });

  it("omits malformed credential-bearing base URLs from status", async () => {
    await seed(JSON.stringify({ provider: {
      kitsunerouter: { options: { baseURL: "https://user:fixture-password@router.example.test/v1" } },
      "9router": { options: { baseURL: "https://router.example.test/v1?key=fixture-password" } },
    } }));
    const status = await (await GET()).json();
    expect(status.opencode.baseURL).toBeNull();
    expect(JSON.stringify(status)).not.toContain("fixture-password");
  });

  it.each(["opencode.json", "opencode.jsonc"])("PATCH changes only the active model in %s", async (name) => {
    const file = await seed(source, name);
    const response = await operations.PATCH();
    expect(response.status).toBe(200);
    expect(await fs.readFile(file, "utf8")).toBe(source.replace('"model": "kitsunerouter/update",\n', '\n'));
    expectUnrelated(await readConfig(file));
    expect(await fs.readdir(configDir)).toEqual([name]);
  });

  it("PATCH with no requested change leaves the file byte-for-byte intact", async () => {
    const file = await seed(source);
    const response = await PATCH(request("PATCH", {}));
    expect(response.status).toBe(200);
    expect(await fs.readFile(file, "utf8")).toBe(source);
  });

  it.each(["opencode.json", "opencode.jsonc"])("DELETE removes the router from %s while preserving user-defined explorer settings", async (name) => {
    const file = await seed(source, name);
    const response = await operations.DELETE();
    expect(response.status).toBe(200);
    const config = await readConfig(file);
    expectUnrelated(config);
    expect(config.provider.kitsunerouter).toBeUndefined();
    expect(config.model).toBeUndefined();
    expect(config.agent.explorer).toEqual({ description: "My explorer", mode: "subagent", prompt: "Keep explorer" });
    expect(await fs.readFile(file, "utf8")).toContain("// Keep the other provider.");
    expect(await fs.readdir(configDir)).toEqual([name]);
  });

  it("DELETE of one model keeps the other model and its explorer selection", async () => {
    const file = await seed(source.replace('"model": "kitsunerouter/update", "prompt"', '"model": "kitsunerouter/keep", "prompt"'));
    const response = await DELETE(request("DELETE", undefined, "?model=update"));
    expect(response.status).toBe(200);
    const config = await readConfig(file);
    expectUnrelated(config);
    expect(config.provider.kitsunerouter.models).toEqual({ keep: { name: "Keep" } });
    expect(config.model).toBe("kitsunerouter/keep");
    expect(config.agent.explorer.model).toBe("kitsunerouter/keep");
  });

  it("creates a new config only when both supported filenames are absent", async () => {
    const response = await operations.POST();
    expect(response.status).toBe(200);
    const file = path.join(configDir, "opencode.json");
    expect((await response.json()).configPath).toBe(file);
    expect(await readConfig(file)).toMatchObject({ model: "kitsunerouter/added", provider: { kitsunerouter: { models: { added: { name: "added" } } } } });
    expect(await fs.readdir(configDir)).toEqual(["opencode.json"]);
    expect((await operations.DELETE()).status).toBe(200);
    expect((await readConfig(file)).agent).toBeUndefined();
  });

  it("repairs a partially installed adapter without clearing another provider's default or reusing an overridden model endpoint", async () => {
    const file = await seed(JSON.stringify({
      model: "other/main", providers: { kitsunerouter: { settings: { baseURL: "http://localhost:20128/v1" }, models: {} } },
    }));
    expect((await POST(request("POST", { ...applyBody, activeModel: "" }))).status).toBe(200);
    const applied = await readConfig(file);
    expect(applied.model).toBe("other/main");
    expect(applied.providers.kitsunerouter.package).toBe("@opencode/ai/providers/openai-compatible");
    applied.providers.kitsunerouter.models.added.settings = { baseURL: "https://other.example/v1" };
    const before = JSON.stringify(applied);
    await fs.writeFile(file, before);
    expect((await POST(request("POST", { ...applyBody, apiKey: "replacement" }))).status).toBe(409);
    expect(await fs.readFile(file, "utf8")).toBe(before);
  });

  it("does not attach a gateway key to a V2 variant with a separate destination", async () => {
    const text = JSON.stringify({ providers: { kitsunerouter: {
      settings: { baseURL: "http://localhost:20128/v1" },
      models: { update: { variants: [{ id: "fast", settings: { baseURL: "https://other.example/v1" } }] } },
    } } });
    const file = await seed(text);
    expect((await POST(request("POST", { ...applyBody, apiKey: undefined }))).status).toBe(409);
    expect(getApiKeys).not.toHaveBeenCalled();
    expect(await fs.readFile(file, "utf8")).toBe(text);
  });

  it("uses the published V2 Responses package on a gateway change without moving provider settings", async () => {
    const adapter = "@opencode/ai/providers/openai-compatible-responses";
    const file = await seed(JSON.stringify({ providers: { kitsunerouter: {
      package: adapter, settings: { baseURL: "https://old.example/v1", apiKey: "private-old" },
      models: { update: { name: "My route", headers: { "x-team": "private-team" } } },
    } } }));
    expect((await operations.POST()).status).toBe(200);
    const provider = (await readConfig(file)).providers.kitsunerouter;
    expect(provider.package).toBe("@opencode/ai/providers/openai-compatible/responses");
    expect(provider.models.update).toEqual({ name: "My route" });
    expect(JSON.stringify(provider)).not.toContain("private-");
  });

  it("creates a native V2 provider alongside existing providers and resolves every model reference", async () => {
    const file = await seed('{"providers":{"other":{"env":["OTHER_KEY"]}}}', "opencode.jsonc");
    const response = await POST(request("POST", { ...applyBody, subagentModel: "oc/team/explorer" }));
    expect(response.status).toBe(200);
    const config = await readConfig(file);
    expect(config.provider).toBeUndefined();
    expect(config.agent).toBeUndefined();
    expect(config.providers.other).toEqual({ env: ["OTHER_KEY"] });
    expect(config.providers.kitsunerouter).toMatchObject({
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: "http://localhost:20128/v1", apiKey: "fixture-key" },
      models: { "oc/team/explorer": { name: "oc/team/explorer" } },
    });
    expect(config.agents.explorer.model).toBe("kitsunerouter/oc/team/explorer");
    const status = await (await GET()).json();
    expect(status).toMatchObject({ hasKitsuneRouter: true, opencode: { activeModel: "added", subagentModel: "oc/team/explorer" } });
  });

  it.each([
    ["provider", "modalities"],
    ["providers", "capabilities"],
  ])("writes verified route modalities for %s and leaves unknown routes unspecified", async (providers, field) => {
    const file = await seed(JSON.stringify({ [providers]: { kitsunerouter: { models: {
      "cx/gpt-6.2-sol": { name: "My route override", [field]: { input: ["text"] } },
    } } } }));
    const ids = ["ds/deepseek-v4-pro", "openai/gpt-4o", "cx/gpt-6.2-sol", "custom/gpt-4o", "ds/unknown", "my-combo"];
    expect((await POST(request("POST", { ...applyBody, models: ids, activeModel: ids[0], subagentModel: ids[1] }))).status).toBe(200);
    const models = (await readConfig(file))[providers].kitsunerouter.models;
    expect(models["ds/deepseek-v4-pro"][field]).toEqual({ input: ["text"], output: ["text"] });
    expect(models["openai/gpt-4o"][field].input).toContain("image");
    expect(models["cx/gpt-6.2-sol"]).toEqual({ name: "My route override", [field]: { input: ["text"] } });
    for (const id of ["custom/gpt-4o", "ds/unknown", "my-combo"]) expect(models[id]).toEqual({ name: id });
  });

  it("reads and clears explicit V2 model selections while preserving user metadata and agent instructions", async () => {
    const file = await seed(JSON.stringify({
      providers: { kitsunerouter: {
        package: "@opencode/ai/providers/openai-compatible/responses",
        settings: { baseURL: "https://old.example/v1", timeout: 10000 },
        models: { added: { name: "My alias", modelID: "oc/team/main" } },
      } },
      agents: { explorer: { system: "Keep this prompt", model: { providerID: "kitsunerouter", model: "added" } } },
      model: { providerID: "kitsunerouter", model: "added", variant: "high" },
    }));
    expect((await (await GET()).json()).opencode).toMatchObject({ activeModel: "added", subagentModel: "added" });
    expect((await operations.PATCH()).status).toBe(200);
    expect((await readConfig(file)).model).toBeUndefined();
    expect((await operations.POST()).status).toBe(200);
    expect((await readConfig(file)).providers.kitsunerouter).toMatchObject({
      package: "@opencode/ai/providers/openai-compatible/responses",
      settings: { timeout: 10000 },
      models: { added: { name: "My alias", modelID: "oc/team/main" } },
    });
    expect((await DELETE(request("DELETE", undefined, "?model=added"))).status).toBe(200);
    expect((await readConfig(file)).model).toBe("kitsunerouter/update");
    expect((await operations.DELETE()).status).toBe(200);
    const config = await readConfig(file);
    expect(config.providers).toEqual({});
    expect(config.agents.explorer.system).toBe("Keep this prompt");
    expect(config.agents.explorer.model).toBeUndefined();
    expect(config.model).toBeUndefined();
  });

  it.each([
    ["kitsunerouter/team/primary#fast", { providerID: "kitsunerouter", model: "team/primary", variant: "high" }],
    [{ providerID: "kitsunerouter", model: "team/primary", variant: "fast" }, "kitsunerouter/team/primary#high"],
  ])("preserves native V2 variant selections when applying a model and clears them when it is removed", async (main, explorer) => {
    const file = await seed(JSON.stringify({
      providers: { kitsunerouter: { models: { "team/primary": {}, other: {} } } },
      agents: { explorer: { model: explorer, description: "My explorer" } },
      model: main,
    }));
    const status = await (await GET()).json();
    expect(status.opencode).toMatchObject({ activeModel: "team/primary", subagentModel: "team/primary" });
    expect((await POST(request("POST", {
      ...applyBody, models: ["team/primary", "other"], activeModel: "team/primary", subagentModel: "team/primary",
    }))).status).toBe(200);
    expect(await readConfig(file)).toMatchObject({ model: main, agents: { explorer: { model: explorer } } });
    expect((await DELETE(request("DELETE", undefined, "?model=team%2Fprimary"))).status).toBe(200);
    const updated = await readConfig(file);
    expect(updated.model).toBe("kitsunerouter/other");
    expect(updated.agents.explorer).toEqual({ description: "My explorer", mode: "subagent" });
  });

  it.each(["/gateway/", "/gateway/v1", "/gateway/v1///"])("POST keeps the gateway prefix and only one version suffix for %s", async (suffix) => {
    const response = await POST(request("POST", {
      ...applyBody,
      baseUrl: `https://router.example.test${suffix}`,
      models: ["oc/team/main"],
      activeModel: "oc/team/main",
      subagentModel: "oc/team/explorer",
    }));
    expect(response.status).toBe(200);
    const { opencode } = await (await GET()).json();
    expect(opencode.baseURL).toBe("https://router.example.test/gateway/v1");
    expect(opencode.activeModel).toBe("oc/team/main");
    expect(opencode.subagentModel).toBe("oc/team/explorer");
    expect(opencode.models).toEqual(["oc/team/main", "oc/team/explorer"]);
  });

  it("registers an explicit active model and uses it for the explorer by default", async () => {
    const response = await POST(request("POST", {
      ...applyBody, models: ["oc/first"], activeModel: "oc/selected", subagentModel: "",
    }));
    expect(response.status).toBe(200);
    const { opencode } = await (await GET()).json();
    expect(opencode.subagentModel).toBe(opencode.activeModel);
    expect(opencode.models).toEqual(["oc/first", "oc/selected"]);
  });

  it.each([
    { baseUrl: "https://router.example.test/v1?query=1" },
    { baseUrl: "file:///etc/" },
    { models: [null, "  "] },
  ])("rejects invalid endpoint or model selections before creating a config", async (input) => {
    expect((await POST(request("POST", { ...applyBody, ...input }))).status).toBe(400);
    await expect(fs.stat(configDir)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each(["PATCH", "DELETE"])("%s does not create an absent config", async (method) => {
    expect((await operations[method]()).status).toBe(200);
    await expect(fs.stat(configDir)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("uses XDG_CONFIG_HOME consistently for all methods instead of the default home config", async () => {
    const homeFile = await seed('{"theme":"untouched home"}');
    vi.stubEnv("XDG_CONFIG_HOME", path.join(dir, "xdg"));
    configDir = path.join(dir, "xdg", "opencode");
    const file = await seed(source, "opencode.jsonc");
    expect((await (await GET()).json()).configPath).toBe(file);
    for (const method of ["POST", "PATCH", "DELETE"]) {
      expect((await operations[method]()).status).toBe(200);
      expectUnrelated(await readConfig(file));
      expect(await fs.readFile(homeFile, "utf8")).toBe('{"theme":"untouched home"}');
      expect(await fs.readdir(configDir)).toEqual(["opencode.jsonc"]);
    }
  });

  it("does not fall back to the home config when the XDG config is malformed", async () => {
    const homeFile = await seed('{"theme":"untouched home"}');
    vi.stubEnv("XDG_CONFIG_HOME", path.join(dir, "xdg"));
    configDir = path.join(dir, "xdg", "opencode");
    const file = await seed('{"mcp":', "opencode.jsonc");
    expect((await operations.POST()).status).toBeGreaterThanOrEqual(400);
    expect(await fs.readFile(file, "utf8")).toBe('{"mcp":');
    expect(await fs.readFile(homeFile, "utf8")).toBe('{"theme":"untouched home"}');
    expect(await fs.readdir(configDir)).toEqual(["opencode.jsonc"]);
  });

  it.each(Object.keys(operations))("%s refuses ambiguous sibling config files without modifying either", async (method) => {
    const json = await seed('{"theme":"json"}');
    const jsonc = await seed(source, "opencode.jsonc");
    const response = await operations[method]();
    expect(response.status).toBe(409);
    expect((await response.json()).error).toMatch(/opencode\.json.*opencode\.jsonc/);
    expect(await fs.readFile(json, "utf8")).toBe('{"theme":"json"}');
    expect(await fs.readFile(jsonc, "utf8")).toBe(source);
  });

  for (const name of ["opencode.json", "opencode.jsonc"]) {
    it.each(Object.keys(operations))(`%s fails closed on malformed ${name}`, async (method) => {
      const malformed = '{"mcp": {"private": true}, "model":';
      const file = await seed(malformed, name);
      const response = await operations[method]();
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect((await response.json()).error).toContain(name);
      expect(await fs.readFile(file, "utf8")).toBe(malformed);
      expect(await fs.readdir(configDir)).toEqual([name]);
    });
  }

  it.each(["", "null", "[]", '"not an object"', '{"theme":"keep"} /* unterminated'])('POST refuses non-object or invalid JSONC %j', async (content) => {
    const file = await seed(content);
    expect((await operations.POST()).status).toBeGreaterThanOrEqual(400);
    expect(await fs.readFile(file, "utf8")).toBe(content);
  });

  it.each(Object.keys(operations))("%s reports a real filesystem read failure instead of treating it as absent", async (method) => {
    await fs.mkdir(path.join(configDir, "opencode.jsonc"), { recursive: true });
    const response = await operations[method]();
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect((await response.json()).error).toContain("opencode.jsonc");
    expect(await fs.readdir(configDir)).toEqual(["opencode.jsonc"]);
  });

  it("POST does not replace an existing file when reading it is denied", async () => {
    const file = await seed(source);
    const readFile = fs.readFile.bind(fs);
    vi.spyOn(fs, "readFile").mockImplementation((target, ...args) => {
      if (String(target) === file) return Promise.reject(Object.assign(new Error("fixture denied"), { code: "EACCES" }));
      return readFile(target, ...args);
    });
    expect((await operations.POST()).status).toBeGreaterThanOrEqual(400);
    expect(await readFile(file, "utf8")).toBe(source);
  });

  it("POST treats a dangling config symlink as an error rather than a missing file", async () => {
    await fs.mkdir(configDir, { recursive: true });
    const file = path.join(configDir, "opencode.jsonc");
    const target = path.join(dir, "missing-target");
    await fs.symlink(target, file);
    expect((await operations.POST()).status).toBeGreaterThanOrEqual(400);
    expect(await fs.readlink(file)).toBe(target);
    await expect(fs.stat(target)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await fs.readdir(configDir)).toEqual(["opencode.jsonc"]);
  });

  it("does not remove the entire provider for empty, repeated or stale single-model selections", async () => {
    const file = await seed();
    for (const query of ["?model=", "?model=update&model=keep"]) {
      expect((await DELETE(request("DELETE", undefined, query))).status).toBe(400);
    }
    expect((await DELETE(request("DELETE", undefined, "?model=stale"))).status).toBe(200);
    expect(await fs.readFile(file, "utf8")).toBe(source);
  });

  it("uses owner-only replacement permissions and preserves native environment credentials at the same gateway", async () => {
    const file = await seed(JSON.stringify({ providers: { kitsunerouter: {
      env: ["KITSUNE_ROUTER_API_KEY"], settings: { baseURL: "http://localhost:20128/v1" },
    } } }));
    await fs.chmod(file, 0o644);
    const result = await POST(request("POST", { ...applyBody, apiKey: undefined }));
    expect(result.status).toBe(200);
    expect(getApiKeys).not.toHaveBeenCalled();
    const provider = (await readConfig(file)).providers.kitsunerouter;
    expect(provider.env).toEqual(["KITSUNE_ROUTER_API_KEY"]);
    expect(provider.settings).toEqual({ baseURL: "http://localhost:20128/v1" });
    expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
  });

  it("refuses live file symlinks and ambiguous provider namespaces without editing the target", async () => {
    const other = path.join(dir, "unrelated.json");
    const file = await seed();
    await fs.rename(file, other);
    await fs.symlink(other, file);
    for (const action of Object.values(operations)) expect((await action()).status).toBe(409);
    expect(await fs.readFile(other, "utf8")).toBe(source);
    await fs.unlink(file);
    const ambiguous = '{"provider":{"kitsunerouter":{}},"providers":{"kitsunerouter":{}}}';
    await seed(ambiguous);
    for (const action of Object.values(operations)) expect((await action()).status).toBe(409);
    expect(await fs.readFile(file, "utf8")).toBe(ambiguous);
  });

  it.each([
    '{"provider":{"kitsunerouter":{},"kitsunerouter":{"models":{"old":{}}}}}',
    '{"providers":{"kitsunerouter":{"models":[]}}}',
  ])("preserves malformed provider shapes rather than replacing them", async content => {
    const file = await seed(content);
    expect((await operations.POST()).status).toBeGreaterThanOrEqual(400);
    expect(await fs.readFile(file, "utf8")).toBe(content);
  });

  it("concurrent POST requests retain both added models", async () => {
    const file = await seed('{"theme":"keep"}');
    const responses = await Promise.all(["first", "second"].map((model) => POST(request("POST", {
      ...applyBody, models: [model], activeModel: model,
    }))));
    const bodies = await Promise.all(responses.map((response) => response.json()));
    expect(responses.map((response) => response.status), JSON.stringify(bodies)).toEqual([200, 200]);
    expect(await readConfig(file)).toMatchObject({ theme: "keep", provider: { kitsunerouter: { models: {
      first: { name: "first" }, second: { name: "second" },
    } } } });
    expect(await fs.readdir(configDir)).toEqual(["opencode.json"]);
  });

  it("POST refuses to overwrite an external edit made after its initial read", async () => {
    const file = await seed(source);
    const externalEdit = '{"theme":"externally changed", "instructions":["keep this edit"]}';
    const readFile = fs.readFile.bind(fs);
    let edited = false;
    vi.spyOn(fs, "readFile").mockImplementation(async (target, ...args) => {
      const result = await readFile(target, ...args);
      if (String(target) === file && !edited) {
        edited = true;
        await fs.writeFile(file, externalEdit);
      }
      return result;
    });
    expect((await operations.POST()).status).toBe(409);
    expect(await readFile(file, "utf8")).toBe(externalEdit);
    expect(await fs.readdir(configDir)).toEqual(["opencode.json"]);
  });

  it("POST leaves the original file intact and cleans up when atomic replacement fails", async () => {
    const file = await seed(source);
    vi.spyOn(fs, "rename").mockRejectedValue(Object.assign(new Error("fixture denied"), { code: "EACCES" }));
    expect((await operations.POST()).status).toBeGreaterThanOrEqual(400);
    expect(await fs.readFile(file, "utf8")).toBe(source);
    expect(await fs.readdir(configDir)).toEqual(["opencode.json"]);
  });
});
