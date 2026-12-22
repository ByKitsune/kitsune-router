#!/usr/bin/env bun
import { delimiter, isAbsolute, join } from "node:path";
import { statSync } from "node:fs";

const help = `Kitsune Router • Bun source CLI
  bun run router providers [id] | routes [path] | matrix | releases
  bun run router plan [--database FILE] [INPUT.json|-] | retry [INPUT.json|-]
  bun run router inspect FILE | copy-snapshot FILE TARGET | project-usage FILE [--limit N]
  bun run router agent antigravity|gemini-cli
  bun run router serve [--listen 127.0.0.1:20128] [--worker PATH/custom-server.js] [--bun PATH]
  bun run router serve [--listen 127.0.0.1:20128] --native PROFILE.json [--usage-db FILE]
  bun run router serve [--listen 127.0.0.1:20128] --backend 127.0.0.1:PORT

Serve runs the built dashboard and API. --native selects the isolated Bun API
with a disposable private database. Use a stopped database for offline tools.
`;

async function agent(name) {
  const command = name === "antigravity" ? "agy" : name === "gemini-cli" ? "gemini" : null;
  if (!command) throw new Error("Choose antigravity or gemini-cli");
  if (![process.stdin, process.stdout, process.stderr].every(stream => stream.isTTY)) {
    throw new Error("The official CLI requires an interactive terminal");
  }
  const allowed = "HOME USER LOGNAME PATH SHELL TERM COLORTERM LANG LC_ALL LC_CTYPE TMPDIR TMP TEMP DISPLAY WAYLAND_DISPLAY XDG_RUNTIME_DIR XDG_CONFIG_HOME XDG_DATA_HOME XDG_STATE_HOME XDG_CACHE_HOME USERPROFILE APPDATA LOCALAPPDATA HOMEDRIVE HOMEPATH SYSTEMROOT WINDIR PATHEXT".split(" ");
  const env = Object.fromEntries(allowed.filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
  const windows = process.platform === "win32";
  for (const folder of (env.PATH ?? "").split(delimiter)) {
    if (!isAbsolute(folder) || folder.split(/[\\/]/).includes("node_modules")) continue;
    const file = join(folder, windows ? command + ".exe" : command);
    const stat = statSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || (!windows && !(stat.mode & 0o111))) continue;
    const child = Bun.spawn([file], { env, stdio: ["inherit", "inherit", "inherit"] });
    process.exitCode = await child.exited;
    return;
  }
  throw new Error("Install the official CLI and add its executable to PATH");
}

async function main([command, ...args]) {
  if (!command || command === "--help" || command === "-h") { process.stdout.write(help); return; }
  if (command === "serve") return (await import("./lib/native-server.mjs")).serve(args);
  if (command === "agent" && args.length === 1) return agent(args[0]);
  if (command === "providers" && args.length <= 1) return (await import("./lib/catalog-commands.mjs")).providers(args[0]);
  if (command === "routes" && args.length <= 1) return (await import("./lib/route-table.mjs")).describeRoutes(args[0]);
  if (command === "matrix" && !args.length) return (await import("./lib/catalog-commands.mjs")).matrix();
  if (command === "releases" && !args.length) {
    const observed = await Bun.file(new URL("../docs/audit/2026-12-22-releases.json", import.meta.url)).json();
    return { ...observed, client_references: await Bun.file(new URL("../open-sse/config/clientReleases.json", import.meta.url)).json() };
  }
  if (["plan", "retry"].includes(command)) return (await import("./lib/plan-commands.mjs")).planCommand(command, args);
  if (["inspect", "copy-snapshot", "project-usage"].includes(command)) {
    return (await import("./lib/db-commands.mjs")).databaseCommand(command, args);
  }
  throw new Error("Unknown command or invalid arguments. See bun run router --help");
}

try {
  const result = await main(process.argv.slice(2));
  if (result !== undefined) console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
