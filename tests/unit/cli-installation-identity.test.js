import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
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
