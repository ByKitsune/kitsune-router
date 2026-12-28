import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseJSONC } from "confbox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST, DELETE } from "@/app/api/cli-tools/pi-settings/route.js";

const getApiKeys = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeys }));
const local = "http://127.0.0.1:20128/v1";
const remote = "https://gateway.example/tenant/v1";
const apply = (fields = {}) => POST(new Request("http://localhost/api/cli-tools/pi-settings", {
  method: "POST", body: JSON.stringify({ baseUrl: local, models: ["route/new"], ...fields }),
}));
const read = () => fs.readFile(file, "utf8");
const provider = async () => parseJSONC(await read(), { allowTrailingComma: true }).providers.kitsunerouter;
let home, dir, file;

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "kitsune-pi-"));
  dir = path.join(home, ".pi", "agent");
  file = path.join(dir, "models.json");
  vi.spyOn(os, "homedir").mockReturnValue(home);
  for (const name of ["PI_CODING_AGENT_DIR", "PATH", "BASE_URL", "NEXT_PUBLIC_BASE_URL"]) vi.stubEnv(name, "");
  vi.stubEnv("PORT", "20128");
  getApiKeys.mockReset().mockResolvedValue([
    { key: "fixture-disabled", isActive: false }, { key: "sk_9router", isActive: true }, { key: "fixture-private-local", isActive: true },
  ]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fs.rm(home, { recursive: true, force: true });
});

async function seed(value) {
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(file, typeof value === "string" ? value : JSON.stringify({ providers: { kitsunerouter: value } }));
}

async function status() {
  const response = await GET();
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const data = await response.json();
  expect(JSON.stringify(data)).not.toContain(home);
  expect(JSON.stringify(data)).not.toMatch(/fixture-private|apiKey|headers|\$TOKEN|!command/);
  return data;
}

