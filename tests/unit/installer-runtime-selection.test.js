import { afterEach, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const installSh = path.join(root, "install.sh");
const hasBash = spawnSync("bash", ["--version"], { stdio: "ignore" }).status === 0;
const sandboxes = [];

afterEach(() => {
  for (const dir of sandboxes.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

const CLI_STUB = `
if (process.argv.includes("--check-install")) {
  if (process.env.FAKE_RUNTIME_READY !== "true") process.exit(1);
} else {
  console.log("1.1.2");
}
`;

function fakeBunScript() {
  return `#!/usr/bin/env bash
echo "bun:$*" >> "$FAKE_LOG"
if [ "$1" = "--no-env-file" ]; then exec "$REAL_BUN" "$@"; fi
if [ "$1" = "--bun" ]; then shift; fi
case "$1" in
  --version)
    [ "$FAKE_BUN_WORKS" = "true" ] || exit 1
    printf '%s\\n' "$FAKE_BUN_VERSION";;
  pm)
    if [ "$2 $3" = "-g bin" ]; then printf '%s\\n' "$FAKE_GLOBAL_BIN"; exit 0; fi
    if [ "$2 $3" = "-g ls" ]; then printf '%s node_modules (1 installed)\\n' "$FAKE_GLOBAL_DIR"; exit 0; fi
    exit 1;;
  add)
    [ "$FAKE_BUN_ADD_WORKS" = "true" ] || exit 1
    mkdir -p "$FAKE_GLOBAL_DIR/node_modules/@bykitsune/router" "$FAKE_GLOBAL_BIN"
    cp "$FAKE_CLI_STUB" "$FAKE_GLOBAL_DIR/node_modules/@bykitsune/router/cli.js"
    printf '#!/bin/sh\\nexec placeholder "$@"\\n' > "$FAKE_GLOBAL_BIN/kitsune-router"
    chmod +x "$FAKE_GLOBAL_BIN/kitsune-router";;
  install)
    [ "$FAKE_BUN_INSTALL_WORKS" = "true" ] || exit 1
    mkdir -p node_modules/.fake-installed; echo installed > node_modules/.fake-installed/marker;;
  run)
    if [ "$2" = "build" ]; then
      [ "$FAKE_BUILD_WORKS" = "true" ] || exit 1
      mkdir -p .next/standalone/cli/hooks .next/standalone/.next
      printf 'server' > .next/standalone/server.js
      printf 'build-id' > .next/standalone/.next/BUILD_ID
      printf 'x' > .next/standalone/custom-server.js
      printf 'x' > .next/standalone/shutdown-lifecycle.cjs
      printf 'x' > .next/standalone/cli/hooks/dataDirectory.js
      exit 0
    fi
    exit 1;;
  *) exit 1;;
esac
`;
}

function writeExecutable(file, contents) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents, { mode: 0o755 });
}

function setupSandbox({ omitBun = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kitsune-installer-"));
  sandboxes.push(dir);
  const home = path.join(dir, "home");
  const bin = path.join(dir, "bin");
  const globalDir = path.join(dir, "global");
  const globalBin = path.join(globalDir, "bin");
  const log = path.join(dir, "calls.log");
  const cliStub = path.join(dir, "cli-stub.js");
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(cliStub, CLI_STUB);
  fs.writeFileSync(log, "");
  const fakeBun = path.join(bin, "bun");
  const fakeBunSource = path.join(dir, "fake-bun-source");
  writeExecutable(fakeBunSource, fakeBunScript());
  if (!omitBun) writeExecutable(fakeBun, fakeBunScript());
  writeExecutable(path.join(bin, "npm"), `#!/usr/bin/env bash\necho "npm:$*" >> "$FAKE_LOG"\nexit 99\n`);
  writeExecutable(path.join(bin, "id"), `#!/usr/bin/env bash\nif [ "$1" = "-u" ]; then echo 1000; else echo fake-id; fi\n`);
  writeExecutable(path.join(bin, "curl"), `#!/usr/bin/env bash
echo "curl:$*" >> "$FAKE_LOG"
case "$2" in
  *bun.com/install*)
    if [ "$FAKE_BUN_INSTALLER_WORKS" = "true" ]; then
      printf '#!/usr/bin/env bash\\nmkdir -p "$HOME/.bun/bin"\\ncp "%s" "$HOME/.bun/bin/bun"\\nchmod +x "$HOME/.bun/bin/bun"\\n' "$FAKE_BUN_SOURCE"
    fi
    exit 0;;
esac
exit 0
`);
  return { dir, home, bin, globalDir, globalBin, log, cliStub, fakeBun, fakeBunSource };
}

function runInstaller(setup, { args = [], env: extraEnv = {} } = {}) {
  const env = {
    HOME: setup.home,
    PATH: `${setup.bin}:/usr/bin:/bin`,
    FAKE_LOG: setup.log,
    REAL_BUN: process.execPath,
    FAKE_BUN_SOURCE: setup.fakeBunSource,
    FAKE_CLI_STUB: setup.cliStub,
    FAKE_GLOBAL_DIR: setup.globalDir,
    FAKE_GLOBAL_BIN: setup.globalBin,
    FAKE_BUN_WORKS: "true",
    FAKE_BUN_VERSION: "1.4.5",
    FAKE_BUN_ADD_WORKS: "true",
    FAKE_BUN_INSTALL_WORKS: "true",
    FAKE_BUN_INSTALLER_WORKS: "true",
    FAKE_BUILD_WORKS: "true",
    FAKE_RUNTIME_READY: "true",
    ...extraEnv,
  };
  const result = spawnSync("bash", [installSh, ...args], { encoding: "utf8", timeout: 30000, env });
  return { result, output: `${result.stdout || ""}${result.stderr || ""}`, log: fs.readFileSync(setup.log, "utf8") };
}

function seedSourceCheckout(setup) {
  const origin = path.join(setup.dir, "origin.git");
  const seed = path.join(setup.dir, "seed");
  const installDir = path.join(setup.dir, "source-app");
  fs.mkdirSync(path.join(seed, "cli"), { recursive: true });
  fs.writeFileSync(path.join(seed, "package.json"), JSON.stringify({ name: "kitsune-router-app", version: "1.1.2" }));
  fs.writeFileSync(path.join(seed, "cli", "cli.js"), CLI_STUB);
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" });
  git(seed, "init", "--quiet", "-b", "master");
  git(seed, "add", ".");
  git(seed, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--quiet", "-m", "fixture");
  git(setup.dir, "clone", "--quiet", "--bare", seed, origin);
  git(setup.dir, "clone", "--quiet", origin, installDir);
  return installDir;
}

describe.skipIf(!hasBash)("installer runtime selection (pure Bun)", () => {
  it("pins an absolute Bash executable before replacing PATH with the hermetic fixture", () => {
    expect(path.isAbsolute(installSh)).toBe(true);
    const setup = setupSandbox();
    expect(runInstaller(setup, { args: ["--help"] }).result.status).toBe(0);
  });

  it("installs the global CLI through Bun when a supported Bun is present", () => {
    const setup = setupSandbox();
    const { result, output, log } = runInstaller(setup);
    expect(result.status, output).toBe(0);
    expect(log).toContain("bun:add -g @bykitsune/router");
    expect(log).not.toContain("npm:");
    expect(fs.existsSync(path.join(setup.home, ".local", "bin", "kitsune-router"))).toBe(true);
    expect(output).toContain("successfully installed");
    const guide = globalThis.Bun.stripANSI(result.stdout).split("Get Started with Kitsune Router:").at(-1);
    const commands = guide.split("\n").map(line => line.split("#", 1)[0].trim())
      .filter(line => line.startsWith("kitsune-router "));
    expect(commands).toContain("kitsune-router --host 127.0.0.1 --port 20128");
    expect(guide).toContain("http://127.0.0.1:20128/api/health");
    // --help validates every operand without launching another gateway.
    for (const command of commands) {
      const parsed = spawnSync(process.execPath, ["--no-env-file", path.join(root, "cli/cli.js"),
        ...command.split(/\s+/).slice(1), "--help"], {
        cwd: setup.home, env: { HOME: setup.home, PATH: process.env.PATH }, encoding: "utf8", timeout: 5000,
      });
      expect(parsed.status, `${command}: ${parsed.stderr}`).toBe(0);
      expect(parsed.stdout).toContain("Usage: kitsune-router");
    }
  });

  it("fails with --skip-deps when Bun is missing, without invoking npm", () => {
    const setup = setupSandbox({ omitBun: true });
    const { result, output, log } = runInstaller(setup, { args: ["--skip-deps"] });
    expect(result.status).toBe(1);
    expect(output).toContain("Bun >=1.4.4 is required");
    expect(log).not.toContain("npm:");
  });

  it("rejects an outdated Bun without falling back to Node", () => {
    const setup = setupSandbox();
    const { result, output, log } = runInstaller(setup, {
      args: ["--skip-deps"], env: { FAKE_BUN_VERSION: "1.4.3" },
    });
    expect(result.status).toBe(1);
    expect(output).toContain("Bun >=1.4.4 is required");
    expect(log).not.toContain("npm:");
  });

  it("installs Bun through the official installer when missing and deps are allowed", () => {
    const setup = setupSandbox({ omitBun: true });
    const { result, output, log } = runInstaller(setup);
    expect(result.status, output).toBe(0);
    expect(log).toContain("curl:");
    expect(log).toContain("bun.com/install");
    expect(log).toContain("bun:add -g @bykitsune/router");
    expect(fs.existsSync(path.join(setup.home, ".bun", "bin", "bun"))).toBe(true);
  });

  it("rejects --runtime node immediately with a migration message", () => {
    const setup = setupSandbox();
    const { result, output, log } = runInstaller(setup, { args: ["--runtime", "node"] });
    expect(result.status).toBe(1);
    expect(output).toContain("Node.js runtime support has been removed");
    expect(log).toBe("");
  });

  it("falls back to a Bun source install when the global install fails", () => {
    const setup = setupSandbox();
    const installDir = seedSourceCheckout(setup);
    const { result, output, log } = runInstaller(setup, {
      args: ["--dir", installDir],
      env: { FAKE_BUN_ADD_WORKS: "false" },
    });
    expect(result.status, output).toBe(0);
    expect(log).toContain("bun:install --frozen-lockfile");
    expect(log).toContain("bun:--bun run build");
    expect(fs.existsSync(path.join(setup.home, ".local", "bin", "kitsune-router"))).toBe(true);
    expect(log).not.toContain("npm:");
  });

  it("preserves --dir, --branch and --no-build handling in source fallback", () => {
    const setup = setupSandbox();
    const installDir = seedSourceCheckout(setup);
    const { result, output, log } = runInstaller(setup, {
      args: ["--dir", installDir, "--branch", "master", "--no-build"],
      env: { FAKE_BUN_ADD_WORKS: "false" },
    });
    expect(result.status, output).toBe(0);
    expect(log).toContain("bun:install --frozen-lockfile");
    expect(log).not.toContain("run build");
    expect(output).toContain("Skipped build (--no-build)");
  });

  it("installs the master JS source branch without touching the published package", () => {
    const setup = setupSandbox();
    const installDir = seedSourceCheckout(setup);
    const { result, output, log } = runInstaller(setup, { args: ["--dir", installDir, "--source"] });
    expect(result.status, output).toBe(0);
    expect(log).not.toContain("bun:add -g");
    expect(log).toContain("bun:install --frozen-lockfile");
    expect(log).toContain("bun:--bun run build");
  });

  it("rejects unknown arguments without any dependency or install operations", () => {
    const setup = setupSandbox();
    const { result, log } = runInstaller(setup, { args: ["--bogus"] });
    expect(result.status).toBe(1);
    expect(log).toBe("");
  });
});
