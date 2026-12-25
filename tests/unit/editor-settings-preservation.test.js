import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseJSONC } from "confbox";
import * as cline from "@/app/api/cli-tools/cline-settings/route.js";
import * as kilo from "@/app/api/cli-tools/kilo-settings/route.js";
import * as copilot from "@/app/api/cli-tools/copilot-settings/route.js";

const getApiKeys = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeys }));

const local = "http://127.0.0.1:20128/v1";
const remote = "https://gateway.example/team/v1";
const suffix = "/chat/completions#models.ai.azure.com";
const selected = "fixture-selected-key";
const state = ".cline/data/globalState.json";
const secrets = ".cline/data/secrets.json";
const auth = "data/kilo/auth.json";
const settings = "config/Code/User/settings.json";
const providers = "config/Code/User/chatLanguageModels.json";
const provider = "kilocode.customProvider";
const defaultModel = "kilocode.defaultModel";
let home;
const file = name => path.join(home, name);
const read = name => fs.readFile(file(name), "utf8");
const json = async name => parseJSONC(await read(name), { allowTrailingComma: true });
const write = async (name, content) => {
  await fs.mkdir(path.dirname(file(name)), { recursive: true });
  await fs.writeFile(file(name), typeof content === "string" ? content : JSON.stringify(content));
};
const apply = (route, options = {}) => route.POST(new Request("http://dashboard.example/settings", {
  method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-Host": "gateway.example" },
  body: JSON.stringify({
    baseUrl: remote + "/", apiKey: selected,
    ...(route === copilot ? { models: ["team/new"] } : { model: "team/new" }), ...options,
  }),
}));
const status = async route => (await route.GET()).json();
const unchanged = async names => {
  const before = await Promise.all(names.map(read));
  return async () => expect(await Promise.all(names.map(read))).toEqual(before);
};
const copilotEntry = (base = local) => ({
  vendor: "azure", name: "Kitsune Router", apiKey: selected,
  models: [{ id: "team/old", url: base + suffix, name: "Custom", vision: true, maxOutputTokens: 7777 }],
});

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "kitsune-editor-settings-"));
  vi.spyOn(os, "homedir").mockReturnValue(home);
  vi.spyOn(os, "platform").mockReturnValue("linux");
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_DATA_HOME", file("data"));
  vi.stubEnv("XDG_CONFIG_HOME", file("config"));
  vi.stubEnv("PORT", "20128");
  vi.stubEnv("BASE_URL", "");
  vi.stubEnv("NEXT_PUBLIC_BASE_URL", "");
  vi.stubEnv("PATH", "");
  getApiKeys.mockReset().mockResolvedValue([{ key: "fixture-active-key", isActive: true }]);
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fs.rm(home, { recursive: true, force: true });
});

const clients = [
  ["Cline", cline, [state, secrets], async () => (await json(secrets)).openAiApiKey],
  ["Kilo", kilo, [auth], async () => (await json(auth))["openai-compatible"].apiKey],
  ["Copilot", copilot, [providers], async () => (await json(providers))[0].apiKey],
];

