// The default server runs the same standalone bundle as start:bun. JSON
// profiles use Bun's Fetch-compatible listener and the existing JS handlers.
import { timingSafeEqual } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { lookup, routeTable } from "./route-table.mjs";
import { API_CORS_HEADERS } from "../../src/shared/utils/cors.js";

async function dashboard(port, worker, interpreter) {
  if (worker !== undefined && (!isAbsolute(process.env.DATA_DIR ?? "") || basename(worker) !== "custom-server.js")) {
    throw new Error("Use an absolute private DATA_DIR and a built custom-server.js for --worker");
  }
  const entry = worker ? resolve(worker) : fileURLToPath(new URL("../../.next/standalone/custom-server.js", import.meta.url));
  if (!await Bun.file(entry).exists()) throw new Error("Run bun run build before starting the dashboard");
  const cwd = dirname(entry);
  const preload = join(cwd, "cli/hooks/containerEntrypoint.js");
  if (!await Bun.file(preload).exists() || !await Bun.file(join(cwd, "server.js")).exists()) {
    throw new Error("Incomplete standalone build. Run bun run build");
  }
  const command = interpreter ?? process.env.KITSUNE_BUN ?? process.execPath;
  const executable = Bun.which(command);
  if (!executable) throw new Error("Bun executable not found");
  if (executable !== process.execPath) {
    const check = Bun.spawnSync([executable, "--no-env-file", "-e",
      'import { Database } from "bun:sqlite"; new Database(":memory:").close(); process.exit(Bun.semver.satisfies(Bun.version, ">=1.4.4") ? 0 : 1)'],
    { timeout: 5000, stdout: "ignore", stderr: "ignore" });
    if (check.exitCode !== 0) throw new Error("Bun >=1.4.4 with bun:sqlite is required");
  }
  const child = Bun.spawn([executable, "--no-env-file", "--preload", preload, entry], {
    cwd,
    stdio: ["inherit", "inherit", "inherit"],
    env: { ...process.env, ...(worker ? { KITSUNE_ROUTER_MIGRATION: "skip" } : {}), PORT: String(port), HOSTNAME: "127.0.0.1" },
  });
  for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => child.kill(signal));
  process.exitCode = await child.exited;
}

function matchesKey(headers, key) {
  const authorization = headers.get("authorization");
  const token = authorization ? /^Bearer\s+(\S+)$/i.exec(authorization)?.[1] :
    headers.get("x-api-key") || headers.get("x-goog-api-key");
  if (!token) return false;
  const candidate = Buffer.from(token);
  return candidate.length === key.length && timingSafeEqual(candidate, key);
}

function errorResponse(status, message) {
  return Response.json({ error: { message } }, { status, headers: API_CORS_HEADERS });
}

function modelList(path, ids) {
  if (path === "/api/v1beta/models") {
    return Response.json({ models: ids.map(id => ({ name: "models/" + id })) }, { headers: API_CORS_HEADERS });
  }
  return Response.json({ object: "list", data: ids.map(id => ({ id, object: "model" })) }, { headers: API_CORS_HEADERS });
}

function dispatcher(routes, key, ids) {
  return async request => {
    const url = new URL(request.url);
    let match;
    try { match = lookup(routes, url.pathname); }
    catch { return errorResponse(400, "Invalid URL encoding"); }
    if (!match) return errorResponse(404, "Unknown inference route");
    const { row, params, path } = match;
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: API_CORS_HEADERS });
    if (!matchesKey(request.headers, key)) return errorResponse(401, "Gateway authentication required");
    if (!row.methods.includes(request.method)) return errorResponse(405, "Method not allowed");
    // Discovery in a profile must never probe for additional local services.
    if (path === "/api/v1" || path === "/api/v1/models" || path === "/api/v1beta/models") return modelList(path, ids);
    if (path.startsWith("/api/v1/models/")) return errorResponse(404, "Use /v1/models in profile mode");
    const handlers = await import(pathToFileURL(row.file).href);
    const headers = new Headers();
    for (const name of API_CORS_HEADERS["Access-Control-Allow-Headers"].toLowerCase().split(/,\s*/)) {
      if (name === "authorization" || name.endsWith("api-key")) continue;
      if (request.headers.has(name)) headers.set(name, request.headers.get(name));
    }
    // The gateway credential is consumed locally. Never pass the host,
    // forwarding proofs, cookies, or authentication parameters to a handler.
    url.host = "127.0.0.1";
    url.pathname = path;
    for (const param of [...url.searchParams.keys()]) {
      if (/^(key|api_key|access_token|oauth_token)$/i.test(param)) url.searchParams.delete(param);
    }
    const internal = new Request(url, {
      method: request.method, headers, body: request.body, signal: request.signal, duplex: "half",
    });
    return handlers[request.method](internal, { params: Promise.resolve(params) });
  };
}

