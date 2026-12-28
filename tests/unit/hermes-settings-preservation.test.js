import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { parseYAML } from "confbox";
import { GET, POST, DELETE } from "@/app/api/cli-tools/hermes-settings/route.js";
import { GET as profiles } from "@/app/api/cli-tools/hermes-profiles/route.js";

const getApiKeys = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeys }));
const endpoint = "http://localhost:20128/api/cli-tools/hermes-settings";
const local = "http://127.0.0.1:20128/v1";
const apply = (options = {}) => POST(new Request(endpoint, {
  method: "POST", body: JSON.stringify({ model: "team/current", baseUrl: `${local}/`, apiKey: "fixture-selected", ...options }),
}));
const status = async () => (await GET()).json();
const read = file => fs.readFile(file, "utf8");
let root, dir, yaml, env;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "kitsune-hermes-"));
  dir = path.join(root, "work");
  yaml = path.join(dir, "config.yaml");
  env = path.join(dir, ".env");
  await fs.mkdir(dir);
  vi.spyOn(os, "homedir").mockReturnValue(root);
  vi.stubEnv("PORT", "20128");
  vi.stubEnv("HERMES_HOME", dir);
  vi.stubEnv("BASE_URL", "https://gateway.example/team");
  vi.stubEnv("NEXT_PUBLIC_BASE_URL", "");
  vi.stubEnv("PATH", "");
  getApiKeys.mockReset().mockResolvedValue([{ isActive: true, key: "fixture-active" }]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
});