describe.each(clients)("%s settings", (_name, route, files, credential) => {
  it("creates a private profile, keeps the same-target key without a lookup and only rotates on selection", async () => {
    const response = await apply(route, { apiKey: ` ${selected} ` });
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain(selected);
    const view = await route.GET();
    expect(view.headers.get("cache-control")).toBe("no-store");
    const data = await view.json();
    expect(data).toMatchObject({ installed: true, currentUrl: remote, currentModel: "team/new", hasSavedCredential: true, hasKitsuneRouter: true });
    expect(JSON.stringify(data)).not.toContain(selected);
    if (process.platform !== "win32") {
      for (const name of files) expect((await fs.stat(file(name))).mode & 0o777).toBe(0o600);
    }
    const change = route === copilot ? { models: ["team/changed"] } : { model: "team/changed" };
    expect((await apply(route, { ...change, apiKey: undefined, preserveCredential: true })).status).toBe(200);
    expect(await credential()).toBe(selected);
    expect((await status(route)).currentModel).toBe("team/changed");
    expect((await apply(route, { apiKey: "sk_9router" })).status).toBe(200);
    expect(await credential()).toBe(selected);
    expect((await apply(route, { apiKey: "fixture-rotation", preserveCredential: true })).status).toBe(400);
    expect(await credential()).toBe(selected);
    expect((await apply(route, { apiKey: "fixture-rotation" })).status).toBe(200);
    expect(await credential()).toBe("fixture-rotation");
    expect(getApiKeys).not.toHaveBeenCalled();
    expect((await route.DELETE()).status).toBe(200);
    for (const name of files) expect(await read(name)).not.toContain("fixture-rotation");
  });

  it("rejects stale or missing bindings even for a local target with an active dashboard key", async () => {
    const keep = { apiKey: undefined, preserveCredential: true };
    expect((await apply(route, { ...keep, baseUrl: local })).status).toBe(409);
    expect(await fs.readdir(home)).toEqual([]);
    expect((await apply(route)).status).toBe(200);
    const verify = await unchanged(files);
    for (const baseUrl of [local, "https://gateway.example/other/v1", "https://gateway.example:4444/team/v1", remote + "/v1"]) {
      expect((await apply(route, { ...keep, baseUrl })).status).toBe(409);
      expect((await apply(route, { apiKey: "sk_kitsunerouter", baseUrl })).ok).toBe(false);
    }
    await verify();
    expect(getApiKeys).not.toHaveBeenCalled();
  });

  it("rejects malformed inputs, URL credentials and placeholders before creating any profile", async () => {
    for (const options of [
      { apiKey: "sk_9router" }, { apiKey: " sk_kitsunerouter " }, { apiKey: "<API_KEY_FROM_DASHBOARD>" },
      { apiKey: undefined }, { apiKey: [selected] }, { apiKey: "fixture-secret\nother" },
      { baseUrl: "https://user:fixture-secret@gateway.example/v1" }, { baseUrl: remote + "?key=fixture-secret" },
      { baseUrl: remote + "#fixture-secret" }, { baseUrl: "file:///private" }, { baseUrl: "https://gateway.example/a/%2e%2e/v1" },
      { baseUrl: "https://gateway.example/${OTHER}/v1" }, { model: "\n", models: [{}] }, { model: 4, models: "not-an-array" },
    ]) {
      const response = await apply(route, options);
      expect(response.status).toBe(400);
      expect(await response.text()).not.toMatch(/fixture-secret|fixture-selected/);
    }
    expect(getApiKeys).not.toHaveBeenCalled();
    expect(await fs.readdir(home)).toEqual([]);
  });

  it("refuses a symlink instead of editing a different client profile", async () => {
    const other = "other-profile.json";
    await write(other, route === copilot ? [] : {});
    await fs.mkdir(path.dirname(file(files[0])), { recursive: true });
    await fs.symlink(file(other), file(files[0]));
    const verify = await unchanged([other]);
    for (const action of [route.GET, () => apply(route), route.DELETE]) expect((await action()).status).toBe(409);
    await verify();
  });
});

const protectedFiles = [
  [cline, state, secrets], [cline, secrets, state], [kilo, auth, settings], [kilo, settings, auth], [copilot, providers],
];

describe.each(protectedFiles)("editor file isolation (%#)", (route, name, sibling) => {
  it("leaves malformed, duplicate and wrong-root documents untouched on status, Apply and Reset", async () => {
    if (sibling) await write(sibling, { other: "fixture-sibling-secret" });
    const duplicate = '{"apiKey":"fixture-secret","api\\u004bey":"other"}';
    for (const invalid of ['{"token":"fixture-secret"', route === copilot ? {} : [], route === copilot ? `[${duplicate}]` : duplicate]) {
      await write(name, invalid);
      const verify = await unchanged(sibling ? [name, sibling] : [name]);
      for (const action of [route.GET, () => apply(route), route.DELETE]) {
        const response = await action();
        expect(response.ok).toBe(false);
        expect(response.headers.get("cache-control")).toBe("no-store");
        expect(await response.text()).not.toMatch(/fixture-|apiKey|authToken/);
      }
      await verify();
    }
  });

  it.skipIf(process.platform === "win32")("reports an unreadable profile without exposing its contents or altering either file", async () => {
    if (sibling) await write(sibling, { other: "fixture-sibling-secret" });
    await write(name, route === copilot ? [copilotEntry()] : { other: "fixture-secret" });
    const verify = await unchanged(sibling ? [name, sibling] : [name]);
    await fs.chmod(file(name), 0);
    for (const action of [route.GET, () => apply(route), route.DELETE]) {
      const response = await action();
      expect(response.ok).toBe(false);
      expect(await response.text()).not.toContain("fixture-");
    }
    await fs.chmod(file(name), 0o600);
    await verify();
  });
});