describe("Pi custom provider profiles", () => {
  it("bootstraps a private bearer provider without inventing limits for unknown IDs or reading auth.json", async () => {
    expect(await status()).toMatchObject({ installed: false, canReset: false, hasSavedCredential: false });
    expect((await apply({ baseUrl: remote, apiKey: "sk_9router" })).status).toBe(400);
    expect(getApiKeys).not.toHaveBeenCalled();
    expect(await fs.readdir(home)).toEqual([]);
    const result = await apply({ apiKey: "sk_9router", models: ["openai/gpt-4o", "custom/gpt-4o", "team/route", "ds/deepseek-v4-pro"] });
    expect(result.status).toBe(200);
    expect(await result.text()).not.toContain("fixture-private");
    const saved = JSON.parse(await read()).providers.kitsunerouter;
    expect(saved).toMatchObject({ baseUrl: local, api: "openai-completions", apiKey: "fixture-private-local", authHeader: true });
    expect(saved.models[0].input).toEqual(["text", "image"]);
    expect(saved.models[0].contextWindow).toBeGreaterThan(0);
    expect(saved.models[0].maxTokens).toBeGreaterThan(0);
    expect(saved.models[1]).toEqual({ id: "custom/gpt-4o", name: "custom/gpt-4o" });
    expect(saved.models[2]).toEqual({ id: "team/route", name: "team/route" });
    expect(saved.models[3].input).toEqual(["text"]);
    expect(await status()).toMatchObject({ installed: true, hasKitsuneRouter: true, hasSavedCredential: true, settings: { models: saved.models } });
    expect(await fs.readdir(dir)).toEqual(["models.json"]);
    if (process.platform !== "win32") expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
  });

  it("seeds routed efforts and vision for a no-auth OpenCode Free model and honors explicit opt-outs", async () => {
    const id = "oc/deepseek-v4.1-flash-free";
    expect((await apply({ models: [id, { id: "openai/gpt-6.1-terra", reasoning: false, input: ["text"] }] })).status).toBe(200);
    const [free, overridden] = (await provider()).models;
    expect(free).toMatchObject({
      id, reasoning: true, input: ["text", "image"],
      thinkingLevelMap: { off: null, minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: "max" },
    });
    expect(overridden.reasoning).toBe(false);
    expect(overridden.input).toEqual(["text"]);
    expect(overridden).not.toHaveProperty("thinkingLevelMap");
  });

  it("retains unrelated providers and model customizations while applying selected caps and removing only explicit chat IDs", async () => {
    const source = `// personal settings\r\n{
  "providers": {
    "other": {"apiKey":"fixture-private-other", "cost": 9007199254740993},
    "kitsunerouter": {
      "baseUrl":"${remote}", "apiKey":"$TOKEN", "api":"openai-responses", "authHeader":false,
      "headers":{"x-team":"fixture-private-extra"}, "models":[
        // Keep this exact model
        {"id":"team/current", "name":"My model", "maxTokens":32768, "contextWindow":1048576,
         "compat":{"supportsStore":false}, "headers":{"x-id":"fixture-private-model"},
         "reasoning":true,"thinkingLevelMap":{"low":"low","max":"max"}},
        {"id":"keep", "samplingParams":{"owner":9007199254740995}},
        {"id":"remove"},
        {"type":"image", "id":"remove", "api":"pi-image"},
      ],
    },
  }
}`;
    await seed(source);
    const map = { off: "none", minimal: null, low: "low", medium: null, high: "high", xhigh: null, max: "max" };
    const newModel = { id: "team/new", input: ["text", "image"], context_window: 330000, max_tokens: 128000, reasoning: true, thinkingLevelMap: map };
    const result = await apply({ baseUrl: remote, preserveCredential: true, models: ["team/current", newModel], removeModels: ["remove"] });
    expect(result.status).toBe(200);
    const saved = await provider();
    expect(saved).toMatchObject({ apiKey: "$TOKEN", api: "openai-responses", authHeader: false, headers: { "x-team": "fixture-private-extra" } });
    expect(saved.models[0]).toEqual(parseJSONC(source, { allowTrailingComma: true }).providers.kitsunerouter.models[0]);
    expect(saved.models[2]).toEqual({ type: "image", id: "remove", api: "pi-image" });
    expect(saved.models[3]).toEqual({ id: "team/new", name: "team/new", contextWindow: 330000, maxTokens: 128000, input: ["text", "image"], reasoning: true, thinkingLevelMap: map });
    const output = await read();
    for (const value of ["// personal settings", "// Keep this exact model", "9007199254740993", "9007199254740995"]) expect(output).toContain(value);
    const data = await status();
    expect(data.settings.models.map(row => row.id)).toEqual(["team/current", "keep", "team/new"]);
    expect(data.settings.models[2]).toEqual(saved.models[3]);
    expect((await apply({ baseUrl: remote, models: [{ id: "team/new", reasoning: false, thinkingLevelMap: {} }] })).status).toBe(200);
    expect((await provider()).models[3]).not.toHaveProperty("thinkingLevelMap");
    expect((await DELETE()).status).toBe(200);
    expect((await read())).toContain('{"apiKey":"fixture-private-other", "cost": 9007199254740993}');
    expect(await provider()).toBeUndefined();
    expect(getApiKeys).not.toHaveBeenCalled();
  });

  it.each(["!command fixture-private", "$TOKEN", "${TOKEN}", "fixture-private-key"])("never projects or rebinds a saved key expression: %s", async apiKey => {
    await seed({ baseUrl: remote, apiKey, models: [{ id: "existing" }] });
    expect((await apply({ baseUrl: remote, preserveCredential: true })).status).toBe(200);
    expect((await provider()).apiKey).toBe(apiKey);
    expect((await status()).hasSavedCredential).toBe(true);
    const original = await read();
    for (const baseUrl of [local, "https://gateway.example/other"]) {
      expect((await apply({ baseUrl, apiKey: "selected-fixture" })).status).toBe(409);
    }
    expect(getApiKeys).not.toHaveBeenCalled();
    expect(await read()).toBe(original);
  });

  it.each([
    { models: ["", "valid"] }, { models: ["a", " a "] }, { models: [{ id: "a", maxTokens: 16384120000 }] },
    { models: [{ id: "a", contextWindow: "10" }] }, { models: [{ id: "a", max_tokens: 10, maxTokens: 12 }] },
    { models: [{ id: "a", input: ["image", "text"] }] }, { models: [{ id: "a", reasoning: "true" }] },
    { models: [{ id: "a", thinkingLevelMap: null }] }, { models: [{ id: "a", thinkingLevelMap: { high: "ultra" } }] },
    { models: [{ id: "a", headers: { key: "!command" } }] }, { models: ["!command"] },
    { apiKey: "!command" }, { apiKey: "$TOKEN" }, { apiKey: "${TOKEN}" }, { baseUrl: "https://x.test?key=private" },
  ])("refuses unsafe Pi requests before creating models.json (%j)", async input => {
    expect((await apply(input)).status).toBe(400);
    expect(await fs.readdir(home)).toEqual([]);
  });

  it.each([
    { models: [{ type: "image", id: "photo", baseUrl: remote }] }, { headers: { Authorization: "fixture-private" } },
    { modelOverrides: { x: { baseUrl: remote } } }, { models: [{ id: "dup" }, { id: "dup" }] },
    { models: [{ id: "existing", thinkingLevelMap: null }] }, { api: "custom-integration" }, { apiKey: {} }, { oauth: "radius" },
    { apiKey: "${CUSTOM_KEY:-fallback}" },
  ])("does not attach a key to ambiguous or conflicting provider metadata (%j)", async fields => {
    await seed({ baseUrl: local, ...fields });
    const before = await read();
    const result = await apply();
    expect(result.status).toBe(409);
    expect(await result.text()).not.toContain("fixture-private");
    expect(await read()).toBe(before);
    expect(getApiKeys).not.toHaveBeenCalled();
  });

  it("preserves custom effort spellings but refuses to replace a map the editor cannot represent", async () => {
    const model = { id: "custom", reasoning: true, thinkingLevelMap: { high: "fixture-private-custom" } };
    await seed({ baseUrl: local, models: [model] });
    expect((await apply({ models: ["custom"] })).status).toBe(200);
    expect((await provider()).models).toEqual([model]);
    expect((await status()).settings.models[0]).not.toHaveProperty("thinkingLevelMap");
    expect((await apply({ models: [{ id: "custom", thinkingLevelMap: {} }] })).status).toBe(409);
    expect((await provider()).models).toEqual([model]);
  });

  it("uses only the current absolute Pi agent directory, ignoring project settings and rejecting linked paths", async () => {
    const custom = path.join(home, "work");
    vi.stubEnv("PI_CODING_AGENT_DIR", custom);
    expect((await apply({ apiKey: "chosen" })).status).toBe(200);
    const target = path.join(custom, "models.json");
    const original = await fs.readFile(target, "utf8");
    expect(await fs.readdir(home)).toEqual(["work"]);
    expect((await status()).configPath).toBe("$PI_CODING_AGENT_DIR/models.json");
    vi.stubEnv("PI_CODING_AGENT_DIR", "");
    await fs.mkdir(path.dirname(dir));
    await fs.symlink(custom, dir, "dir");
    for (const action of [GET, apply, DELETE]) expect((await action()).status).toBe(409);
    expect(await fs.readFile(target, "utf8")).toBe(original);
  });

  it("rejects bad files, preserves edits racing key lookup and serializes simultaneous additions", async () => {
    const corrupt = '{"apiKey":"fixture-private-bad","providers":';
    await seed(corrupt);
    for (const action of [GET, apply, DELETE]) {
      const response = await action();
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain("fixture-private");
    }
    expect(await read()).toBe(corrupt);
    await seed("{}");
    const concurrent = '{"providers":{"other":{"name":"external"}}}';
    getApiKeys.mockImplementationOnce(async () => {
      await fs.writeFile(file, concurrent);
      return [{ key: "fixture-local", isActive: true }];
    });
    expect((await apply()).status).toBe(409);
    expect(await read()).toBe(concurrent);
    const responses = await Promise.all(["first", "second"].map(id => apply({ models: [id] })));
    expect(responses.map(r => r.status)).toEqual([200, 200]);
    expect((await provider()).models.map(row => row.id).sort()).toEqual(["first", "second"]);
    expect(await fs.readdir(dir)).toEqual(["models.json"]);
  });
});