async function native(port, profile, usageDb) {
  process.umask(0o077);
  const directory = mkdtempSync(join(tmpdir(), "kitsune-profile-"));
  Object.assign(process.env, {
    DATA_DIR: directory, KITSUNE_ROUTER_MIGRATION: "skip", KITSUNE_ROUTER_DISABLE_MITM: "1",
    KITSUNE_ROUTER_MANAGED_SHUTDOWN: "1", KITSUNE_OFFICIAL_AGENT_ONLY: "1",
    DISABLE_BACKGROUND_TOKEN_REFRESH: "1", MODEL_CATALOG_SYNC: "off", REQUIRE_API_KEY: "false",
  });
  let server, closeLedger;
  try {
    const { installRuntimeLifecycle } = await import("../../src/lib/runtimeLifecycle.js");
    installRuntimeLifecycle();
    const { loadProfiles, profileModels } = await import("./native-profiles.mjs");
    const { gatewayKey } = await loadProfiles(profile);
    if (typeof gatewayKey !== "string" || gatewayKey.length < 16 || /\s/.test(gatewayKey)) {
      throw new Error("A gateway key of at least 16 non-space characters is required");
    }
    if (usageDb) {
      const { installLedger } = await import("./db-commands.mjs");
      closeLedger = installLedger(usageDb, { models: profileModels() });
    }
    const routes = await routeTable({ inferenceOnly: true });
    server = Bun.serve({
      hostname: "127.0.0.1", port, maxRequestBodySize: 32 * 1024 * 1024, idleTimeout: 0,
      fetch: dispatcher(routes, Buffer.from(gatewayKey), profileModels()),
      error() { return errorResponse(500, "Inference failed"); },
    });
    console.log("Kitsune Bun API listening on http://127.0.0.1:" + server.port);
    await new Promise(resolve => {
      process.once("SIGINT", resolve);
      process.once("SIGTERM", resolve);
    });
    const force = setTimeout(() => server.stop(true), 15000);
    try { await server.stop(false); } finally { clearTimeout(force); }
    const { runShutdownHooks } = await import("../../src/lib/shutdownLifecycle.js");
    await runShutdownHooks();
  } finally {
    if (server) await server.stop(true);
    try {
      const { closeDb } = await import("../../src/lib/db/driver.js");
      await closeDb();
    } finally {
      try { closeLedger?.(); } finally { rmSync(directory, { recursive: true, force: true }); }
    }
  }
}

export async function serve(args) {
  const { values } = parseArgs({
    args, strict: true, options: {
      backend: { type: "string" }, worker: { type: "string" }, bun: { type: "string" },
      listen: { type: "string", default: "127.0.0.1:20128" }, native: { type: "string" }, "usage-db": { type: "string" },
    },
  });
  const port = Number(/^127\.0\.0\.1:(\d{1,5})$/.exec(values.listen)?.[1]);
  if (!Number.isInteger(port) || port > 65535 || (!values.native && !values.backend && !port)) {
    throw new Error("Expected --listen 127.0.0.1:PORT");
  }
  if (values["usage-db"] !== undefined && (!values.native || !values["usage-db"])) {
    throw new Error("--usage-db FILE requires --native PROFILE.json");
  }
  if ([values.native, values.worker, values.backend].filter(value => value !== undefined).length > 1
      || (values.bun !== undefined && (values.native !== undefined || values.backend !== undefined))) {
    throw new Error("Select one server mode. --bun only applies to dashboard workers.");
  }
  if (values.backend !== undefined) return (await import("./backend.mjs")).serveBackend(port, values.backend);
  if (values.native === undefined) return dashboard(port, values.worker, values.bun);
  if (!values.native) throw new Error("Missing native profile file");
  await native(port, values.native, values["usage-db"]);
}