describe("Cline settings and secrets", () => {
  it("preserves a different plan provider, JSONC literals and unrelated secrets when applying and resetting", async () => {
    await write(state, `{
      // Preserve plan preferences.
      "actModeApiProvider":"openai", "planModeApiProvider":"anthropic", "openAiBaseUrl":"${local.slice(0, -3)}",
      "openAiModelId":"team/old", "planModeOpenAiModelId":"plan/keep", "command":"literal ,} ,] //", }`);
    await write(secrets, { openAiApiKey: selected, anthropicApiKey: "fixture-separate" });
    expect((await apply(cline, { baseUrl: local, apiKey: undefined })).status).toBe(200);
    expect(await json(state)).toMatchObject({ openAiModelId: "team/new", openAiBaseUrl: local.slice(0, -3), planModeApiProvider: "anthropic" });
    expect(JSON.stringify(await status(cline))).not.toContain("fixture-");
    expect((await cline.DELETE()).status).toBe(200);
    expect(await json(secrets)).toEqual({ anthropicApiKey: "fixture-separate" });
    expect(await json(state)).toEqual({ actModeApiProvider: "cline", planModeApiProvider: "anthropic", planModeOpenAiModelId: "plan/keep", command: "literal ,} ,] //" });
    expect(await read(state)).toContain("// Preserve plan preferences.");
  });

  it("activates a fresh default profile but does not reclaim a mode the operator switched back to Cline", async () => {
    await write(state, { openAiHeaders: {}, actModeApiProvider: "cline", planModeApiProvider: "cline" });
    await write(secrets, { openAiApiKey: "sk_kitsunerouter" });
    expect((await apply(cline)).status).toBe(200);
    expect(await json(state)).toMatchObject({ actModeApiProvider: "openai", planModeApiProvider: "openai" });
    await write(state, { ...await json(state), actModeApiProvider: "cline" });
    expect((await apply(cline, { apiKey: undefined, model: "plan/updated" })).status).toBe(200);
    expect(await json(state)).toMatchObject({ actModeApiProvider: "cline", planModeOpenAiModelId: "plan/updated", openAiModelId: "team/new" });
    expect((await cline.DELETE()).status).toBe(200);
    expect(await json(state)).toMatchObject({ actModeApiProvider: "cline", planModeApiProvider: "cline", openAiModelId: "team/new" });
  });

  it("does not attach an orphaned key or custom headers to a new URL", async () => {
    await write(state, { actModeApiProvider: "openai", openAiHeaders: { "X-Custom": "fixture-header" } });
    await write(secrets, { openAiApiKey: "fixture-orphan" });
    const verify = await unchanged([state, secrets]);
    expect((await apply(cline)).status).toBe(409);
    expect((await cline.DELETE()).status).toBe(200);
    await verify();
  });
});

