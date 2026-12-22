import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadProfiles, profileModels } from "../../scripts/lib/native-profiles.mjs";
import { nativeProfileAllows } from "../../open-sse/services/nativeProfileGuard.js";

const gateway = "synthetic-gateway-credential";
const upstream = "synthetic-upstream-credential";
const local = { id: "a", provider: "custom-local", prefix: "lab", format: "openai",
  url: "http://127.0.0.1:8080/v1/chat/completions", models: ["local-model"] };
let root, profile, data;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kitsune-json-"));
  data = join(root, "data");
  mkdirSync(data, { mode: 0o700 });
  profile = join(root, "profile.json");
  vi.stubEnv("DATA_DIR", data);
  vi.stubEnv("KITSUNE_GATEWAY_KEY", gateway);
  vi.stubEnv("PROFILE_KEY", upstream);
  vi.stubEnv("PROFILE_DUPLICATE", gateway);
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("native JSON profiles", () => {
  it.each([
    { connections: [] },
    { connections: [{ ...local, url: "http://model.example.com/v1/chat/completions" }] },
    { connections: [{ ...local, url: "https://user:secret@localhost/v1/chat/completions" }] },
    { connections: [{ ...local, url: local.url + "?key=" + upstream }] },
    { connections: [{ ...local, url: "https://cloudcode-pa.googleapis.com/v1/chat/completions" }] },
    { connections: [{ ...local, prefix: "openai" }] },
    { connections: [{ ...local, id: "noauth" }] },
    { connections: [{ ...local, models: "all" }] },
    { connections: [{ ...local, key_env: "PROFILE_DUPLICATE" }] },
    { connections: [{ ...local, apiKey: upstream }] },
    { connections: [{ ...local, format: "claude" }] },
    { connections: [{ ...local, proxyUrl: "http://127.0.0.1" }] },
    { connections: [{ id: "a", provider: "openai" }] },
    { connections: [{ id: "a", provider: "codex", key_env: "PROFILE_KEY" }] },
    { connections: [local, local] },
    { connections: [local], settings: { outboundProxyEnabled: true } },
    { connections: [local], aliases: { blocked: "lab/not-allowed" } },
    { connections: [local], combos: [{ name: "loop", models: ["loop"] }] },
    { connections: [local], gateway_key_env: "invalid-secret!" },
  ].map((config, i) => [i, config]))("rejects invalid option %i before writing anything", async (_, config) => {
    writeFileSync(profile, JSON.stringify(config));
    const error = await loadProfiles(profile).catch(reason => reason);
    expect(error).toBeInstanceOf(Error);
    expect(error.message).not.toContain(gateway);
    expect(error.message).not.toContain(upstream);
    expect(readdirSync(data)).toEqual([]);
  });

  it("does not render JSON fragments, paths or credentials in errors", async () => {
    writeFileSync(profile, '{"secret":"' + upstream + '"');
    await expect(loadProfiles(profile)).rejects.toThrow(/^Could not read or initialize native profiles\. Check JSON, paths and permissions\.$/);
  });

  it("cannot overwrite an existing data directory", async () => {
    const marker = join(data, "db.json");
    writeFileSync(marker, "original");
    writeFileSync(profile, JSON.stringify({ connections: [local] }));
    await expect(loadProfiles(profile)).rejects.toThrow(/empty/);
    expect(readFileSync(marker, "utf8")).toBe("original");
    expect(readdirSync(data)).toEqual(["db.json"]);
  });

  it("seeds private catalog connections, custom nodes and explicit model restrictions", async () => {
    writeFileSync(profile, JSON.stringify({
      gateway_key_env: "KITSUNE_GATEWAY_KEY",
      connections: [
        local,
        { id: "ollama-on-this-machine", provider: "ollama-local", models: ["llama3.2"] },
        { id: "deepseek-1", provider: "ds", key_env: "PROFILE_KEY" },
        { id: "anthropic-1", provider: "anthropic", key_env: "PROFILE_KEY" },
        { id: "gemini-1", provider: "gemini", key_env: "PROFILE_KEY" },
        { id: "openai-1", provider: "openai", key_env: "PROFILE_KEY" },
      ],
      aliases: { local: "lab/local-model", ollama: "ollama-local/llama3.2", sonnet: "anthropic/claude-sonnet-5-6" },
      combos: [{ name: "options", models: ["local", "sonnet"] }],
      settings: { comboStrategy: "fallback", providerStrategies: { ds: { fallbackStrategy: "least-loaded" } } },
    }));
    expect(await loadProfiles(profile)).toEqual({ gatewayKey: gateway });
    expect(profileModels()).toEqual(expect.arrayContaining(["lab/local-model", "ollama-local/llama3.2", "local", "options"]));
    expect(JSON.stringify(profileModels())).not.toContain(upstream);
    const file = join(data, "db", "data.sqlite");
    if (process.platform !== "win32") expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(readFileSync(file).includes(gateway)).toBe(false);
    const db = new Database(file, { readonly: true });
    try {
      const settings = JSON.parse(db.query("SELECT data FROM settings").get().data);
      expect(settings).toMatchObject({ requireApiKey: false, quotaAwareSelection: false,
        providerStrategies: { deepseek: { fallbackStrategy: "least-loaded" } } });
      const node = db.query("SELECT * FROM providerNodes").get();
      expect(node).toMatchObject({ id: "openai-compatible-chat-custom-local", type: "openai-compatible" });
      expect(JSON.parse(node.data)).toEqual({ baseUrl: "http://127.0.0.1:8080/v1", prefix: "lab", apiType: "chat" });
      expect(JSON.parse(db.query("SELECT value FROM kv WHERE key='local'").get().value)).toBe(node.id + "/local-model");
      expect(JSON.parse(db.query("SELECT models FROM combos").get().models)).toEqual(["local", "sonnet"]);
      expect(nativeProfileAllows(node.id, "a", "local-model", "llm")).toBe(true);
      expect(nativeProfileAllows(node.id, "a", "unknown", "llm")).toBe(false);
      expect(nativeProfileAllows(node.id, "a", "local-model", "embedding")).toBe(false);
      expect(nativeProfileAllows("opencode", "noauth", "test", "llm")).toBe(false);
    } finally { db.close(); }
  });

  it("serves aliases and combos through the real Bun listener without leaking caller credentials", async () => {
    const calls = [];
    const fixture = Bun.serve({
      hostname: "127.0.0.1", port: 0,
      async fetch(request) {
        const body = await request.json();
        calls.push({ path: new URL(request.url).pathname, model: body.model, auth: request.headers.get("authorization"),
          cookie: request.headers.get("cookie"), key: request.headers.get("x-api-key") });
        return Response.json({ id: "chatcmpl-fixture", created: 1700000000, object: "chat.completion", model: body.model,
          choices: [{ index: 0, message: { role: "assistant", content: "fixture reply" }, finish_reason: "stop" }],
          usage: { prompt_tokens: 2, completion_tokens: 2, total_tokens: 4 } });
      },
    });
    const node = { ...local, provider: "openai-compatible-chat-fixture", key_env: "PROFILE_KEY",
      url: fixture.url.origin + "/fixture/v1/chat/completions" };
    writeFileSync(profile, JSON.stringify({ connections: [
      node,
      { ...local, id: "b", prefix: "public", url: fixture.url.origin + "/keyless/v1/chat/completions" },
    ], aliases: { fast: "lab/local-model" }, combos: [{ name: "fallback", models: ["fast"] }] }));
    const child = Bun.spawn([process.execPath, "--no-env-file", "scripts/router.mjs", "serve", "--native", profile, "--listen", "127.0.0.1:0"], {
      env: { PATH: process.env.PATH, HOME: root, TMPDIR: root, KITSUNE_GATEWAY_KEY: gateway, PROFILE_KEY: upstream,
        NODE_ENV: "production", HTTP_PROXY: "http://127.0.0.1:1", HTTPS_PROXY: "http://127.0.0.1:1" },
      stdout: "pipe", stderr: "pipe",
    });
    const timeout = setTimeout(() => child.kill("SIGKILL"), 15000);
    try {
      let base;
      for await (const bytes of child.stdout) {
        base = new TextDecoder().decode(bytes).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
        if (base) break;
      }
      expect(base).toBeTruthy();
      const post = (path, body) => fetch(base + path, { method: "POST", signal: AbortSignal.timeout(5000),
        headers: { authorization: "Bearer " + gateway, "x-api-key": "caller", cookie: "untrusted=1", "content-type": "application/json" },
        body: JSON.stringify(body) });
      const chat = model => post("/v1/chat/completions", { model, stream: false, messages: [{ role: "user", content: "test" }] });
      expect((await fetch(base + "/v1/models")).status).toBe(401);
      for (const id of ["lab/local-model", "fast", "fallback", "public/local-model"]) {
        const reply = await chat(id);
        expect(await reply.text()).toContain("fixture reply");
        expect(reply.status).toBe(200);
      }
      expect((await chat("lab/unknown")).ok).toBe(false);
      expect((await post("/v1/embeddings", { model: "fast", input: "test" })).ok).toBe(false);
      const search = await post("/v1/search", { provider: "searxng", query: "blocked" });
      expect(await search.text()).toContain("configured profile");
      const expected = { path: "/fixture/v1/chat/completions", model: "local-model", auth: "Bearer " + upstream, cookie: null, key: null };
      expect(calls).toEqual([expected, expected, expected, { ...expected, path: "/keyless/v1/chat/completions", auth: null }]);
    } finally {
      child.kill("SIGTERM");
      await child.exited;
      clearTimeout(timeout);
      await fixture.stop(true);
    }
  }, 20000);
});
