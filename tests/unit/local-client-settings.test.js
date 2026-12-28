import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { parseJSONC } from "confbox";
import * as droid from "@/app/api/cli-tools/droid-settings/route.js";
import * as openclaw from "@/app/api/cli-tools/openclaw-settings/route.js";
import * as cowork from "@/app/api/cli-tools/cowork-settings/route.js";

const getApiKeys = vi.hoisted(() => vi.fn());
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({ getApiKeys }));
vi.mock("@/dashboardGuard", () => ({ canAccessLocalOnlyRoute: async request => request?.headers.get("x-fixture") === "local" }));
vi.mock("@/shared/utils/machineId", () => ({ getConsistentMachineId: async () => "private-bridge-credential" }));

let home;
const local = "http://127.0.0.1:20128/v1";
const remote = "https://gateway.example/team/v1";
const droidFile = ".factory/settings.json";
const clawFile = ".openclaw/openclaw.json";
const library = ".config/Claude-3p/configLibrary";
const meta = `${library}/_meta.json`;
const desktop = ".config/Claude/claude_desktop_config.json";
const active = `${library}/private-profile.json`;
const location = name => path.join(home, name);
const read = name => fs.readFile(location(name), "utf8");
const json = async name => parseJSONC(await read(name), { allowTrailingComma: true });
async function put(name, contents) {
  const file = location(name);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, typeof contents === "string" ? contents : JSON.stringify(contents));
}
function request(method, body) {
  return new Request("http://localhost/settings", {
    method, headers: { "x-fixture": "local", "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
}
const apply = (route, data = {}) => route.POST(request("POST", {
  baseUrl: local, ...(route === openclaw ? { model: "team/one" } : { models: ["team/one"] }), ...data,
}));
const reset = route => route.DELETE(request("DELETE"));
async function status(route) {
  const response = await route.GET(request("GET"));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const data = await response.json();
  expect(JSON.stringify(data)).not.toContain("private-");
  expect(JSON.stringify(data)).not.toContain(home);
  return data;
}

beforeEach(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "kitsune-local-clients-"));
  vi.spyOn(os, "homedir").mockReturnValue(home);
  vi.spyOn(os, "platform").mockReturnValue("linux");
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CONFIG_HOME", location(".config"));
  vi.stubEnv("PORT", "20128");
  for (const variable of ["BASE_URL", "NEXT_PUBLIC_BASE_URL", "PATH", "OPENCLAW_HOME", "OPENCLAW_PROFILE",
    "OPENCLAW_STATE_DIR", "OPENCLAW_CONFIG_PATH", "OPENCLAW_CONFIG_READONLY"]) vi.stubEnv(variable, "");
  getApiKeys.mockReset().mockResolvedValue([]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fs.rm(home, { recursive: true, force: true });
});

const tools = [
  ["Droid", droid, async () => droidFile, cfg => cfg.customModels[0]],
  ["OpenClaw", openclaw, async () => clawFile, cfg => cfg.models.providers.kitsunerouter],
  ["Cowork", cowork, async () => `${library}/${(await json(meta)).appliedId}.json`, cfg => ({ apiKey: cfg.inferenceGatewayApiKey, baseUrl: cfg.inferenceGatewayBaseUrl })],
];
describe.each(tools)("%s scoped gateway credentials", (_label, route, file, provider) => {
  it("uses a usable active key only at the trusted URL, keeps the exact-target key, rejects drift, then accepts an explicit replacement", async () => {
    getApiKeys.mockResolvedValue([
      { key: "private-disabled", isActive: false }, { key: "sk_9router", isActive: true },
      { key: "your_api_key", isActive: true }, { key: "private-local", isActive: true },
    ]);
    expect((await apply(route, { apiKey: " sk_kitsunerouter ", baseUrl: `${local}/` })).status).toBe(200);
    const target = await file();
    expect(provider(await json(target))).toMatchObject({ apiKey: "private-local", baseUrl: local });
    if (process.platform !== "win32") expect((await fs.stat(location(target))).mode & 0o077).toBe(0);
    expect(await status(route)).toMatchObject({ installed: true, hasKitsuneRouter: true, hasSavedCredential: true });
    getApiKeys.mockRejectedValue(new Error("private-db-secret"));
    expect((await apply(route, { apiKey: "sk_9router", preserveCredential: true })).status).toBe(200);
    const previous = await read(target);
    expect((await apply(route, { baseUrl: remote, preserveCredential: true })).status).toBe(409);
    expect((await apply(route, { baseUrl: "http://127.0.0.1:20128/other", apiKey: "your_api_key" })).status).toBe(400);
    expect(await read(target)).toBe(previous);
    const response = await apply(route, { baseUrl: "https://gateway.example/team/", apiKey: " private-explicit " });
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain("private-");
    expect(provider(await json(target))).toMatchObject({ apiKey: "private-explicit", baseUrl: remote });
    expect((await apply(route, { baseUrl: remote, apiKey: "<API_KEY_FROM_DASHBOARD>" })).status).toBe(200);
    expect((await apply(route, { baseUrl: "https://gateway.example/team/b", apiKey: "" })).status).toBe(400);
    expect(getApiKeys).toHaveBeenCalledOnce();
    expect(provider(await json(target)).apiKey).toBe("private-explicit");
    await status(route);
  });

  it("rejects missing keys, credential-bearing URLs, malformed input and DB failures before creating any profile", async () => {
    for (const baseUrl of [remote, "https://private-user@gateway.example/v1", "https://gateway.example?private-token", "file:///tmp", "http://localhost:20128/../v1"]) {
      expect((await apply(route, { baseUrl, apiKey: "sk_zenrouter" })).status).toBe(400);
    }
    for (const apiKey of ["private-unsafe\nheader", "${PRIVATE_TOKEN}", { token: "private-non-string" }]) {
      expect((await apply(route, { apiKey })).status).toBe(400);
    }
    expect(getApiKeys).not.toHaveBeenCalled();
    expect((await apply(route)).status).toBe(400);
    getApiKeys.mockRejectedValue(new Error("private-db-error"));
    const failure = await apply(route, { apiKey: "your_api_key" });
    expect(failure.status).toBe(500);
    expect(await failure.text()).not.toContain("private-");
    expect(await fs.readdir(home)).toEqual([]);
  });

  it("does not publish over a profile changed by another editor during key lookup", async () => {
    const originalDesktop = { deploymentMode: "1p", controls: { signedOnly: true } };
    if (route === cowork) {
      await put(meta, { appliedId: "private-profile" });
      await put(desktop, originalDesktop);
    }
    const target = await file();
    await put(target, {});
    const newer = { token: "private-external-change", retry: true };
    getApiKeys.mockImplementationOnce(async () => {
      await put(target, newer);
      return [{ key: "private-default", isActive: true }];
    });
    const failure = await apply(route);
    expect(failure.status).toBe(409);
    expect(await failure.text()).not.toContain("private-");
    expect(await json(target)).toEqual(newer);
    if (route === cowork) {
      expect(await json(desktop)).toEqual(originalDesktop);
      expect(await fs.readdir(path.dirname(location(desktop)))).toEqual([path.basename(desktop)]);
    }
  });

  it("protects invalid and unreadable profiles on Apply and Reset and permits a retry after repair", async () => {
    if (route === cowork) await put(meta, { appliedId: "private-profile" });
    const target = await file();
    const corrupt = '{"key":"private-parse-error","key":"duplicate"}';
    await put(target, corrupt);
    for (const response of [await route.GET(request("GET")), await apply(route, { apiKey: "private-first" }), await reset(route)]) {
      expect(response.status).toBe(500);
      expect(await response.text()).not.toContain("private-");
    }
    expect(await read(target)).toBe(corrupt);
    await put(target, {});
    if (process.platform !== "win32") {
      await fs.chmod(location(target), 0o200);
      expect((await apply(route, { apiKey: "private-first" })).status).toBe(500);
      await fs.chmod(location(target), 0o400);
      expect((await apply(route, { apiKey: "private-first" })).status).toBe(500);
      expect(await read(target)).toBe("{}");
      await fs.chmod(location(target), 0o600);
    }
    expect((await apply(route, { apiKey: "private-retry" })).status).toBe(200);
    expect(provider(await json(target)).apiKey).toBe("private-retry");
  });
});

describe("Droid model ownership", () => {
  it("uses Chat for new compatible models with verified limits, preserving references, hand tuning and comments", async () => {
    const manual = `{
  "customModels": [
    // my original slot
    {"model":"custom/one", "id":"custom:Kitsune Router-0", "apiKey":"\${DROID_KEY}", "baseUrl":"${local}",
     "provider":"openai", "maxOutputTokens":45678, "metadata":9007199254740993}
  ]
}`;
    await put(droidFile, manual);
    expect((await apply(droid, { model: "custom/one", models: ["custom/one"] })).status).toBe(200);
    expect((await json(droidFile)).customModels[0]).toMatchObject({ apiKey: "${DROID_KEY}", provider: "openai", maxOutputTokens: 45678 });
    expect(getApiKeys).not.toHaveBeenCalled();
    expect(await read(droidFile)).toContain("// my original slot");
    expect(await read(droidFile)).toContain("9007199254740993");
    expect((await apply(droid, { models: ["custom/one", "openai/gpt-4o"] })).status).toBe(409);
    const body = { models: ["openai/gpt-4o", "ds/deepseek-v4-pro", "team/unknown", "custom/one"], apiKey: "private-selected" };
    expect((await apply(droid, body)).status).toBe(200);
    const { customModels } = await json(droidFile);
    expect(customModels[0]).toMatchObject({ provider: "generic-chat-completion-api", noImageSupport: false });
    expect(customModels[0].maxOutputTokens).toBeGreaterThan(0);
    expect(customModels[1].noImageSupport).toBe(true);
    expect(customModels[2]).not.toHaveProperty("maxOutputTokens");
    expect(customModels[2]).not.toHaveProperty("noImageSupport");
    expect(customModels[3]).toMatchObject({ provider: "openai", maxOutputTokens: 45678 });
    expect(await read(droidFile)).toContain("// my original slot");
    expect(await read(droidFile)).toContain("9007199254740993");
  });

  it("orders the requested default, preserves each model's own key and tuning, and resets only exact managed IDs", async () => {
    const external = { id: "custom:Kitsune Router-extra", model: "foreign", apiKey: "private-external", baseUrl: "https://private-host.example", extra: ",}" };
    const entries = [external, ...["one", "two"].map((name, i) => ({
      id: `custom:Kitsune Router-${i}`, model: `team/${name}`, baseUrl: remote, index: i,
      apiKey: `private-${name}`, displayName: `Tuned ${name}`, maxOutputTokens: 777, noImageSupport: true,
    }))];
    await put(droidFile, `{// host comment\n"customModels":${JSON.stringify(entries)},"other":{"token":"private-client"},}`);
    const body = { baseUrl: remote, models: ["team/one", "team/two"], activeModel: "team/two", apiKey: "your_api_key" };
    expect((await apply(droid, body)).status).toBe(200);
    const updated = await json(droidFile);
    expect(updated.customModels).toEqual([
      expect.objectContaining({ ...entries[2], index: 0 }), expect.objectContaining({ ...entries[1], index: 1 }), external,
    ]);
    expect((await status(droid)).settings.customModels.map(entry => entry.model)).toEqual(["team/two", "team/one"]);
    const original = await read(droidFile);
    expect(original).toContain("// host comment");
    expect((await apply(droid, { ...body, models: [...body.models, "team/three"] })).status).toBe(409);
    expect((await apply(droid, { ...body, models: [null] })).status).toBe(400);
    expect(await read(droidFile)).toBe(original);
    expect((await reset(droid)).status).toBe(200);
    expect(await json(droidFile)).toEqual({ customModels: [external], other: { token: "private-client" } });
    expect(getApiKeys).not.toHaveBeenCalled();
  });

  it("keeps legacy single-model Apply working and does not move custom headers to a new gateway", async () => {
    await put(droidFile, { customModels: [{ id: "custom:Kitsune Router-3", model: "team/one", baseUrl: remote,
      apiKey: "private-remote", extraHeaders: { Authorization: "private-header" } }] });
    const single = { models: undefined, model: "team/one", baseUrl: remote };
    expect((await apply(droid, single)).status).toBe(200);
    expect((await apply(droid, { ...single, baseUrl: local, apiKey: "private-new" })).status).toBe(409);
    expect((await json(droidFile)).customModels[0].apiKey).toBe("private-remote");
    await status(droid);
  });
});

describe("OpenClaw agent files", () => {
  const alphaFile = ".openclaw/agents/alpha/agent/models.json";
  const betaFile = ".openclaw/agents/beta/agent/models.json";
  const agent = { id: "alpha", agentDir: "~/.openclaw/agents/alpha/agent" };
  const credentials = key => ({ baseUrl: remote, apiKey: key, models: [{ id: "team/one", contextWindow: 345678 }] });
  const external = { other: { apiKey: "private-other" } };

  it("selects only the configured profile and state tree, preserving scoped key references without resolving them", async () => {
    const main = "custom/state/agents/main/agent/models.json";
    const alternate = "custom/config/agents/main/agent/models.json";
    const selected = "custom/config/claw.json";
    await put(clawFile, { models: { providers: { kitsunerouter: credentials("private-default") } } });
    await put(alternate, { providers: { kitsunerouter: credentials("private-other") } });
    await put(main, { providers: { kitsunerouter: credentials("${AGENT_KEY}") } });
    await put(selected, { models: { providers: { kitsunerouter: credentials("${MAIN_KEY}") } } });
    vi.stubEnv("OPENCLAW_CONFIG_PATH", location(selected));
    vi.stubEnv("OPENCLAW_STATE_DIR", location("custom/state"));
    const options = { baseUrl: remote, preserveCredential: true, model: "team/two" };
    expect((await apply(openclaw, options)).status).toBe(200);
    expect((await status(openclaw)).hasSavedCredential).toBe(true);
    expect((await json(selected)).models.providers.kitsunerouter.apiKey).toBe("${MAIN_KEY}");
    expect((await json(main)).providers.kitsunerouter.apiKey).toBe("${AGENT_KEY}");
    expect((await json(main)).providers.kitsunerouter.models[0].id).toBe("team/two");
    expect(getApiKeys).not.toHaveBeenCalled();
    vi.stubEnv("OPENCLAW_CONFIG_READONLY", "1");
    expect((await apply(openclaw, { apiKey: "private-not-written" })).status).toBe(409);
    expect((await reset(openclaw)).status).toBe(409);
    expect((await json(selected)).models.providers.kitsunerouter.apiKey).toBe("${MAIN_KEY}");
    vi.stubEnv("OPENCLAW_CONFIG_READONLY", "");
    expect((await reset(openclaw)).status).toBe(200);
    expect(await json(main)).toEqual({});
    expect((await json(alternate)).providers.kitsunerouter.apiKey).toBe("private-other");
    expect((await json(clawFile)).models.providers.kitsunerouter.apiKey).toBe("private-default");
  });

  it("detects a partial named profile without defaulting its agent config to the user's regular home", async () => {
    vi.stubEnv("OPENCLAW_HOME", location("worker"));
    vi.stubEnv("OPENCLAW_PROFILE", "work");
    const main = "worker/.openclaw-work/agents/main/agent/models.json";
    await put(main, { providers: { kitsunerouter: credentials("private-agent") } });
    expect(await status(openclaw)).toMatchObject({ installed: true, hasKitsuneRouter: true });
    expect((await apply(openclaw, { baseUrl: remote, apiKey: "private-selected" })).status).toBe(200);
    expect((await json(main)).providers.kitsunerouter.apiKey).toBe("private-selected");
    expect((await json("worker/.openclaw-work/openclaw.json")).models.providers.kitsunerouter.apiKey).toBe("private-selected");
    expect(await fs.readdir(home)).toEqual(["worker"]);
    vi.stubEnv("OPENCLAW_PROFILE", "../other");
    expect((await reset(openclaw)).status).toBe(409);
  });

  it("publishes verified vision input on both catalogs while retaining hand-written limits, inline comments and opt-outs", async () => {
    await put(clawFile, { agents: { list: [agent] } });
    await put(alphaFile, `{"providers":{"kitsunerouter":{"baseUrl":"${local}","models":[
      // my agent model
      {"id":"openai/gpt-4o","input":["text"],"contextWindow":45678}
    ]}}}`);
    expect((await apply(openclaw, { apiKey: "chosen", model: "openai/gpt-4o" })).status).toBe(200);
    const [main] = (await json(clawFile)).models.providers.kitsunerouter.models;
    const [alpha] = (await json(alphaFile)).providers.kitsunerouter.models;
    expect(main.input).toEqual(["text", "image"]);
    expect(main.maxTokens).toBeGreaterThan(0);
    expect(alpha).toMatchObject({ input: ["text"], contextWindow: 45678, maxTokens: main.maxTokens });
    expect(await read(alphaFile)).toContain("// my agent model");
  });

  it("retains separate agent keys, model details, unrelated providers and fallback settings; no host paths, credentials or agent metadata escape", async () => {
    const defaults = {
      model: { primary: "kitsunerouter/team/one", fallbacks: ["other/one", "kitsunerouter/team/old"] },
      models: { "kitsunerouter/team/one": { alias: "One" }, "other/model": { params: { temperature: 0.2 } } },
    };
    const alpha = { ...agent, name: "private-name", workspace: "private-workspace", model: { primary: "kitsunerouter/team/old", fallbacks: ["other/two"] } };
    const beta = { id: "beta", model: "other/custom" };
    await put(clawFile, { agents: { defaults, list: [alpha, beta] }, models: { providers: { ...external, kitsunerouter: credentials("private-root") } } });
    await put(alphaFile, { providers: { ...external, kitsunerouter: credentials("private-alpha") } });
    await put(betaFile, { providers: { kitsunerouter: credentials("sk_9router") } });
    expect((await apply(openclaw, { baseUrl: remote, agentModels: { alpha: "team/two", beta: "" } })).status).toBe(200);
    const cfg = await json(clawFile);
    expect(cfg.agents.defaults).toMatchObject(defaults);
    expect(cfg.agents.list).toEqual([{ ...alpha, model: { primary: "kitsunerouter/team/two", fallbacks: ["other/two"] } }, beta]);
    expect(cfg.models.providers.kitsunerouter.apiKey).toBe("private-root");
    expect(cfg.models.providers.kitsunerouter.models).toEqual([{ id: "team/one", contextWindow: 345678 }, { id: "team/two", name: "two" }]);
    expect((await json(alphaFile)).providers.kitsunerouter).toMatchObject({ apiKey: "private-alpha", models: [{ id: "team/two" }, { id: "team/one", contextWindow: 345678 }] });
    expect((await json(betaFile)).providers.kitsunerouter.apiKey).toBe("private-root");
    expect((await status(openclaw)).agents).toEqual([{ id: "alpha", currentModel: "team/two" }, { id: "beta", currentModel: "" }]);
    expect(getApiKeys).not.toHaveBeenCalled();
    expect((await reset(openclaw)).status).toBe(200);
    const cleaned = await json(clawFile);
    expect(cleaned.agents.defaults).toEqual({ model: { fallbacks: ["other/one"] }, models: { "other/model": defaults.models["other/model"] } });
    expect(cleaned.agents.list).toEqual([{ ...alpha, model: { fallbacks: ["other/two"] } }, beta]);
    expect(cleaned.models.providers).toEqual(external);
    expect(await json(alphaFile)).toEqual({ providers: external });
    expect(await json(betaFile)).toEqual({});
  });

  it("refuses unsafe, ambiguous or stale agent selections before touching any files", async () => {
    for (const list of [[{ ...agent, agentDir: location("outside") }], [{ ...agent, agentDir: "../outside" }], [agent, { ...agent, id: "beta" }]]) {
      await put(clawFile, { agents: { list } });
      expect((await apply(openclaw, { apiKey: "private-not-written" })).status).toBe(409);
      expect((await reset(openclaw)).status).toBe(409);
      expect(await json(clawFile)).toEqual({ agents: { list } });
    }
    await put(clawFile, { agents: { list: [agent] } });
    expect((await apply(openclaw, { apiKey: "private-not-written", agentModels: { missing: "team/new" } })).status).toBe(409);
    expect(await fs.readdir(home)).toEqual([".openclaw"]);
    expect(await fs.readdir(location(".openclaw"))).toEqual(["openclaw.json"]);
  });

  it("blocks agent-directory indirection and leaves profile-specific credentials at their original destination", async () => {
    await put(clawFile, { agents: { list: [agent] }, models: { providers: { kitsunerouter: credentials("private-root") } } });
    const old = { providers: { kitsunerouter: { ...credentials("private-agent"), baseUrl: local } } };
    await put(alphaFile, old);
    expect((await apply(openclaw, { baseUrl: remote })).status).toBe(409);
    expect(await json(alphaFile)).toEqual(old);
    await put(alphaFile, { providers: { kitsunerouter: { ...old.providers.kitsunerouter, headers: { Authorization: "private-authorization" } } } });
    expect((await apply(openclaw, { baseUrl: remote, apiKey: "private-new" })).status).toBe(409);
    await fs.link(location(alphaFile), location("linked-file"));
    expect((await reset(openclaw)).status).toBe(409);
    expect((await json("linked-file")).providers.kitsunerouter.apiKey).toBe("private-agent");
    expect((await json(clawFile)).models.providers.kitsunerouter.apiKey).toBe("private-root");
  });

  it("checks every companion before writes, including on reset, and rolls back earlier renames when publishing the main config fails", async () => {
    const main = { agents: { list: [agent, { id: "beta" }] }, models: { providers: { kitsunerouter: credentials("private-root") } } };
    const before = { providers: { kitsunerouter: credentials("private-alpha") } };
    await put(clawFile, main);
    await put(alphaFile, before);
    await put(betaFile, '{"private-bad":');
    expect((await apply(openclaw, { apiKey: "private-change" })).status).toBe(500);
    expect((await reset(openclaw)).status).toBe(500);
    expect(await json(alphaFile)).toEqual(before);
    await put(betaFile, {});
    const originalRename = fs.rename;
    vi.spyOn(fs, "rename").mockImplementation((from, to) => {
      if (to === location(clawFile)) throw new Error("private-file-error");
      return originalRename(from, to);
    });
    const failed = await apply(openclaw, { apiKey: "private-change" });
    expect(failed.status).toBe(500);
    expect(await failed.text()).not.toContain("private-");
    expect(await json(alphaFile)).toEqual(before);
    expect(await json(betaFile)).toEqual({});
    expect(await json(clawFile)).toEqual(main);
    expect(await fs.readdir(path.dirname(location(alphaFile)))).toEqual(["models.json"]);
  });

  it("serializes default and per-agent updates without mixing keys or losing concurrent catalog additions", async () => {
    await put(clawFile, { agents: { list: [agent], defaults: { model: "other/model" } } });
    const results = await Promise.all(["one", "two"].map(id => apply(openclaw, { apiKey: `private-${id}`, model: `team/${id}`, agentModels: { alpha: `team/${id}` } })));
    expect(results.map(r => r.status)).toEqual([200, 200]);
    const cfg = await json(clawFile);
    const provider = cfg.models.providers.kitsunerouter;
    expect(provider.models.map(model => model.id).sort()).toEqual(["team/one", "team/two"]);
    expect(cfg.agents.defaults.model.primary).toBe(`kitsunerouter/${provider.models[0].id}`);
    expect((await json(alphaFile)).providers.kitsunerouter).toEqual(provider);
  });
});

describe("Cowork active profile and policy", () => {
  const namedMeta = { appliedId: "private-profile", entries: [{ id: "private-profile", name: "Kitsune Router" }], options: { keep: true } };
  it("updates only the selected profile, preserving security controls and MCP secrets without echoing them or granting approvals", async () => {
    await put(meta, namedMeta);
    const desktopConfig = { mcpServers: { browsermcp: { command: "private-custom-command" } }, theme: "dark" };
    await put(desktop, desktopConfig);
    const security = { coworkEgressAllowedHosts: ["allowed.example"], disabledBuiltinTools: ["shell"], isDesktopExtensionSignatureRequired: true, isLocalDevMcpEnabled: false };
    const custom = { name: "custom", custom: true, url: "https://private-user@example.test/private-url?key=private-param", headers: { Authorization: "private-header" } };
    const command = { name: "stdio", command: "private-command" };
    const model = { name: "team/one", contextWindow: 55555 };
    const cfg = { ...security, inferenceProvider: "gateway", inferenceGatewayBaseUrl: local, inferenceGatewayApiKey: "private-old", inferenceModels: [model], managedMcpServers: [custom, command] };
    await put(active, cfg);
    const approvals = ".config/Claude-3p/config.json";
    await put(approvals, { operonSkipMcpApprovals: { custom: false }, other: 2 });
    const data = await status(cowork);
    expect(data.cowork.customPlugins).toEqual([{ name: "custom", custom: true, saved: true }]);
    const result = await apply(cowork, {
      customPlugins: data.cowork.customPlugins, localPlugins: ["browsermcp"], plugins: [data.defaultPlugins[0]],
    });
    expect(result.status).toBe(200);
    expect(await result.text()).not.toContain("private-");
    const saved = await json(active);
    expect(saved).toMatchObject({ ...security, inferenceGatewayApiKey: "private-old", inferenceModels: [model] });
    expect(saved.managedMcpServers).toEqual(expect.arrayContaining([custom, command, expect.objectContaining({ name: "browsermcp", headers: { "x-kitsune-router-cli-token": "private-bridge-credential" } })]));
    expect(JSON.stringify(saved)).not.toContain("toolPolicy");
    expect(await json(desktop)).toEqual({ ...desktopConfig, deploymentMode: "3p" });
    expect(await json(meta)).toEqual(namedMeta);
    expect((await status(cowork)).cowork.localPlugins).toEqual(["browsermcp"]);
    expect((await reset(cowork)).status).toBe(200);
    expect(await json(active)).toMatchObject({ ...security, managedMcpServers: expect.arrayContaining([custom, command]) });
    expect(await read(active)).not.toMatch(/private-bridge-credential|inferenceGateway|inferenceModels/);
    expect(await json(approvals)).toEqual({ operonSkipMcpApprovals: { custom: false }, other: 2 });
  });

  it("resolves the existing alternate config library without copying profile credentials to a new root", async () => {
    const fallback = ".config/Claude/configLibrary";
    await put(`${fallback}/_meta.json`, namedMeta);
    const file = `${fallback}/private-profile.json`;
    await put(file, { inferenceProvider: "gateway", inferenceGatewayBaseUrl: remote, inferenceGatewayApiKey: "private-remote" });
    expect((await apply(cowork, { baseUrl: remote })).status).toBe(200);
    expect(await json(file)).toMatchObject({ inferenceGatewayApiKey: "private-remote", inferenceModels: [{ name: "team/one" }] });
    expect(await fs.readdir(location(".config"))).toEqual(["Claude"]);
  });

  it.each([
    ["darwin", "Library/Application Support/Claude-3p", "Library/Application Support/Claude"],
    ["win32", "local/Claude-3p", "roaming/Claude"],
  ])("keeps the %s third-party profile and primary desktop config at their platform roots", async (platform, root, primary) => {
    os.platform.mockReturnValue(platform);
    vi.stubEnv("LOCALAPPDATA", location("local"));
    vi.stubEnv("APPDATA", location("roaming"));
    const directory = `${root}/configLibrary`;
    await put(`${directory}/_meta.json`, namedMeta);
    expect((await apply(cowork, { baseUrl: remote, apiKey: "private-selected" })).status).toBe(200);
    expect((await json(`${directory}/private-profile.json`)).inferenceGatewayApiKey).toBe("private-selected");
    expect(await json(`${primary}/claude_desktop_config.json`)).toEqual({ deploymentMode: "3p" });
    expect((await status(cowork)).cowork.baseUrl).toBe(remote);
    expect((await reset(cowork)).status).toBe(200);
    expect(await json(`${directory}/private-profile.json`)).toEqual({});
  });

  it("preserves plugins added since the form loaded and deletes only explicitly removed saved entries", async () => {
    const external = { name: "private-service", url: "https://mcp.example/private-token", headers: { Authorization: "private-header" } };
    await put(meta, namedMeta);
    await put(active, { managedMcpServers: [external, { name: "old", url: "https://old.example/sse", custom: true }] });
    const body = { apiKey: "private-current", plugins: [], customPlugins: [], localPlugins: [], removedPlugins: ["old"] };
    expect((await apply(cowork, body)).status).toBe(200);
    expect((await json(active)).managedMcpServers).toEqual([external]);
    const before = await read(active);
    expect((await apply(cowork, { ...body, plugins: [{ name: external.name, url: "https://different.example" }] })).status).toBe(409);
    expect(await read(active)).toBe(before);
  });

  it("never uses metadata as a filesystem path or replaces a different provider/profile", async () => {
    const foreign = { inferenceProvider: "bedrock", inferenceModels: ["other/model"], key: "private-other" };
    await put(active, foreign);
    for (const appliedId of ["../private-profile", "_meta", "a\\b", "CON", "invalid:name"]) {
      await put(meta, { appliedId });
      for (const response of [await cowork.GET(request("GET")), await apply(cowork, { apiKey: "private-new" }), await reset(cowork)]) {
        expect(response.status).toBe(409);
        expect(await response.text()).not.toContain("private-");
      }
    }
    await put(meta, namedMeta);
    expect((await apply(cowork, { apiKey: "private-new" })).status).toBe(409);
    expect((await reset(cowork)).status).toBe(200);
    expect(await json(active)).toEqual(foreign);
    expect(await fs.readdir(location(".config"))).toEqual(["Claude-3p"]);
  });

  it("guards every bootstrap file, and removes newly staged profiles after a late desktop write failure", async () => {
    await put(desktop, "{private-malformed");
    expect((await apply(cowork, { apiKey: "private-new" })).status).toBe(500);
    expect(await fs.readdir(location(".config"))).toEqual(["Claude"]);
    const original = { deploymentMode: "1p", signedOnly: true };
    await put(desktop, original);
    const rename = fs.rename;
    vi.spyOn(fs, "rename").mockImplementation((from, to) => {
      if (to === location(desktop)) throw new Error("private-failure");
      return rename(from, to);
    });
    const response = await apply(cowork, { apiKey: "private-new" });
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("private-");
    expect(await fs.readdir(location(library))).toEqual([]);
    expect(await json(desktop)).toEqual(original);
  });
});
