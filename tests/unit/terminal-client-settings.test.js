import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseTOML } from "confbox";
import * as codewhale from "@/app/api/cli-tools/deepseek-tui-settings/route.js";
import * as grok from "@/app/api/cli-tools/grok-build-settings/route.js";
import * as jcode from "@/app/api/cli-tools/jcode-settings/route.js";

const getApiKeys = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeys }));

const local = "http://127.0.0.1:20128";
const remote = "https://outside.example/team/v1";
const envName = "JCODE_KITSUNE_ROUTER_API_KEY";
const initialModel = "fixture/main";
const profiles = [
  ["Codewhale", codewhale, ".codewhale/kitsune-router.toml"],
  ["DeepSeek", codewhale, ".deepseek/config.toml"],
  ["Grok Build", grok, ".grok/config.toml"],
  ["jcode", jcode, ".jcode/config.toml"],
];
const apply = (route, apiKey, baseUrl = local, changes = {}) => route.POST(new Request("http://localhost/settings", {
  method: "POST", headers: { host: "outside.example", "x-forwarded-host": "outside.example" },
  body: JSON.stringify({ baseUrl, apiKey, ...(route === jcode ? { models: [initialModel] } : { model: initialModel }), ...changes }),
}));
const read = file => fs.readFile(file, "utf8");
async function seed(file, value) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, value);
}
let home;
let envFile;
let jcodeFile;
let grokFile;

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "kitsune-terminal-"));
  vi.spyOn(os, "homedir").mockReturnValue(home);
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CONFIG_HOME", path.join(home, "xdg"));
  vi.stubEnv("PORT", "20128");
  vi.stubEnv("BASE_URL", "https://operator.example/routed");
  for (const name of ["CODEWHALE_HOME", "JCODE_HOME", "NEXT_PUBLIC_BASE_URL", "PATH"]) vi.stubEnv(name, "");
  envFile = path.join(home, "xdg/jcode/provider-kitsunerouter.env");
  jcodeFile = path.join(home, ".jcode/config.toml");
  grokFile = path.join(home, ".grok/config.toml");
  getApiKeys.mockReset().mockResolvedValue([
    { isActive: false, key: "disabled-fixture" }, { isActive: true, key: "sk_9router" },
    { isActive: true, key: " " }, { isActive: true, key: "active-fixture" },
  ]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fs.rm(home, { recursive: true, force: true });
});

