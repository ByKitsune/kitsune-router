import { afterEach, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { npmArtifact, promoteNpm, publishNpm, verifyIntegrity } from "../../scripts/release-publication-helpers.mjs";

const directories = [];
const servers = [];
const root = resolve(import.meta.dirname, "../..");
const version = "0.9.7";
const bytes = Buffer.from("immutable original CI tarball fixture");
const integrity = "sha512-" + createHash("sha512").update(bytes).digest("base64");

afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise(resolve => server.close(resolve));
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

// Subprocess fixture: a local HTTP registry (version doc, package doc, and
// dist-tag PUT) plus a fake `bun` binary recording publish invocations.
async function startRegistry(stateFile) {
  const readState = () => JSON.parse(readFileSync(stateFile, "utf8"));
  const writeState = state => writeFileSync(stateFile, JSON.stringify(state));
  const server = http.createServer((req, res) => {
    const state = readState();
    const reply = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    const url = new URL(req.url, "http://fixture.invalid");
    const pathname = decodeURIComponent(url.pathname);
    if (req.method === "PUT" && pathname === "/-/package/@bykitsune/router/dist-tags/latest") {
      state.tags++;
      state.latest = version;
      writeState(state);
      reply(200, {});
      return;
    }
    if (req.method === "GET" && pathname === `/@bykitsune/router/${version}`) {
      state.views++;
      writeState(state);
      if (state.views < 3) return reply(404, { error: "not found" });
      return reply(200, { version, dist: { integrity } });
    }
    if (req.method === "GET" && pathname === "/@bykitsune/router") {
      state.views++;
      writeState(state);
      return reply(200, { name: "@bykitsune/router", "dist-tags": { latest: state.views < 3 ? "0.9.6" : state.latest } });
    }
    return reply(404, { error: "unexpected route" });
  });
  servers.push(server);
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

describe("release CLI tolerates delayed registry readback", () => {
  it("confirms a successful publish after one stale E404 without publishing or rebuilding twice", async () => {
    const directory = mkdtempSync(resolve(tmpdir(), "release-readback-"));
    directories.push(directory);
    const stateFile = resolve(directory, "state.json");
    writeFileSync(stateFile, JSON.stringify({ views: 0, publishes: 0, tags: 0, latest: "0.9.6" }));
    const registryUrl = await startRegistry(stateFile);
    // Point the subprocess fixture at the registry by re-running with env injection:
    const fixture = await cliFixtureWithRegistry("publish", directory, stateFile, registryUrl);
    expect(fixture.result.status, fixture.result.stderr).toBe(0);
    expect(fixture.state).toEqual({ views: 3, publishes: 1, tags: 0, latest: "0.9.6" });
    expect(fixture.artifact).toEqual(bytes);
  }, 30000);

  it("waits for a stale latest read after one tag write before finalizing the GitHub release", async () => {
    const directory = mkdtempSync(resolve(tmpdir(), "release-readback-"));
    directories.push(directory);
    const stateFile = resolve(directory, "state.json");
    writeFileSync(stateFile, JSON.stringify({ views: 0, publishes: 0, tags: 0, latest: "0.9.6" }));
    const registryUrl = await startRegistry(stateFile);
    const fixture = await cliFixtureWithRegistry("latest", directory, stateFile, registryUrl);
    expect(fixture.result.status, fixture.result.stderr).toBe(0);
    expect(fixture.state).toEqual({ views: 3, publishes: 0, tags: 1, latest: "0.9.7" });
    expect(fixture.output).toContain("github=true");
  }, 30000);
});

async function cliFixtureWithRegistry(mode, directory, stateFile, registryUrl) {
  const artifact = resolve(directory, "original.tgz");
  const output = resolve(directory, "output");
  writeFileSync(artifact, bytes);
  writeFileSync(output, "");
  const bun = resolve(directory, "bun");
  writeFileSync(bun, `#!${process.execPath}
const fs = require("node:fs");
const state = JSON.parse(fs.readFileSync(process.env.FIXTURE_STATE, "utf8"));
const args = process.argv.slice(2);
if (args[0] === "publish") {
  state.publishes++;
  fs.writeFileSync(process.env.FIXTURE_STATE, JSON.stringify(state));
} else {
  throw Error("Unexpected bun command");
}
`);
  chmodSync(bun, 0o755);
  const gh = resolve(directory, "gh");
  writeFileSync(gh, `#!${process.execPath}\nconsole.log(JSON.stringify({ tag_name: "v0.9.6" }));\n`);
  chmodSync(gh, 0o755);
  // Async spawn: the registry server lives in this process, so the event
  // loop must stay free to answer the subprocess's fetch requests.
  const result = await new Promise((resolvePromise, reject) => {
    const child = spawn(process.execPath, [resolve(root, "scripts/release-publication-helpers.mjs"), mode, version, ...(mode === "publish" ? [artifact] : [])], {
      cwd: directory,
      env: { PATH: `${directory}:${process.env.PATH}`, HOME: directory, GITHUB_OUTPUT: output,
        GITHUB_REPOSITORY: "ByKitsune/kitsune-router", FIXTURE_STATE: stateFile, NPM_TOKEN: "fixture-token",
        KITSUNE_NPM_REGISTRY_URL: registryUrl },
    });
    let stdout = "", stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 10000);
    child.stdout.on("data", chunk => { stdout += chunk; });
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.once("error", reject);
    child.once("close", code => { clearTimeout(timer); resolvePromise({ status: code, stdout, stderr }); });
  });
  return { result, state: JSON.parse(readFileSync(stateFile, "utf8")), artifact: readFileSync(artifact), output: readFileSync(output, "utf8") };
}

const published = { version, "dist.integrity": integrity };
const publishedDoc = { version, dist: { integrity } };
const missing = () => "missing";

function publication(reads) {
  const directory = mkdtempSync(resolve(tmpdir(), "release-readback-policy-"));
  directories.push(directory);
  const artifact = resolve(directory, "original.tgz");
  writeFileSync(artifact, bytes);
  const calls = [];
  const fetches = [];
  const waits = [];
  const command = (cmd, args) => {
    calls.push([cmd, ...args]);
    return "";
  };
  const fetchImpl = async (url, options = {}) => {
    const method = options.method || "GET";
    fetches.push({ method, url, body: options.body });
    if (method === "PUT") return { ok: true, status: 200, json: async () => ({}) };
    const value = reads.shift();
    if (value instanceof Error) throw value;
    if (value === "missing") return { ok: false, status: 404, json: async () => ({ error: "not found" }) };
    if (value?.malformed) return { ok: true, status: 200, json: async () => { throw new SyntaxError("Unexpected token"); } };
    return { ok: true, status: 200, json: async () => value };
  };
  return { artifact, calls, fetches, waits, command, fetchImpl, wait: async delay => { waits.push(delay); } };
}

const getCount = fixture => fixture.fetches.filter(fetch => fetch.method === "GET").length;
const publishCount = fixture => fixture.calls.filter(call => call[0] === "bun" && call[1] === "publish").length;

describe("bounded npm publication readback", () => {
  it("revalidates package metadata rather than trusting a stale registry cache", async () => {
    const seen = [];
    const value = await npmArtifact(version, { fetchImpl: async (url, options) => {
      seen.push({ url, options });
      return { ok: true, status: 200, json: async () => ({ version, dist: { integrity } }) };
    } });
    expect(value).toEqual(published);
    expect(seen).toHaveLength(1);
    expect(seen[0].url).toContain("%2f");
    expect(seen[0].options.cache).toBe("no-store");
  });

  it("backs off only registry reads while keeping the original upload and bytes", async () => {
    const fixture = publication([missing(), missing(), missing(), publishedDoc]);
    expect(await publishNpm(version, fixture.artifact, fixture)).toEqual(published);
    expect(publishCount(fixture)).toBe(1);
    expect(fixture.waits).toEqual([1000, 2000]);
    expect(readFileSync(fixture.artifact)).toEqual(bytes);
  });

  it("confirms delayed visibility after seven minutes without repeating the accepted publish", async () => {
    const fixture = publication([...Array.from({ length: 20 }, missing), publishedDoc]);
    expect(await publishNpm(version, fixture.artifact, fixture)).toEqual(published);
    expect(publishCount(fixture)).toBe(1);
    expect(fixture.waits.reduce((sum, delay) => sum + delay, 0)).toBe(451000);
    expect(readFileSync(fixture.artifact)).toEqual(bytes);
  });

  it("confirms a version that becomes visible more than an hour after the upload", async () => {
    const fixture = publication([...Array.from({ length: 55 }, missing), publishedDoc]);
    await expect(publishNpm(version, fixture.artifact, fixture)).resolves.toEqual(published);
    expect(fixture.waits.reduce((sum, delay) => sum + delay, 0)).toBeGreaterThan(3600000);
    expect(publishCount(fixture)).toBe(1);
  });

  it("exhausts the default read-only budget while retaining the original artifact for reconciliation", async () => {
    const fixture = publication(Array.from({ length: 81 }, missing));
    await expect(publishNpm(version, fixture.artifact, fixture)).rejects.toThrow(/not confirmed after 80 attempts.*original CI tarball/);
    expect(getCount(fixture)).toBe(81);
    expect(publishCount(fixture)).toBe(1);
    expect(fixture.waits.reduce((sum, delay) => sum + delay, 0)).toBe(7291000);
    expect(Math.max(...fixture.waits)).toBe(120000);
    expect(readFileSync(fixture.artifact)).toEqual(bytes);
  });

  it("keeps terminal publish errors readable and publishes exactly once with bun", async () => {
    const fixture = publication([missing(), publishedDoc]);
    await publishNpm(version, fixture.artifact, fixture);
    expect(fixture.calls.filter(call => call[0] === "bun")).toEqual([
      ["bun", "publish", fixture.artifact, "--ignore-scripts", "--access", "public", "--tag", `release-${version}`],
    ]);
  });

  it("stops with a meaningful timeout instead of dereferencing null", async () => {
    const fixture = publication([missing(), missing(), missing()]);
    await expect(publishNpm(version, fixture.artifact, { ...fixture, attempts: 2 })).rejects.toThrow(/not confirmed after 2 attempts.*original CI tarball/);
    expect(fixture.waits).toEqual([1000]);
    expect(publishCount(fixture)).toBe(1);
  });

  it("never republishes an already visible immutable version", async () => {
    const fixture = publication([publishedDoc]);
    expect(await publishNpm(version, fixture.artifact, fixture)).toEqual(published);
    expect(publishCount(fixture)).toBe(0);
    expect(fixture.waits).toEqual([]);
  });

  it("rejects a different immutable artifact without retrying or publishing", async () => {
    const fixture = publication([{ version, dist: { integrity: "sha512-" + Buffer.from("different").toString("base64") } }]);
    await expect(publishNpm(version, fixture.artifact, fixture)).rejects.toThrow(/integrity mismatch/);
    expect(publishCount(fixture)).toBe(0);
    expect(fixture.waits).toEqual([]);
  });

  it("does not retry authentication errors returned after an accepted publish", async () => {
    const denied = Object.assign(new Error("E401 Unauthorized"), { code: "E401" });
    const fixture = publication([missing(), denied]);
    await expect(publishNpm(version, fixture.artifact, fixture)).rejects.toThrow(/Unauthorized/);
    expect(publishCount(fixture)).toBe(1);
    expect(fixture.waits).toEqual([]);
  });

  it.each([
    ["authorization", Object.assign(new Error("E403 Forbidden"), { code: "E403" })],
    ["network", Object.assign(new Error("Registry request timed out"), { code: "ETIMEDOUT" })],
  ])("stops delayed readback immediately on a terminal %s error", async (_label, error) => {
    const fixture = publication([missing(), missing(), error, publishedDoc]);
    await expect(publishNpm(version, fixture.artifact, fixture)).rejects.toThrow(error.message);
    expect(getCount(fixture)).toBe(3);
    expect(publishCount(fixture)).toBe(1);
    expect(fixture.waits).toEqual([1000]);
    expect(readFileSync(fixture.artifact)).toEqual(bytes);
  });

  it("does not treat malformed registry metadata as another visibility delay", async () => {
    const fixture = publication([missing(), missing(), { malformed: true }]);
    await expect(publishNpm(version, fixture.artifact, fixture)).rejects.toThrow(SyntaxError);
    expect(getCount(fixture)).toBe(3);
    expect(publishCount(fixture)).toBe(1);
    expect(fixture.waits).toEqual([1000]);
    expect(readFileSync(fixture.artifact)).toEqual(bytes);
  });

  it("propagates publish failure without pretending to wait for a successful upload", async () => {
    const fixture = publication([missing()]);
    const command = (cmd, args) => {
      if (args[0] === "publish") throw new Error("Publication denied");
      return fixture.command(cmd, args);
    };
    await expect(publishNpm(version, fixture.artifact, { ...fixture, command })).rejects.toThrow("Publication denied");
    expect(fixture.waits).toEqual([]);
  });

  it("caps readback delays rather than growing them without bound", async () => {
    const fixture = publication(Array.from({ length: 9 }, missing));
    await expect(publishNpm(version, fixture.artifact, { ...fixture, attempts: 8 })).rejects.toThrow(/after 8 attempts/);
    expect(fixture.waits).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    expect(publishCount(fixture)).toBe(1);
  });

  it("reports missing registry metadata before any integrity dereference", () => {
    expect(() => verifyIntegrity("unused-path", null)).toThrow(/registry has not confirmed/);
  });
});

describe("bounded latest-tag readback", () => {
  it("waits for propagation without writing latest repeatedly", async () => {
    const fixture = publication([{ "dist-tags": { latest: "0.9.6" } }, { "dist-tags": { latest: "0.9.6" } }, { "dist-tags": { latest: version } }]);
    expect(await promoteNpm(version, { ...fixture, token: "fixture-token" })).toBe(true);
    expect(fixture.fetches.filter(fetch => fetch.method === "PUT")).toHaveLength(1);
    expect(fixture.waits).toEqual([1000]);
  });

  it("waits beyond seven minutes for latest visibility without repeating its tag write", async () => {
    const fixture = publication([...Array.from({ length: 20 }, () => ({ "dist-tags": { latest: "0.9.6" } })), { "dist-tags": { latest: version } }]);
    expect(await promoteNpm(version, { ...fixture, token: "fixture-token" })).toBe(true);
    expect(fixture.fetches.filter(fetch => fetch.method === "PUT")).toHaveLength(1);
    expect(fixture.waits.reduce((sum, delay) => sum + delay, 0)).toBe(451000);
  });

  it("does not roll back a newer release that becomes visible during readback", async () => {
    const fixture = publication([{ "dist-tags": { latest: "0.9.6" } }, { "dist-tags": { latest: "0.9.8" } }]);
    expect(await promoteNpm(version, { ...fixture, token: "fixture-token" })).toBe(false);
    expect(fixture.fetches.filter(fetch => fetch.method === "PUT")).toHaveLength(1);
    expect(fixture.waits).toEqual([]);
  });

  it("fails explicitly when latest never confirms the requested version", async () => {
    const fixture = publication(Array.from({ length: 3 }, () => ({ "dist-tags": { latest: "0.9.6" } })));
    await expect(promoteNpm(version, { ...fixture, token: "fixture-token", attempts: 2 })).rejects.toThrow(/not confirmed after 2 attempts/);
    expect(fixture.fetches.filter(fetch => fetch.method === "PUT")).toHaveLength(1);
    expect(fixture.waits).toEqual([1000]);
  });
});