describe("Kilo Code profiles", () => {
  it("requires consent before adding a key to VS Code, then updates the pair without resetting a custom model", async () => {
    await write(settings, '{ // editor\n "editor.fontSize": 14, "secret":"fixture-unrelated", }');
    await write(auth, { other: { type: "oauth", access: "fixture-private" } });
    const verify = await unchanged([settings]);
    expect((await apply(kilo)).status).toBe(200);
    await verify();
    expect((await apply(kilo, { syncExtension: true, apiKey: undefined })).status).toBe(409);
    await verify();
    expect((await apply(kilo, { syncExtension: true })).status).toBe(200);
    expect(await json(settings)).toMatchObject({ [provider]: { name: "Kitsune Router", baseURL: remote, apiKey: selected }, [defaultModel]: "team/new" });
    expect(await read(settings)).toContain("// editor");
    if (process.platform !== "win32") expect((await fs.stat(file(settings))).mode & 0o777).toBe(0o600);
    await write(settings, { ...await json(settings), [defaultModel]: "other/independent" });
    expect((await apply(kilo, { apiKey: "fixture-other-key", model: "team/change" })).status).toBe(200);
    expect((await json(settings))[provider].apiKey).toBe("fixture-other-key");
    expect(JSON.stringify(await status(kilo))).not.toMatch(/fixture-|oauth/);
    expect((await kilo.DELETE()).status).toBe(200);
    expect(await json(auth)).toEqual({ other: { type: "oauth", access: "fixture-private" } });
    expect(await json(settings)).toEqual({ "editor.fontSize": 14, secret: "fixture-unrelated", [defaultModel]: "other/independent" });
  });

  it.each([["Other", remote, selected], ["Kitsune Router", local, selected], ["Kitsune Router", remote, "fixture-independent"]])(
    "never commandeers an independent VS Code profile (%s, %s)", async (name, baseURL, apiKey) => {
      await write(settings, { [provider]: { name, baseURL, apiKey }, [defaultModel]: "private/model" });
      const verify = await unchanged([settings]);
      expect((await apply(kilo)).status).toBe(200);
      expect((await apply(kilo, { syncExtension: true })).status).toBe(409);
      expect((await kilo.DELETE()).status).toBe(200);
      await verify();
    }
  );

  it("does not rotate or delete a VS Code provider with a separate custom authentication mechanism", async () => {
    await write(auth, { "openai-compatible": { type: "api-key", apiKey: "", baseUrl: "" } });
    await write(settings, { [provider]: { name: "Kitsune Router", baseURL: remote, apiKey: selected, headers: { Authorization: "private" } } });
    const verify = await unchanged([settings]);
    expect((await apply(kilo)).status).toBe(200);
    expect((await apply(kilo, { apiKey: "fixture-replacement" })).status).toBe(200);
    expect((await kilo.DELETE()).status).toBe(200);
    await verify();
  });

  it("keeps an unambiguous existing profile's spelling and options without creating a second provider", async () => {
    await write(auth, { kitsunerouter: { type: "api-key", baseURL: local, apiKey: selected, timeout: 3000 } });
    expect((await apply(kilo, { baseUrl: local, apiKey: undefined })).status).toBe(200);
    expect(await json(auth)).toEqual({ kitsunerouter: { type: "api-key", baseURL: local, apiKey: selected, timeout: 3000, model: "team/new" } });
  });

  it("refuses competing providers, destination aliases and alternate credentials", async () => {
    const existing = { baseUrl: local, apiKey: selected };
    for (const config of [
      { kitsunerouter: existing, "openai-compatible": existing }, { "openai-compatible": { ...existing, baseURL: remote } },
      { "openai-compatible": { ...existing, key: "fixture-private" } }, { "openai-compatible": { type: "oauth", refresh: selected } },
    ]) {
      await write(auth, config);
      const verify = await unchanged([auth]);
      for (const action of [kilo.GET, () => apply(kilo), kilo.DELETE]) expect((await action()).status).toBe(409);
      await verify();
    }
  });
});

