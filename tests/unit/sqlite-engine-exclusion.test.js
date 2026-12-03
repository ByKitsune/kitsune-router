import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openManagedNativeDatabase } from "../../src/lib/db/helpers/engineOwnership.js";

const driverUrl = new URL("../../src/lib/db/driver.js", import.meta.url).href;
const node = process.versions.bun ? "node" : process.execPath;
const bun = process.versions.bun ? process.execPath : "bun";
const bunAvailable = spawnSync(bun, ["--version"], { timeout: 3000 }).status === 0;
const children = new Map();
let directory;
let dataFile;

beforeEach(() => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), "kitsune-sqlite-engine-"));
  dataFile = path.join(directory, "db", "data.sqlite");
});

afterEach(async () => {
  for (const child of children.keys()) child.kill("SIGKILL");
  await Promise.all(children.values());
  fs.rmSync(directory, { recursive: true, force: true });
});

function owners() {
  try { return fs.readdirSync(`${dataFile}.native-owners`); }
  catch (error) { if (error.code === "ENOENT") return []; throw error; }
}

function options(dataDir = directory) {
  return { cwd: directory, env: {
    PATH: process.env.PATH, HOME: directory, DATA_DIR: dataDir,
    KITSUNE_ROUTER_SQLJS_SINGLE_PROCESS: "true", MODEL_CATALOG_SYNC: "off",
    DISABLE_BACKGROUND_TOKEN_REFRESH: "1", KITSUNE_ROUTER_DISABLE_MITM: "1",
  } };
}

function source(engine, action, gate = "") {
  return `
    import assert from "node:assert/strict";
    import fs from "node:fs";
    import path from "node:path";
    import { once } from "node:events";
    import { registerHooks } from "node:module";
    const engine = ${JSON.stringify(engine)};
    registerHooks({ resolve(specifier, context, next) {
      if (specifier === "better-sqlite3" && engine !== "better-sqlite3" || specifier === "node:sqlite" && engine === "sql.js") {
        throw Object.assign(new Error("driver intentionally unavailable in fixture"), { code: "MODULE_NOT_FOUND" });
      }
      return next(specifier, context);
    } });
    const file = path.join(process.env.DATA_DIR, "db", "data.sqlite");
    const gate = ${JSON.stringify(gate)};
    function pause() {
      fs.writeSync(1, "GATE_READY\\n");
      const signal = path.join(process.env.DATA_DIR, gate);
      const deadline = Date.now() + 10000;
      const word = new Int32Array(new SharedArrayBuffer(4));
      while (!fs.existsSync(signal)) {
        if (Date.now() > deadline) throw new Error("fixture did not release " + gate);
        Atomics.wait(word, 0, 0, 5);
      }
    }
    if (gate.startsWith("native-")) {
      const create = fs.mkdtempSync;
      fs.mkdtempSync = (prefix, ...args) => {
        const matches = prefix === file + ".native-owners" + path.sep + "handle-";
        if (matches && gate === "native-before") pause();
        const result = create(prefix, ...args);
        if (matches && gate === "native-after") pause();
        return result;
      };
    } else if (gate === "sqljs-after") {
      const create = fs.mkdirSync;
      fs.mkdirSync = (directory, ...args) => {
        const result = create(directory, ...args);
        if (directory === file + ".sqljs-owner") pause();
        return result;
      };
    }
    const { getAdapter, closeDb } = await import(${JSON.stringify(driverUrl)});
    ${action}
  `;
}

