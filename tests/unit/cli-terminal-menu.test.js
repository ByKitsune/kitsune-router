import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";

const ui = fileURLToPath(new URL("../../cli/src/cli/terminalUI.js", import.meta.url));
const down = "\x1b[B";
const up = "\x1b[A";
const enter = "\r";
const choose = index => down.repeat(index) + enter;
const active = "synthetic-active-key-WXYZ";
const created = "synthetic-created-key-ABCD";
const short = "eight888";
const shortId = "qrs234";
const publicUrl = `https://r${shortId}.abc-tunnel.us`;
const controls = "\x1b]52;c;UNTRUSTED\x07";
const cleanups = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()();
});

// The real CLI, input parser, loopback client and clipboard adapter all run
// in a disposable child. PATH contains only a private clipboard sink.
async function terminal({ tunnel, unauthorized = false, keys } = {}) {
  const home = mkdtempSync(join(tmpdir(), "kitsune-test-menus-"));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, "auth"));
  writeFileSync(join(home, "machine-id"), "synthetic-machine");
  writeFileSync(join(home, "auth/cli-secret"), "synthetic-client", { mode: 0o600 });
  for (const cmd of ["xclip", "pbcopy"]) {
    writeFileSync(join(home, cmd), '#!/bin/sh\n/bin/cat > "$HOME/copied"\n', { mode: 0o700 });
  }
  const records = keys || [
    { id: "one", name: "Disabled", key: short, isActive: false },
    { id: "two", name: "Template", key: "sk_kitsunerouter", isActive: true },
    { id: "three", name: `Test${controls}`, key: active, isActive: true },
    { id: "four", name: "Legacy", key: `sensitive${controls}`, isActive: false },
  ];
  let node = { id: "node-1", name: "Team", type: "openai-compatible", prefix: "team", apiType: "responses",
    baseUrl: "https://example.invalid/private-config", updatedAt: "snapshot" };
  const writes = [];
  const reads = [];
  const combos = [];
  const server = http.createServer(async (req, res) => {
    const path = req.url;
    res.setHeader("content-type", "application/json");
    const send = data => res.end(JSON.stringify(data));
    if (unauthorized) {
      res.writeHead(401);
      return send({ error: active });
    }
    if (req.method !== "GET") {
      let body = "";
      for await (const part of req) body += part;
      const value = body && JSON.parse(body);
      writes.push({ method: req.method, path, value });
      if (path.startsWith("/api/provider-nodes/node-1?") && req.method === "DELETE") {
        node = { ...node, name: "Concurrent edit", updatedAt: "newer" };
        res.writeHead(409);
        return send({ error: "Changed", code: "STALE_PROVIDER_NODE" });
      }
      if (path === "/api/provider-nodes/node-1" && req.method === "PATCH") {
        node = { ...node, ...value, name: "Server Name", updatedAt: "next" };
        return send({ node });
      }
      if (path === "/api/combos" && req.method === "POST") {
        const row = { id: 5, updatedAt: "2026-12-28T12:00:00.000Z", ...value };
        combos.push(row);
        return send(row);
      }
      if (path === "/api/combos/5" && req.method === "PUT") {
        if (req.headers["x-kitsune-router-combo-updated-at"] !== encodeURIComponent(combos[0].updatedAt)) {
          res.writeHead(409);
          return send({ error: "Stale version" });
        }
        Object.assign(combos[0], value);
        return send(combos[0]);
      }
      if (path === "/api/keys" && req.method === "POST") {
        const record = { id: "new", name: value.name, key: created, isActive: true };
        records.push(record);
        return send(record);
      }
      if (path === "/api/cli-tools/claude-settings" && req.method === "POST") return send({ success: true });
      res.writeHead(405);
      return send({ error: "Unsupported method" });
    }
    reads.push(path);
    if (path === "/api/combos") return send({ combos });
    if (path === "/v1/models") return send({ data: [] });
    if (path === "/api/models") return send({ models: [
      { name: "unroutable" }, { provider: "ag", model: "other", fullModel: "ag/flash", name: "Not a route" },
      { provider: "kc", id: "vendor/model:free", metadata: { ignored: true } },
      { provider: "cx", model: "example(xhigh)" }, { fullModel: `untrusted/${controls}` },
    ] });
    if (path === "/api/provider-nodes") return send({ nodes: [node] });
    if (path === "/api/providers") return send({ connections: [] });
    if (path === "/api/keys") return send({ keys: records });
    if (path === "/api/tunnel/status") return send({ tunnel: tunnel || { enabled: false, running: false }, tailscale: {}, download: {} });
    if (path === "/api/settings") return send({ authMode: "both", headroomUrl: "https://private-config.invalid/path", rtkEnabled: false, headroomEnabled: true });
    if (path === "/api/cli-tools/claude-settings") return send({
      installed: true, hasKitsuneRouter: true, hasAuthToken: true,
      settings: { env: { ANTHROPIC_DEFAULT_SONNET_MODEL: "team/model", ANTHROPIC_AUTH_TOKEN: short,
        ANTHROPIC_BASE_URL: `https://${active}@example.invalid/private-config` } },
    });
    res.writeHead(404);
    return send({ error: "Unknown fixture route" });
  });
  await new Promise((resolve, reject) => server.once("error", reject).listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise(resolve => server.close(resolve)));
  const port = server.address().port;
  let output = "";
  const child = Bun.spawn([process.execPath, "--no-env-file", "-e",
    'await require(process.argv[1]).startTerminalUI(Number(process.argv[2])); process.exit(0);', ui, String(port)], {
    cwd: home, env: { DATA_DIR: home, HOME: home, PATH: home, RUN_LIVE_TESTS: "0", MODEL_CATALOG_SYNC: "off" },
    terminal: { cols: 100, rows: 40, data(_term, bytes) { output += Buffer.from(bytes).toString(); } },
  });
  cleanups.push(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await child.exited;
    child.terminal.close();
  });
  async function see(marker, input = "") {
    const start = input ? output.length : 0;
    if (input) child.terminal.write(input);
    await expect.poll(() => output.includes(marker, start), { timeout: 1500, interval: 10, message: `Expected terminal: ${marker}` }).toBe(true);
  }
  await see("Back to Interface Menu");
  return {
    home, port, writes, reads, see,
    contains: text => output.includes(text),
    async exit() {
      child.terminal.write(enter);
      await expect.poll(() => child.exitCode, { timeout: 1500, interval: 10 }).toBe(0);
      for (const secret of [short, active, created, shortId, controls, "private-config", "sensitive"]) {
        expect(output.includes(secret), "The terminal exposed private data").toBe(false);
      }
    },
  };
}

