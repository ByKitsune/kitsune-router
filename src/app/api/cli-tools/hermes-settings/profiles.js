import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { checkDirectory, CliConfigError, configDirectory } from "@/lib/cliTools/configFiles.js";

const home = () => configDirectory("HERMES_HOME", path.join(os.homedir(), ".hermes"));
const namePattern = /^[A-Za-z0-9_-]{1,64}$/;
// Hermes ignores bare directories left by cron or logging. Inspect file types
// only: neither secrets nor the agent's state database are discovery inputs.
const identityFiles = new Set(["config.yaml", ".env", "SOUL.md", "profile.yaml", "auth.json", "state.db"]);

async function isProfile(dir) {
  if (!await checkDirectory(dir)) return false;
  for await (const entry of await fs.opendir(dir)) {
    if (identityFiles.has(entry.name) && entry.isFile()) return true;
  }
  return false;
}

export async function listHermesProfiles() {
  const root = path.join(home(), "profiles");
  const names = [];
  if (await checkDirectory(root)) {
    for await (const entry of await fs.opendir(root)) {
      if (!entry.isDirectory() || entry.name === "default" || !namePattern.test(entry.name)) continue;
      if (await isProfile(path.join(root, entry.name))) names.push(entry.name);
    }
  }
  return ["default", ...names.sort()].map(name => ({ name }));
}

export async function hermesProfile(request, body) {
  const query = request?.url ? new URL(request.url).searchParams : null;
  const names = query?.getAll("profile") ?? [];
  const name = body?.profile === undefined ? (names[0] ?? "default") : body.profile;
  if (typeof name !== "string" || !namePattern.test(name) || names.length > 1 || (names.length && name !== names[0])
      || query?.has("applyToAll") || (body?.applyToAll !== undefined && body.applyToAll !== false)) {
    throw new CliConfigError("Select one valid Hermes profile.", 400);
  }
  const root = home();
  const named = name !== "default";
  const dir = named ? path.join(root, "profiles", name) : root;
  const display = (process.env.HERMES_HOME ? "$HERMES_HOME" : "~/.hermes") + (named ? `/profiles/${name}` : "");
  const installed = await isProfile(dir);
  if (named && !installed) throw new CliConfigError("Hermes profile not found. Reload the profile list.", 404);
  // A new named profile can have only a SOUL.md, so neither file snapshot
  // alone can detect removal or replacement during key selection.
  const identity = named && await fs.lstat(dir);
  async function checkIdentity() {
    if (await isProfile(dir)) {
      const current = await fs.lstat(dir);
      if (current.isDirectory() && current.dev === identity.dev && current.ino === identity.ino) return;
    }
    throw new CliConfigError("The Hermes profile changed. Reload and select the profile again.", 409);
  }
  return {
    configPath: path.join(dir, "config.yaml"), envPath: path.join(dir, ".env"), installed, checkIdentity: named && checkIdentity,
    visible: { profile: name, configPath: `${display}/config.yaml`, envPath: `${display}/.env` },
  };
}