function run(engine, action, dataDir = directory) {
  const result = spawnSync(node, ["--input-type=module", "--eval", source(engine, action)], {
    ...options(dataDir), encoding: "utf8", timeout: 10000,
  });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

function hold(engine, action, gate = "") {
  const child = spawn(node, ["--input-type=module", "--eval", source(engine, action, gate)], options());
  let stdout = "", stderr = "";
  child.stdout.setEncoding("utf8").on("data", text => { stdout += text; });
  child.stderr.setEncoding("utf8").on("data", text => { stderr += text; });
  child.on("error", error => { stderr += error.message; });
  const exit = new Promise(resolve => child.once("close", (code, signal) => {
    children.delete(child);
    resolve({ code, signal, stderr });
  }));
  children.set(child, exit);
  async function waitFor(token) {
    const deadline = Date.now() + 5000;
    while (!stdout.includes(token)) {
      if (child.exitCode != null || child.signalCode != null || Date.now() > deadline) {
        throw new Error(`SQLite fixture did not emit ${token}: ${stdout} ${stderr}`);
      }
      await new Promise(resolve => setTimeout(resolve, 5));
    }
  }
  return { child, exit, waitFor, resume: () => fs.writeFileSync(path.join(directory, gate), "continue"), async close() {
    child.stdin.end();
    const result = await exit;
    expect(result.code, result.stderr).toBe(0);
  } };
}

const active = `
  const adapter = await getAdapter();
  assert.equal(adapter.driver, engine);
  fs.writeSync(1, "HANDLE_READY\\n");
  process.stdin.resume();
  await once(process.stdin, "end");
  await closeDb();
`;
const refusal = code => `await assert.rejects(getAdapter(), { code: ${JSON.stringify(code)} });`;

describe("file-backed SQLite engine ownership", () => {
  it("leaves a relocation-locked destination uncreated after the launcher check", () => {
    const target = path.join(directory, "pending-target");
    run("node:sqlite", `
      fs.writeFileSync(process.env.DATA_DIR + ".migration.lock", "fixture relocation");
      ${refusal("SQLITE_RELOCATION_BLOCKED")}
      assert.equal(fs.existsSync(process.env.DATA_DIR), false);
    `, target);
    expect(fs.existsSync(target)).toBe(false);
  });

  it.each([".kitsune-router-migration.lock", ".kitsune-router-migration-incomplete"])("rejects a late startup with %s before preparing directories", marker => {
    run("node:sqlite", `
      fs.writeFileSync(path.join(process.env.DATA_DIR, ${JSON.stringify(marker)}), "fixture relocation");
      ${refusal("SQLITE_RELOCATION_BLOCKED")}
      assert.equal(fs.existsSync(path.dirname(file)), false);
    `);
  });

  it.each([["better-sqlite3", "native-after"], ["sql.js", "sqljs-after"]])("blocks %s if relocation starts after engine ownership is reserved", async (engine, gate) => {
    const pending = hold(engine, refusal("SQLITE_RELOCATION_BLOCKED"), gate);
    await pending.waitFor("GATE_READY");
    expect(fs.existsSync(dataFile)).toBe(false);
    if (engine === "sql.js") expect(fs.existsSync(`${dataFile}.sqljs-owner`)).toBe(true);
    else expect(owners()).toHaveLength(1);
    const marker = path.join(directory, ".kitsune-router-migration.lock");
    fs.writeFileSync(marker, "fixture relocation");
    pending.resume();
    await pending.close();
    expect(fs.readFileSync(marker, "utf8")).toBe("fixture relocation");
    expect(fs.existsSync(dataFile)).toBe(false);
    expect(fs.existsSync(`${dataFile}.sqljs-owner`)).toBe(false);
    expect(owners()).toEqual([]);
    fs.unlinkSync(marker);
    run(engine, `const adapter = await getAdapter(); assert.equal(adapter.driver, engine); await closeDb();`);
  }, 15000);

  it("retains independent native reservations and blocks fallback with a fully checkpointed open database", async () => {
    const native = hold("node:sqlite", `
      const adapter = await getAdapter();
      assert.equal(adapter.driver, engine);
      adapter.exec("CREATE TABLE owner_probe(value TEXT); INSERT INTO owner_probe VALUES ('native commit');");
      adapter.raw.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      assert.equal(fs.statSync(file + "-wal").size, 0);
      fs.writeSync(1, "HANDLE_READY\\n");
      process.stdin.resume();
      await once(process.stdin, "end");
      await closeDb();
    `);
    await native.waitFor("HANDLE_READY");
    const initial = fs.statSync(dataFile);
    const snapshot = fs.readFileSync(dataFile);
    expect(owners()).toHaveLength(1);
    run("sql.js", refusal("SQLJS_NATIVE_OWNER"));
    expect(fs.existsSync(`${dataFile}.sqljs-owner`)).toBe(false);
    expect(fs.statSync(dataFile).ino).toBe(initial.ino);
    expect(fs.readFileSync(dataFile)).toEqual(snapshot);

    const peer = hold("better-sqlite3", active);
    await peer.waitFor("HANDLE_READY");
    expect(owners()).toHaveLength(2);
    await native.close();
    expect(owners()).toHaveLength(1);
    run("sql.js", refusal("SQLJS_NATIVE_OWNER"));
    await peer.close();
    expect(owners()).toEqual([]);
    run("sql.js", `
      const adapter = await getAdapter();
      assert.equal(adapter.driver, engine);
      assert.equal(adapter.get("SELECT value FROM owner_probe").value, "native commit");
      await closeDb();
    `);
    expect(fs.existsSync(`${dataFile}.sqljs-owner`)).toBe(false);
  }, 15000);

  it("refuses SQL.js while native has reserved but has yet to open the main file", async () => {
    const native = hold("node:sqlite", active, "native-after");
    await native.waitFor("GATE_READY");
    expect(owners()).toHaveLength(1);
    expect(fs.existsSync(dataFile)).toBe(false);
    run("sql.js", refusal("SQLJS_NATIVE_OWNER"));
    expect(fs.existsSync(dataFile)).toBe(false);
    expect(fs.existsSync(`${dataFile}.sqljs-owner`)).toBe(false);
    native.resume();
    await native.waitFor("HANDLE_READY");
    await native.close();
    expect(owners()).toEqual([]);
  }, 15000);

  it("refuses native after its early probe if SQL.js claimed ownership during startup", async () => {
    const native = hold("node:sqlite", refusal("SQLJS_EXCLUSIVE_OWNER"), "native-before");
    await native.waitFor("GATE_READY");
    const sqljs = hold("sql.js", active, "sqljs-after");
    await sqljs.waitFor("GATE_READY");
    expect(fs.existsSync(`${dataFile}.sqljs-owner`)).toBe(true);
    expect(fs.existsSync(dataFile)).toBe(false);
    native.resume();
    await native.close();
    expect(owners()).toEqual([]);
    expect(fs.existsSync(dataFile)).toBe(false);
    sqljs.resume();
    await sqljs.waitFor("HANDLE_READY");
    run("node:sqlite", refusal("SQLJS_EXCLUSIVE_OWNER"));
    await sqljs.close();
    expect(fs.existsSync(`${dataFile}.sqljs-owner`)).toBe(false);
    run("node:sqlite", `const adapter = await getAdapter(); assert.equal(adapter.driver, engine);`);
    expect(owners()).toEqual([]);
  }, 15000);

  it.skipIf(process.platform === "win32")("keeps a killed native handle reservation for operator recovery", async () => {
    const native = hold("node:sqlite", active);
    await native.waitFor("HANDLE_READY");
    native.child.kill("SIGKILL");
    expect((await native.exit).signal).toBe("SIGKILL");
    const stale = owners();
    expect(stale).toHaveLength(1);
    run("sql.js", refusal("SQLJS_NATIVE_OWNER"));
    run("node:sqlite", `const adapter = await getAdapter(); assert.equal(adapter.driver, engine); await closeDb();`);
    expect(owners()).toEqual(stale);
  }, 15000);

  it("retains the reservation after a failed raw close and releases it after a confirmed close", () => {
    fs.mkdirSync(path.dirname(dataFile));
    let blocked = true;
    const connection = openManagedNativeDatabase(dataFile, {
      open: () => ({}), initialize() {}, closeDatabase() { if (blocked) throw new Error("close failed"); },
    });
    expect(owners()).toHaveLength(1);
    expect(() => connection.close()).toThrow(expect.objectContaining({ code: "SQLITE_OWNERSHIP_UNAVAILABLE" }));
    expect(owners()).toHaveLength(1);
    blocked = false;
    connection.close();
    connection.close();
    expect(owners()).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("fails closed on a symbolic-link ownership directory without touching the database", () => {
    fs.mkdirSync(path.dirname(dataFile));
    const external = path.join(directory, "external");
    fs.mkdirSync(external, { mode: 0o700 });
    fs.symlinkSync(external, `${dataFile}.native-owners`, "dir");
    run("node:sqlite", refusal("SQLITE_OWNERSHIP_UNAVAILABLE"));
    run("sql.js", refusal("SQLITE_OWNERSHIP_UNAVAILABLE"));
    expect(fs.existsSync(dataFile)).toBe(false);
    expect(fs.existsSync(`${dataFile}.sqljs-owner`)).toBe(false);
    expect(fs.readdirSync(external)).toEqual([]);
  });

  it.skipIf(process.platform === "win32")("treats a dangling SQL.js marker as occupied", () => {
    fs.mkdirSync(path.dirname(dataFile));
    fs.symlinkSync(path.join(directory, "missing"), `${dataFile}.sqljs-owner`, "dir");
    run("node:sqlite", refusal("SQLJS_EXCLUSIVE_OWNER"));
    run("sql.js", refusal("SQLJS_EXCLUSIVE_OWNER"));
    expect(fs.existsSync(dataFile)).toBe(false);
    expect(fs.lstatSync(`${dataFile}.sqljs-owner`).isSymbolicLink()).toBe(true);
    expect(owners()).toEqual([]);
  });

  it.each(["node:sqlite", "better-sqlite3"])("keeps %s checkpoints and shutdown responsive with a pinned WAL reader", async engine => {
    run(engine, `
      const adapter = await getAdapter();
      adapter.exec("CREATE TABLE pinned_probe(value TEXT); INSERT INTO pinned_probe VALUES ('original');");
      await closeDb();
    `);
    const reader = hold("node:sqlite", `
      const { DatabaseSync } = await import("node:sqlite");
      const db = new DatabaseSync(file, { readOnly: true });
      db.exec("BEGIN");
      const read = db.prepare("SELECT value FROM pinned_probe");
      assert.deepEqual(read.all().map(row => row.value), ["original"]);
      fs.writeSync(1, "HANDLE_READY\\n");
      process.stdin.resume();
      await once(process.stdin, "end");
      assert.deepEqual(read.all().map(row => row.value), ["original"]);
      db.close();
    `);
    await reader.waitFor("HANDLE_READY");
    run(engine, `
      const adapter = await getAdapter();
      adapter.run("INSERT INTO pinned_probe VALUES (?)", ["new commit"]);
      const start = performance.now();
      adapter.checkpoint();
      await closeDb();
      assert(performance.now() - start < 3000, "checkpoint or shutdown waited on a pinned reader");
    `);
    await reader.close();
  }, 15000);

  it.skipIf(!bunAvailable)("retries only Bun startup contention under the same reservation", () => {
    const adapterUrl = new URL("../../src/lib/db/adapters/bunSqliteAdapter.js", import.meta.url).href;
    const result = spawnSync(bun, ["--no-env-file", "--eval", `
      import assert from "node:assert/strict";
      import fs from "node:fs";
      import { Database } from "bun:sqlite";
      import { createBunSqliteAdapter } from ${JSON.stringify(adapterUrl)};
      const dbFile = ${JSON.stringify(dataFile)};
      const ownerDir = dbFile + ".native-owners";
      fs.mkdirSync(${JSON.stringify(path.dirname(dataFile))});
      const exec = Database.prototype.exec;
      let preparations = 0;
      let failCode = "SQLITE_BUSY";
      const attempts = [];
      Database.prototype.exec = function (sql, ...params) {
        if (sql.includes("PRAGMA journal_mode = WAL")) {
          attempts.push(fs.readdirSync(ownerDir));
          if (failCode === "SQLITE_IOERR" || attempts.length < 3) throw Object.assign(new Error("fixture startup error"), { code: failCode });
        }
        return exec.call(this, sql, ...params);
      };
      const adapter = await createBunSqliteAdapter(dbFile, { prepareFile() { preparations++; } });
      assert.equal(attempts.length, 3);
      assert.equal(preparations, 1);
      assert.equal(attempts[0].length, 1);
      assert(attempts.every(owners => owners[0] === attempts[0][0]));
      assert.equal(adapter.get("PRAGMA journal_mode").journal_mode, "wal");
      adapter.close();
      assert.deepEqual(fs.readdirSync(ownerDir), []);
      failCode = "SQLITE_IOERR";
      await assert.rejects(createBunSqliteAdapter(dbFile), { code: failCode });
      assert.equal(attempts.length, 4);
      assert.deepEqual(fs.readdirSync(ownerDir), []);
    `], { ...options(), encoding: "utf8", timeout: 12000 });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stderr).toBe(0);
  });
});
