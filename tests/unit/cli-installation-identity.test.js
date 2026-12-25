import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const helper = require.resolve("../../cli/hooks/installationIdentity.js");
const { createInstallationIdentity } = require(helper);
let directory;

beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), "kitsune-install-identity-")); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

function startPeer() {
  const child = spawn(process.execPath, ["-e", `
    const { createHash } = require("node:crypto");
    const { createInstallationIdentity } = require(process.argv[1]);
    process.once("message", () => {
      const identity = createInstallationIdentity(process.argv[2], () => { throw new Error("no OS identity"); });
      const signature = createHash("sha256").update(identity.getCliToken()).digest("hex");
      process.send(signature, () => process.disconnect());
    });
    process.send("ready");
  `, helper, directory], { stdio: ["ignore", "pipe", "pipe", "ipc"], timeout: 5000 });
  const ready = new Promise(resolve => child.once("message", resolve));
  let signature, stdout = "", stderr = "";
  child.stdout.on("data", chunk => { stdout += chunk; });
  child.stderr.on("data", chunk => { stderr += chunk; });
  child.on("message", value => { if (value !== "ready") signature = value; });
  const closed = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", status => resolve({ status, signature, stdout, stderr }));
  });
  return { ready, closed, begin: () => child.send("begin") };
}

it("queries Windows REG directly without a console and preserves the historical machine hash and persisted ID", () => {
  const commands = [];
  const fixture = { exports: {} };
  vm.runInNewContext(readFileSync(helper, "utf8"), {
    module: fixture,
    process: { platform: "win32", arch: "x64", env: { SystemRoot: "C:\\Fixture Windows" } },
    require(name) {
      if (name === "node:child_process") return {
        execFileSync(exe, args, options) {
          commands.push({ exe, args, options });
          return "\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography\r\n    MachineGuid    REG_SZ    TEST-ABCD-1234\r\n";
        },
      };
      if (["node:crypto", "node:path", "node:fs"].includes(name)) return require(name);
      throw new Error("No OS machine identity access in this test");
    },
  });
  const expected = createHash("sha256").update("test-abcd-1234").digest("hex");
  expect(fixture.exports.createInstallationIdentity(directory).getRawMachineId()).toBe(expected);
  expect(fixture.exports.createInstallationIdentity(directory).getRawMachineId()).toBe(expected);
  expect(commands).toHaveLength(1);
  expect(commands[0]).toMatchObject({
    exe: "C:\\Fixture Windows\\System32\\REG.exe",
    args: ["QUERY", "HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"],
    options: { windowsHide: true, stdio: ["ignore", "pipe", "ignore"] },
  });
  expect(commands[0].options.shell).toBeUndefined();
});

it("publishes one machine identity and CLI token across simultaneous fresh processes", async () => {
  const peers = Array.from({ length: 6 }, startPeer);
  await Promise.all(peers.map(peer => peer.ready));
  for (const peer of peers) peer.begin();
  const results = await Promise.all(peers.map(peer => peer.closed));
  const current = createInstallationIdentity(directory, () => { throw new Error("no OS identity"); });
  const signature = createHash("sha256").update(current.getCliToken()).digest("hex");
  for (const result of results) expect(result).toEqual({ status: 0, signature, stdout: "", stderr: "" });
  expect((await readdir(directory)).sort()).toEqual(["auth", "machine-id"]);
  expect(await readdir(join(directory, "auth"))).toEqual(["cli-secret"]);
  if (process.platform !== "win32") {
    for (const file of [join(directory, "machine-id"), join(directory, "auth", "cli-secret")]) {
      const identity = await stat(file);
      expect(identity.mode & 0o777).toBe(0o600);
      expect(identity.nlink).toBe(1);
    }
  }
});