describe.each([["Cline", cline], ["Kilo", kilo]])("%s ownership", (_name, route) => {
  it("requires an explicit key on a fresh install even when the browser URL matches a trusted listener", async () => {
    expect((await apply(route, { baseUrl: local, apiKey: "sk_9router" })).status).toBe(400);
    expect(getApiKeys).not.toHaveBeenCalled();
    expect(await fs.readdir(home)).toEqual([]);
  });

  it("does not claim, reset or overwrite lookalikes and hides credentials embedded in old URLs", async () => {
    for (const url of ["https://localhost.example/v1", "http://localhost:20129/v1", "https://name:fixture-url-key@host.example/v1?token=fixture-private"]) {
      if (route === cline) {
        await write(state, { actModeApiProvider: "openai", openAiBaseUrl: url, openAiModelId: "team/old" });
        await write(secrets, { openAiApiKey: selected });
      } else {
        await write(auth, { "openai-compatible": { apiKey: selected, baseUrl: url, model: "team/old" } });
      }
      const verify = await unchanged(route === cline ? [state, secrets] : [auth]);
      const view = await status(route);
      expect(view.hasKitsuneRouter).toBe(false);
      expect(JSON.stringify(view)).not.toContain("fixture-");
      expect((await apply(route, { baseUrl: local })).status).toBe(409);
      expect((await route.DELETE()).status).toBe(200);
      await verify();
    }
  });

  it("refuses externally retargeted settings rather than treating the old key as saved for the new target", async () => {
    expect((await apply(route)).status).toBe(200);
    if (route === cline) {
      await write(state, { ...await json(state), openAiBaseUrl: local.slice(0, -3) });
    } else {
      const data = await json(auth);
      data["openai-compatible"].baseUrl = local;
      await write(auth, data);
    }
    const verify = await unchanged(route === cline ? [state, secrets] : [auth]);
    for (const action of [route.GET, () => apply(route, { baseUrl: local, apiKey: undefined, preserveCredential: true }), route.DELETE]) {
      expect((await action()).status).toBe(409);
    }
    await verify();
    expect(getApiKeys).not.toHaveBeenCalled();
  });

  it("rolls back a failed second publish, cleans staging files, and accepts the next update", async () => {
    const names = route === cline ? [state, secrets] : [auth, settings];
    if (route === kilo) await write(settings, {});
    expect((await apply(route, { syncExtension: true })).status).toBe(200);
    const verify = await unchanged(names);
    const rename = fs.rename;
    const failed = vi.spyOn(fs, "rename").mockImplementation((from, to) => {
      if (to === file(names[1])) throw new Error("fixture-private-failure");
      return rename(from, to);
    });
    const response = await apply(route, { model: "team/retry", apiKey: "fixture-rotation" });
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("fixture-private");
    failed.mockRestore();
    await verify();
    for (const name of names) expect((await fs.readdir(path.dirname(file(name)))).some(item => item.endsWith(".tmp"))).toBe(false);
    expect((await apply(route, { model: "team/retry", apiKey: "fixture-rotation" })).status).toBe(200);
    expect((await status(route)).currentModel).toBe("team/retry");
  });
});