describe.skipIf(process.platform === "win32")("terminal UI over real Bun PTY and disposable loopback", () => {
  it("does not invent an empty key list or disabled tunnel when authentication fails", async () => {
    const term = await terminal({ unauthorized: true });
    expect(term.contains("HTTP 401")).toBe(true);
    expect(term.contains("No API keys yet")).toBe(false);
    expect(term.contains("OFF")).toBe(false);
    await term.exit();
  });

  it("masks keys on every menu while still copying a newly provisioned key on explicit confirmation", async () => {
    const term = await terminal();
    expect(term.contains("****WXYZ")).toBe(true);
    await term.see("API Keys Management", choose(2));
    await term.see("Copy to Clipboard", choose(4));
    await term.see("API Keys Management", enter);
    await term.see("Enter key name:", choose(1));
    await term.see("Copy key to clipboard?", "Fixture" + enter);
    expect(term.contains("copy it again from API Keys")).toBe(true);
    await term.see("Press Enter to continue", "y" + enter);
    expect(readFileSync(join(term.home, "copied"), "utf8")).toBe(created);
    await term.see("API Keys Management", enter);
    await term.see("Back to Interface Menu", enter);
    await term.exit();
    expect(term.writes).toEqual([{ path: "/api/keys", method: "POST", value: { name: "Fixture" } }]);
  });

  it("creates combos using ordered IDs only, including repeated seats, and sends no stale members on rename", async () => {
    const term = await terminal();
    await term.see("Create New Combo", choose(3));
    await term.see("Combo name:", choose(1));
    await term.see("Action:", "ordered" + enter);
    expect(term.contains("2. kc/vendor/model:free")).toBe(true);
    expect(term.contains("unroutable")).toBe(false);
    for (const number of ["2", "1", "2", "3"]) await term.see("Action:", number + enter);
    await term.see("Press Enter to continue", "done" + enter);
    await term.see("ordered: kc/vendor/model:free", enter);
    await term.see("Edit Combo", choose(2));
    await term.see("New name", choose(1));
    await term.see("Select option (m/0):", "renamed" + enter);
    await term.see("Press Enter to continue", "0" + enter);
    await term.see("renamed: kc/vendor/model:free", enter);
    await term.see("Back to Interface Menu", enter);
    await term.exit();
    expect(term.writes).toEqual([
      { method: "POST", path: "/api/combos", value: { name: "ordered", models: ["kc/vendor/model:free", "ag/flash", "kc/vendor/model:free", "cx/example(xhigh)"] } },
      { method: "PUT", path: "/api/combos/5", value: { name: "renamed" } },
    ]);
  });

  it("does not report a stale deletion as success and reloads the reviewed provider", async () => {
    const term = await terminal();
    await term.see("Custom Providers - 1 Configured", choose(1));
    await term.see("Add Custom Provider", up + enter);
    await term.see("Delete Node", choose(2));
    await term.see("and all its connections?", choose(3));
    await term.see("Press Enter to continue", "y" + enter);
    expect(term.contains("Delete failed: HTTP 409")).toBe(true);
    expect(term.contains("Node deleted!")).toBe(false);
    expect(term.writes).toEqual([{ method: "DELETE", path: "/api/provider-nodes/node-1?updatedAt=snapshot", value: "" }]);
    await term.see("[team] Concurrent edit", enter);
    await term.see("Providers Management", enter);
    await term.see("Back to Interface Menu", enter);
    await term.exit();
  });

  it("refreshes the selected custom provider after a versioned sparse edit", async () => {
    const term = await terminal();
    await term.see("Custom Providers - 1 Configured", choose(1));
    await term.see("Add Custom Provider", up + enter);
    await term.see("Edit Node", choose(2));
    await term.see("Name (Team):", choose(2));
    await term.see("Base URL (", "New Name" + enter);
    await term.see("Prefix (team):", enter);
    await term.see("Press Enter to continue", enter);
    await term.see("[team] Server Name", enter);
    expect(term.writes).toEqual([{ method: "PATCH", path: "/api/provider-nodes/node-1", value: { name: "New Name", updatedAt: "snapshot" } }]);
    await term.see("Providers Management", enter);
    await term.see("Back to Interface Menu", enter);
    await term.exit();
  });

  it("reports the actual local port and directs protected sign-in changes to the dashboard without writing settings", async () => {
    const term = await terminal();
    await term.see("Change sign-in mode (dashboard)", choose(5));
    expect(term.contains(`http://127.0.0.1:${term.port}/v1`)).toBe(true);
    expect(term.contains("localhost:20128")).toBe(false);
    await term.see("/dashboard/profile", up + enter);
    await term.see("Change sign-in mode (dashboard)", enter);
    await term.see("Back to Interface Menu", enter);
    await term.exit();
    expect(term.writes).toEqual([]);
  });

  it("does not offer setup or reset after a failed tool settings read", async () => {
    const term = await terminal();
    await term.see("Configure CLI tools", choose(4));
    await term.see("Cannot load tool settings: HTTP 404", choose(2));
    await term.see("Configure CLI tools", enter);
    await term.see("Back to Interface Menu", enter);
    await term.exit();
    expect(term.writes).toEqual([]);
  });

  it.each(["y", "n"])("applies an active key and preserves Claude's tier choices with tunnel consent %s", async answer => {
    const term = await terminal({ tunnel: { enabled: true, running: true, publicUrl, shortId } });
    expect(term.contains("Managed tunnel (HTTPS)")).toBe(true);
    await term.see("Configure CLI tools", choose(4));
    await term.see("Sonnet → team/model", choose(1));
    expect(term.reads.filter(path => path.endsWith("/claude-settings"))).toHaveLength(1);
    await term.see("Use the managed public tunnel", choose(1));
    expect(term.writes).toEqual([]);
    await term.see("Press Enter to continue", answer + enter);
    expect(term.writes).toEqual([{ path: "/api/cli-tools/claude-settings", method: "POST", value: { env: {
      ANTHROPIC_BASE_URL: answer === "y" ? `${publicUrl}/v1` : `http://127.0.0.1:${term.port}/v1`,
      ANTHROPIC_AUTH_TOKEN: active, API_TIMEOUT_MS: "600000",
    } } }]);
    await term.see("Sonnet → team/model", enter);
    await term.see("Configure CLI tools", enter);
    await term.see("Back to Interface Menu", enter);
    await term.exit();
  });

  it.each([
    [{ tunnel: { enabled: true, running: true, shortId, publicUrl: `${publicUrl}.invalid` } }, "tunnel is not ready"],
    [{ keys: [{ isActive: true, key: "sk_9router" }, { isActive: false, key: active }] }, "No active gateway key"],
  ])("refuses unsafe quick setup without writing a credential: %s", async (options, reason) => {
    const term = await terminal(options);
    await term.see("Configure CLI tools", choose(4));
    await term.see("Quick Setup (recommended)", choose(1));
    await term.see("Press Enter to continue", choose(1));
    expect(term.contains(reason)).toBe(true);
    expect(term.writes).toEqual([]);
    await term.see("Sonnet → team/model", enter);
    await term.see("Configure CLI tools", enter);
    await term.see("Back to Interface Menu", enter);
    await term.exit();
  });
});