describe("Hermes Agent profile edits", () => {
  it("discovers only identified real profiles and scopes status, key repair and reset to the selected profile", async () => {
    const work = path.join(dir, "profiles", "work");
    const worker = path.join(dir, "profiles", "worker");
    const namedEnv = path.join(work, ".env");
    const namedYaml = path.join(work, "config.yaml");
    await fs.mkdir(work, { recursive: true });
    await fs.mkdir(worker);
    await fs.mkdir(path.join(dir, "profiles", "logs"));
    await fs.mkdir(path.join(dir, "profiles", ".archive"));
    await fs.writeFile(path.join(dir, "profiles", ".archive", "config.yaml"), "model: hidden");
    await fs.writeFile(path.join(worker, "SOUL.md"), "private-worker");
    await fs.writeFile(namedEnv, "BOT_TOKEN=private-work\n");
    await fs.symlink(work, path.join(dir, "profiles", "linked"), "dir");
    await fs.writeFile(yaml, "model: private-default\n");
    await fs.writeFile(env, "KITSUNE_ROUTER_API_KEY=private-default\n");
    const available = await profiles();
    expect(available.headers.get("cache-control")).toBe("no-store");
    expect(await available.json()).toEqual({ profiles: [{ name: "default" }, { name: "work" }, { name: "worker" }] });
    const request = new Request(`${endpoint}?profile=work`);
    const initial = await (await GET(request)).json();
    expect(initial).toMatchObject({ profile: "work", installed: true, hasKitsuneRouter: false, settings: { model: null } });
    expect(JSON.stringify(initial)).not.toContain(root);
    const result = await apply({ profile: "work" });
    expect(result.status).toBe(200);
    expect(await result.text()).not.toContain(root);
    expect(parseYAML(await read(namedYaml)).model.default).toBe("team/current");
    expect(await read(namedEnv)).toBe("BOT_TOKEN=private-work\nKITSUNE_ROUTER_API_KEY=fixture-selected\n");
    const view = await (await GET(request)).json();
    expect(view).toMatchObject({ profile: "work", hasSavedCredential: true, hasKitsuneRouter: true, canReset: true });
    expect(JSON.stringify(view)).not.toMatch(/private-|fixture-selected/);
    await fs.writeFile(namedEnv, "BOT_TOKEN=private-work\n");
    expect(await (await GET(request)).json()).toMatchObject({ canReset: true, hasKitsuneRouter: false, hasSavedCredential: false });
    expect((await apply({ profile: "work", apiKey: null, preserveCredential: true })).status).toBe(409);
    expect((await apply({ profile: "work", apiKey: null })).status).toBe(200);
    expect(await read(namedEnv)).toContain("KITSUNE_ROUTER_API_KEY=fixture-active");
    expect((await DELETE(new Request(`${endpoint}?profile=work`, { method: "DELETE" }))).status).toBe(200);
    expect(await read(namedEnv)).toBe("BOT_TOKEN=private-work\n");
    expect(parseYAML(await read(namedYaml))).toEqual({});
    expect(await read(yaml)).toBe("model: private-default\n");
    expect(await read(env)).toBe("KITSUNE_ROUTER_API_KEY=private-default\n");
    expect(await fs.readdir(worker)).toEqual(["SOUL.md"]);
  });

  it("does not recreate a removed profile when it disappears during key selection", async () => {
    const work = path.join(dir, "profiles", "work");
    await fs.mkdir(work, { recursive: true });
    await fs.writeFile(path.join(work, "SOUL.md"), "identity");
    getApiKeys.mockImplementationOnce(async () => {
      await fs.rm(work, { recursive: true });
      return [{ key: "private-not-written", isActive: true }];
    });
    expect((await apply({ profile: "work", apiKey: null })).status).toBe(409);
    expect(await fs.readdir(path.join(dir, "profiles"))).toEqual([]);
  });

  it("rejects ambiguous selectors, missing or linked profiles and bulk writes before touching the default", async () => {
    await fs.mkdir(path.join(dir, "profiles", "empty"), { recursive: true });
    await fs.symlink(root, path.join(dir, "profiles", "linked"), "dir");
    expect((await apply({ profile: "empty" })).status).toBe(404);
    expect((await apply({ profile: "missing" })).status).toBe(404);
    expect((await apply({ profile: "linked" })).status).toBe(409);
    for (const name of ["", ".", "../other", "a/b", "x.y", "a".repeat(65), null, [1]]) {
      expect((await apply({ profile: name })).status).toBe(400);
    }
    expect((await apply({ applyToAll: true })).status).toBe(400);
    expect((await DELETE(new Request(`${endpoint}?profile=default&profile=work`, { method: "DELETE" }))).status).toBe(400);
    expect((await DELETE(new Request(`${endpoint}?profile=default`, { method: "DELETE", body: JSON.stringify({ profile: "work" }) }))).status).toBe(400);
    expect(await fs.readdir(dir)).toEqual(["profiles"]);
    expect(await fs.readdir(path.join(dir, "profiles", "empty"))).toEqual([]);
  });

  it("never rotates a shared variable between distinct trusted gateways or a second dotenv reference", async () => {
    expect((await apply()).status).toBe(200);
    const previous = await read(yaml);
    expect((await apply({ baseUrl: "https://gateway.example/team", apiKey: "alternate" })).status).toBe(409);
    const shared = "KITSUNE_ROUTER_API_KEY=fixture-selected\nANOTHER=${KITSUNE_ROUTER_API_KEY:-unset}\n";
    await fs.writeFile(env, shared);
    expect((await apply({ apiKey: "alternate" })).status).toBe(409);
    expect(await read(yaml)).toBe(previous);
    expect(await read(env)).toBe(shared);
  });

  it("applies once across column-zero comments and resets only direct gateway fields, preserving CRLF and commands", async () => {
    const before = [
      "# Profile", "model: # main", "    default: 'team/old' # sticky", "    context_length: 1000000",
      "# interrupted", "", "# resumed", "    provider: custom", `    base_url: ${local}`,
      "    api_mode: chat_completions", "    'api_key': 'fixture-private'", "    nested:", "      api_key: keep-nested",
      "# Editor commands", "commands:", "  build: |", "    model:", "      api_key: literal", "    echo '$&'", "",
    ].join("\r\n");
    const originalEnv = ["OPENAI_API_KEY=fixture-openai", 'BOT_TOKEN="line one', "KITSUNE_ROUTER_API_KEY=literal", 'last"', ""].join("\r\n");
    await fs.writeFile(yaml, before, { mode: 0o644 });
    await fs.writeFile(env, originalEnv, { mode: 0o644 });
    const response = await GET();
    expect(response.headers.get("cache-control")).toBe("no-store");
    const view = await response.json();
    expect(view.settings.model).toEqual({ default: "team/old", provider: "custom", base_url: local });
    expect(view.hasKitsuneRouter).toBe(false);
    expect(JSON.stringify(view)).not.toMatch(/fixture-|keep-nested|api_key/);
    const model = 'team/"model" #1 $&';
    expect((await apply({ model })).status).toBe(200);
    const next = await read(yaml);
    expect(parseYAML(next)).toEqual({
      ...parseYAML(before),
      model: { ...parseYAML(before).model, default: model, api_key: "${KITSUNE_ROUTER_API_KEY}" },
    });
    expect(next).toContain("# interrupted\r\n\r\n# resumed\r\n");
    expect(next).toContain("# sticky\r\n");
    expect(next.endsWith(before.slice(before.indexOf("# Editor commands")))).toBe(true);
    expect(next).not.toMatch(/(?<!\r)\n/);
    expect(await read(env)).toBe(`${originalEnv}KITSUNE_ROUTER_API_KEY=fixture-selected\r\n`);
    for (const file of [yaml, env]) if (process.platform !== "win32") expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    expect((await apply({ model, apiKey: undefined })).status).toBe(200);
    expect(await read(yaml)).toBe(next);
    expect(getApiKeys).not.toHaveBeenCalled();
    expect(await status()).toMatchObject({ installed: true, hasKitsuneRouter: true, settings: { model: { default: model } } });
    expect((await DELETE()).status).toBe(200);
    const reset = await read(yaml);
    expect(parseYAML(reset)).toEqual({
      model: { context_length: 1000000, api_mode: "chat_completions", nested: { api_key: "keep-nested" } },
      commands: parseYAML(before).commands,
    });
    expect(reset.endsWith(before.slice(before.indexOf("# Editor commands")))).toBe(true);
    expect(await read(env)).toBe(originalEnv);
  });

  it.each(['model: "" # fresh', "'model': {}", "# only comments", "---\nmodel:\n  # comment", ""])('handles a fresh Hermes sentinel without duplicating the model (%j)', async initial => {
    await fs.writeFile(yaml, initial);
    expect((await apply()).status).toBe(200);
    expect(parseYAML(await read(yaml))).toEqual({ model: {
      default: "team/current", provider: "custom", base_url: local, api_key: "${KITSUNE_ROUTER_API_KEY}",
    } });
    expect((await DELETE()).status).toBe(200);
    expect((await status()).settings.model).toBeNull();
  });

  it("retains a legacy OpenAI reference at its trusted URL, never reusing or replacing the user's key for another gateway", async () => {
    const original = `model:\n  default: old\n  provider: custom\n  base_url: ${local}\n  api_key: \${OPENAI_API_KEY}\n`;
    const secret = "export OPENAI_API_KEY = 'fixture-legacy' # global\n";
    await fs.writeFile(yaml, original);
    await fs.writeFile(env, secret);
    expect((await status()).hasKitsuneRouter).toBe(true);
    expect((await apply({ apiKey: undefined })).status).toBe(200);
    expect(parseYAML(await read(yaml)).model.api_key).toBe("${OPENAI_API_KEY}");
    const other = "https://localhost.other.example/gateway";
    expect((await apply({ baseUrl: other, apiKey: "sk_kitsunerouter" })).status).toBe(400);
    expect(getApiKeys).not.toHaveBeenCalled();
    expect(await read(env)).toBe(secret);
    expect((await apply({ baseUrl: other })).status).toBe(200);
    expect(parseYAML(await read(yaml)).model).toMatchObject({ api_key: "${KITSUNE_ROUTER_API_KEY}", base_url: `${other}/v1` });
    expect(await read(env)).toBe(`${secret}KITSUNE_ROUTER_API_KEY=fixture-selected\n`);
  });

  it.each(["https://localhost.example/v1", "http://127.0.0.1:3456/v1", "https://gateway.example/team-other/v1", "https://user:fixture-private@host.example/v1"])('does not identify or reset a foreign custom model at %s', async base => {
    const text = `model:\n  provider: custom\n  default: keep\n  base_url: ${base}\n  api_key: \${OPENAI_API_KEY}\n`;
    await fs.writeFile(yaml, text);
    const data = await status();
    expect(data.hasKitsuneRouter).toBe(false);
    expect(JSON.stringify(data)).not.toContain("fixture-private");
    expect((await DELETE()).status).toBe(200);
    expect(await read(yaml)).toBe(text);
  });

  it.each([
    "model:\n  default: foo\n# split\n  default: hidden", "model: {}\nmodel: {}", "model: [", "[]", "null",
    "---\nmodel: {}\n---\nmodel: {}", "model:\n  api_key: fixture-private\n  provider: [",
  ])("fails closed on a malformed or ambiguous document (%j)", async input => {
    await fs.writeFile(yaml, input);
    for (const action of [GET, apply, DELETE]) {
      const response = await action();
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(await response.text()).not.toContain("fixture-private");
    }
    expect(await read(yaml)).toBe(input);
    expect(await fs.readdir(dir)).toEqual(["config.yaml"]);
  });

  it.each([
    { model: "foo\nshutdown: true" }, { model: "${BOT_TOKEN}" }, { apiKey: "fixture\nOTHER=value" }, { baseUrl: "https://name:pass@example.test/v1" },
    { baseUrl: "https://gateway.example/team?credential=private" }, { profile: "../other" },
  ])("does not write unsafe request values (%j)", async fields => {
    expect((await apply(fields)).status).toBe(400);
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it.each(["KITSUNE_ROUTER_API_KEY=old\nexport KITSUNE_ROUTER_API_KEY=other\n", 'TOKEN="unfinished\n', "ANOTHER=${KITSUNE_ROUTER_API_KEY}\n"])('does not partially apply an ambiguous or shared .env (%j)', async text => {
    await fs.writeFile(env, text);
    expect((await apply()).status).toBe(409);
    expect(await read(env)).toBe(text);
    expect(await fs.readdir(dir)).toEqual([".env"]);
  });

  it("does not change a key referenced by a second endpoint", async () => {
    const input = "delegation:\n  api_key: ${KITSUNE_ROUTER_API_KEY}\n  base_url: https://foreign.test/v1\n";
    await fs.writeFile(yaml, input);
    expect((await apply({ apiKey: null })).status).toBe(409);
    expect(await read(yaml)).toBe(input);
    expect(await fs.readdir(dir)).toEqual(["config.yaml"]);
  });

  it("requires a reset before replacing the variable of a different endpoint, including a live remote session", async () => {
    const text = "model:\n  provider: custom\n  default: old\n  api_key: ${KITSUNE_ROUTER_API_KEY}\n  base_url: https://previous.example/v1\n";
    const binding = "export KITSUNE_ROUTER_API_KEY = fixture-prior # profile\n";
    await fs.writeFile(yaml, text);
    await fs.writeFile(env, binding);
    const response = await apply({ apiKey: undefined });
    expect(response.status).toBe(409);
    expect(await response.text()).toContain("reset");
    expect(getApiKeys).not.toHaveBeenCalled();
    expect(await read(yaml)).toBe(text);
    expect(await read(env)).toBe(binding);
    expect((await apply({ baseUrl: "https://previous.example" })).status).toBe(200);
    expect(await read(env)).toBe("export KITSUNE_ROUTER_API_KEY = fixture-selected # profile\n");
  });

  it("does not rebind private headers or overwrite an unowned .env variable", async () => {
    const text = "model:\n  headers:\n    X-Test: fixture-private\n  base_url: https://other.example/v1\n";
    await fs.writeFile(yaml, text);
    expect((await apply()).status).toBe(409);
    expect(await read(yaml)).toBe(text);
    await fs.unlink(yaml);
    await fs.writeFile(env, "KITSUNE_ROUTER_API_KEY=fixture-prior\n");
    expect((await apply()).status).toBe(409);
    expect(await read(env)).toBe("KITSUNE_ROUTER_API_KEY=fixture-prior\n");
    expect(await fs.readdir(dir)).toEqual([".env"]);
  });

  it("rejects unreadable, hard-linked and invalid-UTF-8 documents without creating a key", async () => {
    const bytes = Buffer.from([0x23, 0x20, 0xff, 0x0a]);
    await fs.writeFile(yaml, bytes);
    expect((await apply()).status).toBe(500);
    expect(await fs.readFile(yaml)).toEqual(bytes);
    await fs.writeFile(yaml, "model: existing");
    await fs.link(yaml, path.join(root, "backup"));
    expect((await apply()).status).toBe(409);
    expect(await read(yaml)).toBe("model: existing");
    await fs.unlink(path.join(root, "backup"));
    if (process.platform !== "win32") {
      await fs.chmod(yaml, 0o400);
      expect((await apply()).status).toBe(500);
      expect(await read(yaml)).toBe("model: existing");
    }
    expect(await fs.readdir(dir)).toEqual(["config.yaml"]);
  });

  it("refuses symlinked files and parent directories, and never falls back to a different profile", async () => {
    const other = path.join(root, "other");
    await fs.mkdir(other);
    const target = path.join(other, "config.yaml");
    await fs.writeFile(target, "model: old");
    await fs.symlink(target, env);
    expect((await apply()).status).toBe(409);
    await fs.unlink(env);
    await fs.symlink(target, yaml);
    for (const action of [GET, apply, DELETE]) expect((await action()).status).toBe(409);
    const link = path.join(root, "link");
    await fs.symlink(other, link, "dir");
    vi.stubEnv("HERMES_HOME", path.join(link, "nested"));
    expect((await apply()).status).toBe(409);
    expect(await fs.readdir(other)).toEqual(["config.yaml"]);
    expect(await read(target)).toBe("model: old");
    await expect(fs.stat(path.join(root, ".hermes"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rolls back the key after a YAML replacement failure and leaves no temporary credentials", async () => {
    await fs.writeFile(yaml, "model: old");
    await fs.writeFile(env, "BOT_KEY=keep\n");
    const rename = fs.rename.bind(fs);
    vi.spyOn(fs, "rename").mockImplementation((from, to) => {
      if (to === yaml) throw Object.assign(new Error("fixture failed"), { code: "EACCES" });
      return rename(from, to);
    });
    expect((await apply()).status).toBe(500);
    expect(await read(env)).toBe("BOT_KEY=keep\n");
    expect(await read(yaml)).toBe("model: old");
    expect((await fs.readdir(dir)).sort()).toEqual([".env", "config.yaml"]);
  });

  it("serializes the entire YAML and environment update across concurrent Apply requests", async () => {
    const results = await Promise.all(["one", "two", "three"].map(id => apply({ model: id, apiKey: `key-${id}` })));
    expect(results.map(r => r.status)).toEqual([200, 200, 200]);
    const { model } = parseYAML(await read(yaml));
    expect(["one", "two", "three"]).toContain(model.default);
    expect(await read(env)).toBe(`KITSUNE_ROUTER_API_KEY=key-${model.default}\n`);
    expect((await fs.readdir(dir)).sort()).toEqual([".env", "config.yaml"]);
  });
});