describe("Copilot profiles", () => {
  it("resolves a missing key only for the exact configured gateway and skips inactive and placeholder entries", async () => {
    vi.stubEnv("BASE_URL", remote);
    getApiKeys.mockResolvedValue([{ isActive: false, key: "fixture-disabled" }, { isActive: true, key: "sk_9router" }, { isActive: true, key: "fixture-active-key" }]);
    expect((await apply(copilot, { baseUrl: remote + "/elsewhere", apiKey: undefined })).status).toBe(400);
    expect(getApiKeys).not.toHaveBeenCalled();
    expect((await apply(copilot, { apiKey: "sk_kitsunerouter" })).status).toBe(200);
    expect((await json(providers))[0]).toMatchObject({ apiKey: "fixture-active-key", models: [{ url: remote + suffix }] });
    expect((await apply(copilot, { apiKey: undefined })).status).toBe(200);
    expect(getApiKeys).toHaveBeenCalledOnce();
  });

  it("does not create an empty or placeholder provider when no key is available or the lookup fails", async () => {
    getApiKeys.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("fixture-private-db-error"));
    expect((await apply(copilot, { baseUrl: local, apiKey: undefined })).status).toBe(400);
    const response = await apply(copilot, { baseUrl: local, apiKey: undefined });
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("fixture-private");
    expect(await fs.readdir(home)).toEqual([]);
  });

  it("preserves other JSONC providers and custom model settings, but never returns secrets or raw configs", async () => {
    const other = '{"name":"Other","apiKey":"fixture-other","notes":"literal ,] ,} //","serial":123456789123456789}';
    const entry = { ...copilotEntry(), headers: { "X-Account": "fixture-private" }, timeout: 45 };
    await write(providers, `[\r\n // retain adjacent profiles\r\n ${other},\r\n ${JSON.stringify(entry)},\r\n]`);
    expect((await apply(copilot, { baseUrl: local, apiKey: undefined, models: ["team/new", "team/old"] })).status).toBe(200);
    const view = await status(copilot);
    expect(view.models).toEqual(["team/new", "team/old"]);
    expect(view).not.toHaveProperty("config");
    expect(JSON.stringify(view)).not.toMatch(/fixture-|X-Account/);
    const saved = (await json(providers))[1];
    expect(saved).toMatchObject({ headers: entry.headers, timeout: 45, apiKey: selected });
    expect(saved.models[1]).toEqual(entry.models[0]);
    expect(saved.models[0].url).toBe(local + suffix);
    expect((await copilot.DELETE()).status).toBe(200);
    expect(await read(providers)).toContain(other);
    expect(await read(providers)).toContain("// retain adjacent profiles\r\n");
    expect(await json(providers)).toEqual([JSON.parse(other)]);
    expect((await apply(copilot)).status).toBe(200);
    expect(await read(providers)).toContain(other);
  });

  it("refuses duplicate, conflicting or wrong-vendor model destinations instead of choosing the first", async () => {
    const entry = copilotEntry();
    const model = entry.models[0];
    for (const input of [
      [entry, entry], [{ ...entry, vendor: "other" }], [{ ...entry, models: [model, model] }],
      [{ ...entry, kitsuneRouterEndpoint: remote }],
      [{ ...entry, apiKey: "${env:PROFILE_KEY}" }], [{ ...entry, headers: { Authorization: "fixture-private" } }],
      [{ ...entry, models: [{ ...model, headers: { "X-API-Key": "fixture-private" } }] }],
      [{ ...entry, models: [model, { id: "team/other", url: remote + suffix }] }],
      [{ ...entry, models: [{ ...model, apiKey: "fixture-second" }] }],
      [{ ...entry, models: [{ ...model, url: local + "?key=fixture-private" + suffix }] }],
    ]) {
      await write(providers, input);
      const verify = await unchanged([providers]);
      for (const action of [copilot.GET, () => apply(copilot, { baseUrl: local }), copilot.DELETE]) {
        const response = await action();
        expect(response.status).toBe(409);
        expect(await response.text()).not.toContain("fixture-");
      }
      await verify();
    }
    expect(getApiKeys).not.toHaveBeenCalled();
  });

  it("serializes a concurrent model edit behind the initial credential selection", async () => {
    const started = Promise.withResolvers();
    const pending = Promise.withResolvers();
    getApiKeys.mockImplementationOnce(() => { started.resolve(); return pending.promise; });
    const create = apply(copilot, { baseUrl: local, apiKey: undefined });
    await started.promise;
    const change = apply(copilot, { baseUrl: local, apiKey: undefined, preserveCredential: true, models: ["team/next"] });
    pending.resolve([{ isActive: true, key: "fixture-dashboard" }]);
    expect((await create).status).toBe(200);
    expect((await change).status).toBe(200);
    expect(await json(providers)).toMatchObject([{ apiKey: "fixture-dashboard", models: [{ id: "team/next" }] }]);
    expect(getApiKeys).toHaveBeenCalledOnce();
  });

  it("does not overwrite an external edit made while resolving a local key", async () => {
    await write(providers, []);
    const external = [{ name: "Other", apiKey: "fixture-external" }];
    getApiKeys.mockImplementationOnce(async () => {
      await write(providers, external);
      return [{ isActive: true, key: "fixture-dashboard" }];
    });
    expect((await apply(copilot, { baseUrl: local, apiKey: undefined })).status).toBe(409);
    expect(await json(providers)).toEqual(external);
    expect((await apply(copilot)).status).toBe(200);
    expect((await json(providers))[0]).toEqual(external[0]);
  });
});
