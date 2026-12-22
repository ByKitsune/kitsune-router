import { describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { resolveDataDirectory } from "../../cli/hooks/dataDirectory.js";
import { describeRoutes, lookup, routeTable } from "../../scripts/lib/route-table.mjs";

function run(...args) {
  const result = Bun.spawnSync([process.execPath, "--no-env-file", "scripts/router.mjs", ...args], {
    env: { ...process.env, OPENAI_API_KEY: "not-a-real-api-key" }, stdin: "ignore",
  });
  expect(result.stdout.toString()).not.toContain("not-a-real-api-key");
  return result;
}

describe("Bun source commands", () => {
  it("uses the complete API and prefers a fixed route to a model slug", async () => {
    const routes = await describeRoutes();
    expect(routes.length).toBeGreaterThanOrEqual(164);
    expect(routes.flatMap(r => r.methods).length).toBeGreaterThanOrEqual(261);
    const api = await routeTable({ inferenceOnly: true });
    expect(lookup(api, "/api/settings")).toBeNull();
    expect(lookup(api, "/v1/v1/models/info/").row.path).toBe("/api/v1/models/info");
    expect(lookup(api, "/v1beta/models/foo:generateContent").params.path).toEqual(["foo:generateContent"]);
    expect(lookup(api, "/v1/videos/job1").params.id).toBe("job1");
    expect(lookup(api, "/codex/foo").row.path).toBe("/api/v1/responses");
    expect(lookup(api, "/v11/chat/completions")).toBeNull();
  });
  it("emits JSON and runs offline even with no agent tty", () => {
    const data = (...args) => {
      const result = run(...args);
      expect(result.exitCode, result.stderr.toString()).toBe(0);
      return JSON.parse(result.stdout.toString());
    };
    const providers = data("providers");
    expect(providers.length).toBeGreaterThanOrEqual(123);
    expect(data("providers", "openai").models.length).toBeGreaterThan(0);
    expect(data("releases").client_references.codex.version).toBeTruthy();
    const matrix = data("matrix");
    expect(matrix).toHaveLength(providers.length);
    expect(matrix.find(row => row.id === "openai").status).toBe("constructed");
    expect(data("plan", "examples/plan.json").kind).toBe("combo");
    expect(run("agent", "gemini-cli").exitCode).toBe(1);
    expect(run("serve", "--listen", "0.0.0.0:8080").exitCode).toBe(1);
    expect(run("serve", "--usage-db", "bad").exitCode).toBe(1);
  }, 30000);
  it("never treats an imported state directory as Google OAuth consent", () => {
    const dir = mkdtempSync(join(tmpdir(), "kitsune-import-"));
    try {
      const key = "KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED";
      writeFileSync(join(dir, ".env"), key + "=antigravity,gemini-cli\nKITSUNE_OFFICIAL_AGENT_ONLY=0\nPORT=5432\n");
      const env = { DATA_DIR: dir };
      resolveDataDirectory({ env });
      expect(env).toEqual({ DATA_DIR: dir, PORT: "5432" });
      env[key] = "gemini-cli";
      resolveDataDirectory({ env });
      expect(env[key]).toBe("gemini-cli");
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  it("authenticates SSE, forwards media and keeps only usage in the native ledger", async () => {
    const dir = mkdtempSync(join(tmpdir(), "kitsune-native-stream-"));
    const profile = join(dir, "native.json");
    const ledger = join(dir, "usage.db");
    const gatewayKey = "local-test-access-0001";
    const apiKey = "synthetic-provider-0001";
    const received = [];
    const fixture = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch(request) {
      received.push({ auth: request.headers.get("authorization"), body: await request.json() });
      const chunk = (delta, finish_reason, usage) => JSON.stringify({ id: "chatcmpl-a", model: "team-voice-01",
        created: 1700000000, object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }], usage });
      const text = chunk({ role: "assistant", content: "fixture-reply" }, null);
      const end = chunk({}, "stop", { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 });
      return new Response("data: " + text + "\n\ndata: " + end + "\n\ndata: [DONE]\n\n",
        { headers: { "content-type": "text/event-stream" } });
    } });
    writeFileSync(profile, JSON.stringify({ connections: [{ id: "stream", provider: "custom-stream", prefix: "lab",
      url: fixture.url.origin + "/v1/chat/completions", format: "openai", key_env: "TEST_PROFILE_KEY", models: ["team-voice-01"] }] }));
    const child = Bun.spawn([process.execPath, "--no-env-file", "scripts/router.mjs", "serve", "--listen", "127.0.0.1:0",
      "--native", profile, "--usage-db", ledger], {
      env: { ...process.env, TMPDIR: dir, DATA_DIR: dir, KITSUNE_GATEWAY_KEY: gatewayKey, TEST_PROFILE_KEY: apiKey },
      stdout: "pipe", stderr: "pipe",
    });
    const kill = setTimeout(() => child.kill("SIGKILL"), 23000);
    try {
      let base;
      for await (const part of child.stdout) {
        base = new TextDecoder().decode(part).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
        if (base) break;
      }
      expect(base).toBeTruthy();
      const headers = { "x-api-key": gatewayKey, "content-type": "application/json" };
      expect((await fetch(base + "/api/settings", { headers })).status).toBe(404);
      expect((await fetch(base + "/v1/models?key=" + gatewayKey)).status).toBe(401);
      expect((await fetch(base + "/v1/chat/completions", { headers })).status).toBe(405);
      const audio = { type: "input_audio", input_audio: { data: "UklGRg==", format: "wav" } };
      const response = await fetch(base + "/v1/chat/completions", { headers, method: "POST",
        body: JSON.stringify({ model: "lab/team-voice-01", stream: true,
          messages: [{ role: "user", content: [{ type: "text", text: "fixture-prompt" }, audio] }] }) });
      const events = await response.text();
      expect(response.status, events).toBe(200);
      expect(events).toContain("fixture-reply");
      expect(events).toContain("[DONE]");
      expect(received).toHaveLength(1);
      expect(received[0].auth).toBe("Bearer " + apiKey);
      expect(received[0].body.messages[0].content).toContainEqual(audio);
      child.kill("SIGTERM");
      expect(await child.exited).toBe(0);
      const db = new Database(ledger, { readonly: true });
      try {
        expect(db.query("SELECT model,apiKey FROM usageHistory").all()).toEqual([{ model: "team-voice-01", apiKey: null }]);
        expect(db.query("SELECT count(*) AS total FROM providerConnections").get().total).toBe(0);
      } finally { db.close(); }
      const bytes = readFileSync(ledger);
      for (const secret of [gatewayKey, apiKey, "fixture-prompt", "fixture-reply"]) expect(bytes.includes(secret)).toBe(false);
    } finally {
      if (child.exitCode === null) child.kill("SIGTERM");
      await child.exited;
      clearTimeout(kill);
      await fixture.stop(true);
      rmSync(dir, { recursive: true, force: true });
    }
  }, 30000);
});
