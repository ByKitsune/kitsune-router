import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function executable(candidate) {
  if (!path.isAbsolute(candidate)) return null;
  try {
    const file = fs.realpathSync(candidate);
    if (!fs.statSync(file).isFile() || (process.platform === "win32" && !/\.exe$/i.test(file))) return null;
    fs.accessSync(file, fs.constants.X_OK);
    return file;
  } catch { return null; }
}

// Passive discovery is shared with the dashboard. Never spawn a shell or
// run the discovered program to determine availability, even for --version.
export function resolveDevinBin() {
  const override = process.env.CLI_DEVIN_BIN?.trim();
  if (override) return executable(override);
  const home = os.homedir();
  const windows = process.platform === "win32";
  const local = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const directories = windows ? [
    path.join(local, "devin", "cli", "bin"), path.join(home, ".local", "bin"),
    path.join(home, "scoop", "shims"), path.join(local, "Programs", "devin"),
  ] : [
    path.join(home, ".local", "share", "devin", "bin"), path.join(home, ".devin", "bin"),
    path.join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin",
  ];
  // A relative or empty PATH entry must not allow a caller's workspace to
  // substitute its own binary after the child changes working directory.
  for (const dir of directories.concat((process.env.PATH || "").split(path.delimiter))) {
    if (!path.isAbsolute(dir)) continue;
    const file = executable(path.join(dir, windows ? "devin.exe" : "devin"));
    if (file) return file;
  }
  return null;
}

// This agent runs on the gateway host. Only the operator can authorize its
// working directory. Never probe a client-supplied path or mine prompt text
// for filesystem authority. A working directory is not a process sandbox.
export function resolveWorkspaceCwd(body, originalBody) {
  const configured = process.env.KITSUNE_ROUTER_DEVIN_WORKSPACE;
  const unavailable = () => new Error("[ProxyFetch] An explicit local ACP workspace is required");
  if (!configured || !path.isAbsolute(configured)) throw unavailable();
  let workspace;
  try {
    workspace = fs.realpathSync(configured);
    if (workspace === path.parse(workspace).root || workspace === fs.realpathSync(os.tmpdir()) ||
        !fs.statSync(workspace).isDirectory()) throw unavailable();
  } catch { throw unavailable(); }
  // Translation can drop provider extensions. Scope conflicts in the source
  // request are still a refusal even if the final Chat body has no cwd.
  for (const source of [body, body?.metadata, originalBody, originalBody?.metadata]) {
    for (const field of ["cwd", "working_directory", "workdir", "workspace"]) {
      const value = source?.[field];
      if (value !== undefined && value !== configured && value !== workspace) {
        throw new Error("[ProxyFetch] The requested workspace does not match the local ACP workspace");
      }
    }
  }
  return workspace;
}