describe.each(profiles)("%s settings", (name, route, filename) => {
  let config;
  let credentialFile;
  beforeEach(async () => {
    config = path.join(home, filename);
    credentialFile = route === jcode ? envFile : config;
    if (name === "DeepSeek") await seed(config, 'provider = "deepseek"\n');
  });

  it("repairs a placeholder only at an exact trusted destination and never exposes the credential", async () => {
    for (const url of [remote, "http://localhost:20129", "https://operator.example/unrelated", "http://127.0.0.1:20128/foo"]) {
      expect((await apply(route, "sk_kitsunerouter", url)).status).toBe(400);
    }
    expect(getApiKeys).not.toHaveBeenCalled();
    const result = await apply(route, " sk_9router ", "https://operator.example/routed/v1/");
    expect(result.status).toBe(200);
    expect(await result.text()).not.toContain("active-fixture");
    expect(await read(credentialFile)).toContain('"active-fixture"');
    expect(await read(config)).toContain('"https://operator.example/routed/v1"');
    const status = await route.GET();
    expect(status.headers.get("cache-control")).toBe("no-store");
    const data = await status.json();
    expect(data).toMatchObject({ installed: true, hasKitsuneRouter: true, hasSavedCredential: true });
    expect(JSON.stringify(data)).not.toMatch(/active-fixture|api_key|envApiKey/);
    for (const file of new Set([credentialFile, config])) expect((await fs.stat(file)).mode & 0o777).toBe(0o600);
    await fs.writeFile(credentialFile, (await read(credentialFile)).replace("active-fixture", "sk_9router"));
    expect(await (await route.GET()).json()).toMatchObject({ hasKitsuneRouter: false, hasSavedCredential: false, canReset: true });
    expect((await apply(route, undefined, "https://operator.example/routed")).status).toBe(200);
    expect(await read(credentialFile)).toContain('"active-fixture"');
  });

  it("retains only the same endpoint's working key and does not fetch a replacement for arbitrary URLs", async () => {
    expect((await apply(route, "external-fixture", remote)).status).toBe(200);
    const change = route === jcode ? { models: ["fixture/new"] } : { model: "fixture/new" };
    expect((await apply(route, "<API_KEY_FROM_DASHBOARD>", remote + "/", change)).status).toBe(200);
    expect(await read(credentialFile)).toContain("external-fixture");
    const before = await read(config);
    expect(before).toContain("fixture/new");
    expect((await apply(route, undefined, "https://outside.example/team2")).status).toBe(route === jcode ? 409 : 400);
    expect(await read(config)).toBe(before);
    expect(await read(credentialFile)).toContain("external-fixture");
    expect(getApiKeys).not.toHaveBeenCalled();
    expect((await apply(route, "new-key-fixture", remote)).status).toBe(200);
    expect(await read(credentialFile)).toContain("new-key-fixture");
  });

  it("leaves the profile alone on invalid input, no usable dashboard key or lookup failure", async () => {
    const previous = name === "DeepSeek" ? await read(config) : null;
    for (const base of ["https://user:secret@outside.example", "https://external.example?token=secret", "file:///tmp", `${local}/../v1`]) {
      expect((await apply(route, "selected-fixture", base)).status).toBe(400);
    }
    for (const value of [{ key: "not-a-string" }, "value\nOTHER=oops", "${SECRET}"]) {
      expect((await apply(route, value)).status).toBe(400);
    }
    expect(getApiKeys).not.toHaveBeenCalled();
    getApiKeys.mockResolvedValueOnce([{ isActive: true, key: "sk_kitsunerouter" }]);
    expect((await apply(route, undefined)).status).toBe(400);
    getApiKeys.mockRejectedValueOnce(new Error("synthetic-private-error"));
    const error = await apply(route, undefined);
    expect(error.status).toBe(500);
    expect(await error.text()).not.toContain("synthetic-private-error");
    if (previous) expect(await read(config)).toBe(previous);
    else await expect(fs.stat(config)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(fs.stat(envFile)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("refuses malformed and linked files on status, Apply and Reset without echoing local input", async () => {
    const invalid = 'api_key = "private-parse-fixture"\napi_key = "duplicate"\n';
    await seed(config, invalid);
    const calls = [route.GET, () => apply(route, "new-fixture"), route.DELETE];
    for (const invoke of calls) {
      const result = await invoke();
      expect(result.status).toBe(409);
      expect(await result.text()).not.toContain("private-parse-fixture");
    }
    expect(await read(config)).toBe(invalid);
    await fs.link(config, path.join(home, "shared.toml"));
    for (const invoke of calls) expect((await invoke()).status).toBe(409);
    expect(await read(config)).toBe(invalid);
    await expect(fs.stat(envFile)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("detects a competing creation or edit during key resolution, and allows a corrected retry", async () => {
    const outside = '# operator edit\n[other]\nname = "private-edit-fixture"\n';
    getApiKeys.mockImplementationOnce(async () => {
      await seed(config, outside);
      return [{ isActive: true, key: "retry-fixture" }];
    });
    const result = await apply(route, undefined);
    expect(result.status).toBe(409);
    expect(await read(config)).toBe(outside);
    await expect(fs.stat(envFile)).rejects.toMatchObject({ code: "ENOENT" });
    if (route === codewhale) await fs.unlink(config);
    if (name === "DeepSeek") await seed(config, 'provider = "deepseek"\n');
    expect((await apply(route, "retry-fixture")).status).toBe(200);
    expect(await read(credentialFile)).toContain("retry-fixture");
  });

  it("withholds a credential-bearing saved URL from status", async () => {
    expect((await apply(route, "initial-fixture")).status).toBe(200);
    await fs.writeFile(config, (await read(config)).replace(`${local}/v1`, "https://user:url-secret@outside.example/v1"));
    const data = await (await route.GET()).json();
    expect(data.hasKitsuneRouter).toBe(false);
    expect(JSON.stringify(data)).not.toMatch(/url-secret|initial-fixture/);
  });

  it("refuses to replace or remove a read-only profile", async () => {
    expect((await apply(route, "original-fixture")).status).toBe(200);
    const original = await read(config);
    await fs.chmod(config, 0o400);
    expect((await apply(route, "updated-fixture", local, { model: "fixture/new", models: ["fixture/new"] })).ok).toBe(false);
    expect((await route.DELETE()).ok).toBe(false);
    expect(await read(config)).toBe(original);
    expect(await read(credentialFile)).toContain("original-fixture");
  });
});

describe("jcode split credential ownership", () => {
  it("registers all selected models without guessing a default and removes only unchanged generated rows", async () => {
    const custom = path.join(home, "jcode-work");
    vi.stubEnv("JCODE_HOME", custom);
    const file = path.join(custom, "config.toml");
    const toml = '# personal\n[ui]\ntheme = "dark"\n';
    await seed(file, toml);
    expect((await apply(jcode, "selected", local, { models: undefined })).status).toBe(400);
    expect(await read(file)).toBe(toml);
    const models = ["team/one", "team/two", "team/three"];
    expect((await apply(jcode, "selected", local, { models })).status).toBe(200);
    await fs.appendFile(file, "context_window = 345678 # personal limit\n");
    const profile = (await (await jcode.GET()).json()).config.providers.kitsunerouter;
    expect(profile).toEqual({
      default_model: models[0], base_url: `${local}/v1`, models: [
        { id: models[0], managed: true }, { id: models[1], managed: true }, { id: models[2], managed: false },
      ],
    });
    const modified = await read(file);
    expect((await apply(jcode, "new", local, { models: [models[1]], removeModels: [models[2]] })).status).toBe(409);
    expect(await read(file)).toBe(modified);
    expect(await read(envFile)).not.toContain('"new"');
    expect((await apply(jcode, undefined, local, { models: [models[1]], removeModels: [models[0]] })).status).toBe(200);
    expect(parseTOML(await read(file)).providers.kitsunerouter).toMatchObject({
      default_model: models[1], models: [{ id: models[1] }, { id: models[2], context_window: 345678 }],
    });
    expect((await jcode.DELETE()).status).toBe(200);
    expect(parseTOML(await read(file)).providers.kitsunerouter).toEqual({ models: [{ id: models[2], context_window: 345678 }] });
    expect(await read(file)).toContain("# personal limit");
    await expect(fs.stat(jcodeFile)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("retains unrelated TOML tables, model overrides and env lines across Apply and Reset", async () => {
    const other = '# operator\n[providers.private]\napi_key = "unrelated-secret"\n[ui]\ntheme = "dark"\n';
    const customEnv = '# retain\r\nexport PRIVATE="unrelated-env" # note\r\n';
    await seed(jcodeFile, other);
    await seed(envFile, customEnv);
    expect((await apply(jcode, "jcode-first")).status).toBe(200);
    await fs.appendFile(jcodeFile, '\n[[providers.kitsunerouter.models]]\nid = "fixture/custom"\ncontext_window = 321000\n');
    expect((await apply(jcode, "jcode-next", local, { models: ["fixture/custom"] })).status).toBe(200);
    const result = await read(jcodeFile);
    expect(result).toContain(other);
    expect(parseTOML(result).providers.kitsunerouter).toMatchObject({
      default_model: "fixture/custom", api_key_env: envName, env_file: path.basename(envFile),
      models: [{ id: initialModel }, { id: "fixture/custom", context_window: 321000 }],
    });
    expect(await read(envFile)).toBe(`${customEnv}${envName}="jcode-next"\r\n`);
    expect(await (await jcode.GET()).text()).not.toMatch(/unrelated-secret|unrelated-env|jcode-next/);
    expect((await jcode.DELETE()).status).toBe(200);
    expect(await read(envFile)).toBe(customEnv);
    const reset = await read(jcodeFile);
    expect(reset).toContain(other);
    expect(parseTOML(reset).providers.kitsunerouter.models[0].context_window).toBe(321000);
    expect(reset).not.toContain("api_key_env");
  });

  it("does not rotate a shared key or send a new key to a still-running previous destination", async () => {
    expect((await apply(jcode, "original-fixture", remote)).status).toBe(200);
    expect((await apply(jcode, "replacement-fixture", local)).status).toBe(409);
    await fs.appendFile(jcodeFile, `\n[providers.other]\napi_key_env = "${envName}"\n`);
    expect((await apply(jcode, "replacement-fixture", remote)).status).toBe(409);
    expect((await jcode.DELETE()).status).toBe(200);
    expect(parseTOML(await read(jcodeFile)).providers).toEqual({ other: { api_key_env: envName } });
    expect(await read(envFile)).toContain("original-fixture");
  });

  it("rejects relative XDG paths, env injection, ambiguity and orphaned independent keys", async () => {
    vi.stubEnv("XDG_CONFIG_HOME", "relative-xdg");
    expect((await apply(jcode, "selected-fixture")).ok).toBe(false);
    vi.stubEnv("XDG_CONFIG_HOME", path.join(home, "xdg"));
    for (const key of ['a"b', "$EXPAND", "`command`", "k#comment"]) expect((await apply(jcode, key)).status).toBe(400);
    for (const value of [`${envName}=saved-key`, `${envName}=a\nexport ${envName}=b`, 'PRIVATE="unfinished', "not an assignment"]) {
      await seed(envFile, value);
      expect((await apply(jcode, "selected-fixture")).status).toBe(409);
      expect(await read(envFile)).toBe(value);
    }
    await expect(fs.stat(jcodeFile)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("leaves an independently authenticated profile and its key alone even when the provider name matches", async () => {
    const previous = `[providers.kitsunerouter]\napi_key = "independent-key"\nbase_url = "${remote}"\n`;
    await seed(jcodeFile, previous);
    const status = await (await jcode.GET()).json();
    expect(status).toMatchObject({ hasKitsuneRouter: false, canReset: false });
    expect(JSON.stringify(status)).not.toContain("independent-key");
    expect((await apply(jcode, "selected-key", remote)).status).toBe(409);
    expect((await jcode.DELETE()).status).toBe(409);
    expect(await read(jcodeFile)).toBe(previous);
    await expect(fs.stat(envFile)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("does not attach residual custom headers to another gateway after reset", async () => {
    expect((await apply(jcode, "first-key", remote)).status).toBe(200);
    const custom = '\n[providers.kitsunerouter.headers]\nAuthorization = "private-authorization"\n';
    await fs.appendFile(jcodeFile, custom);
    expect((await jcode.DELETE()).status).toBe(200);
    expect((await apply(jcode, "new-key")).status).toBe(409);
    expect(await read(jcodeFile)).toContain(custom);
    expect(await read(envFile)).not.toContain("new-key");
  });

  it("uses the default env location without XDG and restores the profile if env cleanup fails", async () => {
    vi.stubEnv("XDG_CONFIG_HOME", "");
    const fallback = path.join(home, ".config/jcode/provider-kitsunerouter.env");
    expect((await apply(jcode, "key-fixture")).status).toBe(200);
    const before = await read(jcodeFile);
    const rename = fs.rename;
    vi.spyOn(fs, "rename").mockImplementation(async (source, destination) => {
      if (destination === fallback) throw new Error("private-env-error");
      return rename(source, destination);
    });
    expect((await jcode.DELETE()).status).toBe(500);
    expect(await read(jcodeFile)).toBe(before);
    expect(await read(fallback)).toContain("key-fixture");
  });

  it("rolls back the env file if publishing config.toml fails and never leaks the filesystem exception", async () => {
    expect((await apply(jcode, "original-fixture")).status).toBe(200);
    const before = await read(jcodeFile);
    const oldEnv = await read(envFile);
    const rename = fs.rename;
    vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (to === jcodeFile) throw new Error("private-write-fixture");
      return rename(from, to);
    });
    const result = await apply(jcode, "replacement-fixture", local, { models: ["updated"] });
    expect(result.status).toBe(500);
    expect(await result.text()).not.toContain("private-write-fixture");
    expect(await read(jcodeFile)).toBe(before);
    expect(await read(envFile)).toBe(oldEnv);
    expect(await fs.readdir(path.dirname(envFile))).toEqual([path.basename(envFile)]);
  });
});

it("does not follow a symlinked Codewhale installation or jcode env directory", async () => {
  const outside = path.join(home, "outside");
  await fs.mkdir(outside);
  await fs.symlink(outside, path.join(home, ".codewhale"), "dir");
  await fs.symlink(outside, path.join(home, "xdg"), "dir");
  expect((await apply(codewhale, "selected-fixture")).status).toBe(409);
  expect((await apply(jcode, "selected-fixture")).status).toBe(409);
  expect(await fs.readdir(outside)).toEqual([]);
  await expect(fs.stat(jcodeFile)).rejects.toMatchObject({ code: "ENOENT" });
});

describe("Grok Build model slots", () => {
  it("retains individual subagent credentials, context windows and custom settings without exposing raw slots", async () => {
    const previous = `[models]\ndefault = "kitsunerouter"\n[subagents.models]\nexplore = "kitsunerouter-explore"\n`;
    const main = `[model.kitsunerouter]\nbase_url = '${remote}'\napi_key = 'main-fixture'\nmodel = '${initialModel}'\ncontext_window = 543210\ncustom = "private-field"\n`;
    const sub = `[model.kitsunerouter-explore]\nbase_url = '${remote}'\napi_key = 'sub-fixture'\nmodel = 'fixture/sub'\ncontext_window = 123456\n`;
    await seed(grokFile, previous + main + sub);
    const changes = { subagentModels: { explore: "fixture/sub", plan: "fixture/plan" } };
    expect((await apply(grok, undefined, remote, changes)).status).toBe(200);
    const config = parseTOML(await read(grokFile));
    expect(config.model.kitsunerouter).toMatchObject({ api_key: "main-fixture", context_window: 543210, custom: "private-field" });
    expect(config.model["kitsunerouter-explore"]).toMatchObject({ api_key: "sub-fixture", context_window: 123456 });
    expect(config.model["kitsunerouter-plan"].api_key).toBe("main-fixture");
    expect(getApiKeys).not.toHaveBeenCalled();
    const status = await (await grok.GET()).json();
    expect(status.settings.subagentModels.explore).toMatchObject({ model: "fixture/sub", context_window: 123456 });
    expect(JSON.stringify(status)).not.toMatch(/main-fixture|sub-fixture|private-field|api_key|raw/);
    expect((await apply(grok, "other-key", local, changes)).status).toBe(409);
    expect(parseTOML(await read(grokFile))).toEqual(config);
  });

  it("rejects malformed subagent updates without clearing overrides and serializes overlapping edits", async () => {
    const [first, second] = await Promise.all([
      apply(grok, "fixture-key", local, { subagentModels: { plan: "fixture/plan" } }),
      apply(grok, "fixture-key", local, { model: "fixture/updated" }),
    ]);
    expect([first.status, second.status]).toEqual([200, 200]);
    const before = await read(grokFile);
    expect(parseTOML(before).model["kitsunerouter-plan"].model).toBe("fixture/plan");
    for (const subagentModels of [[], { explore: { model: 3 } }, { unknown: "x" }, { plan: "bad\nmodel" }]) {
      expect((await apply(grok, "fixture-key", local, { subagentModels })).status).toBe(400);
    }
    expect(await read(grokFile)).toBe(before);
  });

  it("never publishes credentials in a multiline string that looks like a TOML table", async () => {
    const source = 'instructions = """\n[model.kitsunerouter]\nmodel = "fixture"\n"""\n';
    await seed(grokFile, source);
    expect((await apply(grok, "secret-fixture")).status).toBe(409);
    expect(await read(grokFile)).toBe(source);
  });
});
