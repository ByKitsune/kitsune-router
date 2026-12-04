import { afterEach, describe, expect, it } from "vitest";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const require = createRequire(import.meta.url);
const root = fileURLToPath(new URL("../..", import.meta.url));
const loader = join(root, "src/lib/db/helpers/optionalNativeSqlite.js");
const nodeCommand = process.versions.bun ? (process.platform === "win32" ? "node.exe" : "node") : process.execPath;
const bunCommand = process.versions.bun ? process.execPath : process.platform === "win32" ? "bun.exe" : "bun";
const bunAvailable = spawnSync(bunCommand, ["--version"], { timeout: 3000 }).status === 0;
const directories = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "kitsune-optional-sqlite-"));
  directories.push(directory);
  const isolatedLoader = join(directory, "loader.mjs");
  copyFileSync(loader, isolatedLoader);
  return { directory, isolatedLoader };
}

function evaluate(source, directory, environment = {}, { bun = false, addons = true } = {}) {
  const runtimeArgs = bun ? ["--no-env-file", ...(addons ? [] : ["--no-addons"])] : ["--input-type=module"];
  const result = spawnSync(bun ? bunCommand : nodeCommand, [...runtimeArgs, "--eval", source], {
    cwd: directory,
    encoding: "utf8",
    timeout: 15000,
    env: {
      PATH: process.env.PATH,
      HOME: directory,
      DATA_DIR: join(directory, "data"),
      NODE_PATH: "",
      MODEL_CATALOG_SYNC: "off",
      DISABLE_BACKGROUND_TOKEN_REFRESH: "1",
      KITSUNE_ROUTER_DISABLE_MITM: "1",
      ...environment,
    },
  });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr).toBe(0);
  return result.stdout;
}

const exerciseDatabase = expression => `
  const Database = ${expression};
  const db = new Database(':memory:');
  try {
    db.exec('CREATE TABLE checks(value TEXT)');
    db.prepare('INSERT INTO checks(value) VALUES (?)').run('native runtime works');
    console.log(db.prepare('SELECT value FROM checks').get().value);
  } finally { db.close(); }
`;

function managedRuntime(directory) {
  const runtimeModules = join(directory, "runtime", "node_modules");
  mkdirSync(runtimeModules, { recursive: true });
  // Exercise the actual locked native addon via the CLI's NODE_PATH lookup,
  // rather than substituting a fake driver or installing a second dependency.
  const installed = dirname(require.resolve("better-sqlite3/package.json"));
  symlinkSync(installed, join(runtimeModules, "better-sqlite3"), "junction");
  return runtimeModules;
}

describe("optional native SQLite loading", () => {
  it("keeps source imports usable without the optional package and fails only when loading it", () => {
    const { directory, isolatedLoader } = fixture();
    const stdout = evaluate(`
      import assert from 'node:assert/strict';
      const { loadBetterSqlite } = await import(${JSON.stringify(pathToFileURL(isolatedLoader).href)});
      assert.equal(typeof loadBetterSqlite, 'function');
      assert.throws(loadBetterSqlite, {code: 'MODULE_NOT_FOUND'});
      console.log('optional import remains lazy');
    `, directory);
    expect(stdout).toContain("optional import remains lazy");
  });

  it("loads the real native addon from the managed CLI NODE_PATH in source mode", () => {
    const { directory, isolatedLoader } = fixture();
    const stdout = evaluate(`
      const { loadBetterSqlite } = await import(${JSON.stringify(pathToFileURL(isolatedLoader).href)});
      ${exerciseDatabase("loadBetterSqlite()")}
    `, directory, { NODE_PATH: managedRuntime(directory) });
    expect(stdout).toContain("native runtime works");
  });

  it("compiles without native resolution and preserves actual runtime NODE_PATH loading", async () => {
    const { directory } = fixture();
    const entry = join(directory, "entry.mjs");
    writeFileSync(entry, 'export { loadBetterSqlite } from "./loader.mjs";\n');
    const { webpack } = require("next/dist/compiled/webpack/webpack");
    const output = join(directory, "output");
    const stats = await new Promise((accept, reject) => {
      const compiler = webpack({
        mode: "production", target: "node", entry,
        optimization: { minimize: false },
        output: { path: output, filename: "loader.cjs", library: { type: "commonjs2" } },
      });
      compiler.run((error, result) => compiler.close(closeError => {
        if (error || closeError) reject(error || closeError);
        else accept(result);
      }));
    });
    expect(stats.hasErrors(), stats.toString({ all: false, errors: true })).toBe(false);
    expect(stats.hasWarnings(), stats.toString({ all: false, warnings: true })).toBe(false);
    const bundle = JSON.stringify(pathToFileURL(join(output, "loader.cjs")).href);
    const missing = evaluate(`
      import assert from 'node:assert/strict';
      const {default: {loadBetterSqlite}} = await import(${bundle});
      assert.throws(loadBetterSqlite, {code: 'MODULE_NOT_FOUND'});
      console.log('bundled optional fallback available');
    `, directory);
    expect(missing).toContain("bundled optional fallback available");
    const installed = evaluate(`
      const {default: {loadBetterSqlite}} = await import(${bundle});
      ${exerciseDatabase("loadBetterSqlite()")}
    `, directory, { NODE_PATH: managedRuntime(directory) });
    expect(installed).toContain("native runtime works");
  }, 15000);

  it("uses the real built-in SQLite fallback after a missing optional package", () => {
    const { directory } = fixture();
    const driver = JSON.stringify(pathToFileURL(resolve(root, "src/lib/db/driver.js")).href);
    const stdout = evaluate(`
      import assert from 'node:assert/strict';
      import { registerHooks } from 'node:module';
      registerHooks({resolve(specifier, context, next) {
        if (specifier === 'better-sqlite3') {
          const error = new Error('Optional native addon is not installed');
          error.code = 'MODULE_NOT_FOUND';
          throw error;
        }
        return next(specifier, context);
      }});
      const {getAdapter, closeDb} = await import(${driver});
      try {
        const adapter = await getAdapter();
        assert.equal(adapter.driver, 'node:sqlite');
        adapter.exec('CREATE TABLE fallback_probe(value TEXT)');
        adapter.run('INSERT INTO fallback_probe(value) VALUES (?)', ['fallback database works']);
        assert.equal(adapter.get('SELECT value FROM fallback_probe').value, 'fallback database works');
        console.log('fallback database works');
      } finally { await closeDb(); }
    `, directory);
    expect(stdout).toContain("fallback database works");
  });

  it.skipIf(!bunAvailable)("opens and updates an existing Node database with built-in Bun SQLite regardless of addon availability", () => {
    const { directory } = fixture();
    const driver = JSON.stringify(pathToFileURL(resolve(root, "src/lib/db/driver.js")).href);
    const exercise = (expectedDriver, query) => `
      import assert from 'node:assert/strict';
      const { getAdapter, closeDb } = await import(${driver});
      try {
        const db = await getAdapter();
        assert.equal(db.driver, ${JSON.stringify(expectedDriver)});
        ${query}
      } finally { await closeDb(); }
    `;
    evaluate(exercise("better-sqlite3", `
      db.exec('CREATE TABLE runtime_probe(value TEXT)');
      db.run('INSERT INTO runtime_probe VALUES (?)', ['created on Node']);
    `), directory);
    evaluate(exercise("bun:sqlite", `
      assert.equal(db.get('SELECT value FROM runtime_probe').value, 'created on Node');
      db.run('UPDATE runtime_probe SET value = ?', ['updated on Bun']);
    `), directory, {}, { bun: true });
    evaluate(exercise("bun:sqlite", `
      assert.equal(db.get('SELECT value FROM runtime_probe').value, 'updated on Bun');
      db.run('UPDATE runtime_probe SET value = ?', ['updated by built-in Bun']);
    `), directory, {}, { bun: true, addons: false });
    evaluate(exercise("better-sqlite3", `
      assert.equal(db.get('SELECT value FROM runtime_probe').value, 'updated by built-in Bun');
    `), directory);
  }, 15000);

  it.skipIf(!bunAvailable)("preserves bound writes, nested rollback and concurrent WAL readers with built-in Bun SQLite", () => {
    const { directory } = fixture();
    const driver = JSON.stringify(pathToFileURL(resolve(root, "src/lib/db/driver.js")).href);
    const stdout = evaluate(`
      import assert from 'node:assert/strict';
      import { Database } from 'bun:sqlite';
      import { join } from 'node:path';
      const { getAdapter, closeDb } = await import(${driver});
      try {
        const db = await getAdapter();
        assert.equal(db.driver, 'bun:sqlite');
        assert.equal(db.get('PRAGMA journal_mode').journal_mode, 'wal');
        assert.equal(db.get('PRAGMA busy_timeout').timeout, 5000);
        db.exec('CREATE TABLE native_probe(id INTEGER PRIMARY KEY, value TEXT)');
        const insert = 'INSERT INTO native_probe(value) VALUES (?)';
        assert.equal(db.get('SELECT value FROM native_probe WHERE id = ?', [1]), undefined);
        assert.throws(() => db.run(insert), /too few parameter/i);
        assert.deepEqual(db.run(insert, ['first']), {changes: 1, lastInsertRowid: 1});
        const concurrent = new Database(join(process.env.DATA_DIR, 'db', 'data.sqlite'), { readonly: true });
        const values = 'SELECT value FROM native_probe ORDER BY id';
        try {
          concurrent.exec('BEGIN');
          assert.deepEqual(concurrent.query(values).values(), [['first']]);
          db.transaction(() => {
            db.run(insert, ['second']);
            assert.throws(() => db.transaction(() => {
              db.run(insert, ['rolled back']);
              return Promise.resolve();
            }), /cannot return a promise/i);
          });
          db.checkpoint();
          assert.deepEqual(concurrent.query(values).values(), [['first']]);
          concurrent.exec('COMMIT');
          assert.deepEqual(concurrent.query(values).values(), [['first'], ['second']]);
        } finally { concurrent.close(); }
        console.log('native Bun SQLite contract verified');
      } finally { await closeDb(); }
    `, directory, {}, { bun: true, addons: false });
    expect(stdout).toContain("native Bun SQLite contract verified");
  }, 15000);

  it.skipIf(!bunAvailable)("opens existing client databases read-only on Bun with addons disabled", () => {
    const { directory } = fixture();
    const reader = JSON.stringify(pathToFileURL(resolve(root, "src/lib/db/helpers/readOnlySqlite.js")).href);
    const stdout = evaluate(`
      import assert from 'node:assert/strict';
      import { Database } from 'bun:sqlite';
      import { existsSync } from 'node:fs';
      const { openReadOnlySqlite } = await import(${reader});
      const writer = new Database('client.sqlite');
      writer.exec("CREATE TABLE fixture(value TEXT); INSERT INTO fixture VALUES ('existing');");
      writer.close();
      await assert.rejects(openReadOnlySqlite('missing.sqlite'));
      assert.equal(existsSync('missing.sqlite'), false);
      const db = await openReadOnlySqlite('client.sqlite');
      try {
        assert.equal(db.prepare('SELECT value FROM fixture').get().value, 'existing');
        assert.throws(() => db.exec("UPDATE fixture SET value = 'unsupported'"), /readonly/);
      } finally { db.close(); }
      assert.equal(existsSync('client.sqlite.native-owners'), false);
      console.log('read-only Bun client database verified');
    `, directory, { NODE_PATH: managedRuntime(directory) }, { bun: true, addons: false });
    expect(stdout).toContain("read-only Bun client database verified");
  }, 15000);

  it.skipIf(!bunAvailable || process.platform === "win32")("requires a native WAL recovery before opening with SQL.js", () => {
    const { directory } = fixture();
    const file = join(directory, "recovery.sqlite");
    const writer = spawnSync(bunCommand, ["--no-env-file", "--eval", `
      import { Database } from 'bun:sqlite';
      const db = new Database(${JSON.stringify(file)});
      db.exec("CREATE TABLE ledger(value TEXT); INSERT INTO ledger VALUES ('checkpointed'); PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
      db.exec("INSERT INTO ledger VALUES ('committed in the WAL')");
      process.kill(process.pid, 'SIGKILL');
    `], { cwd: directory, timeout: 5000 });
    expect(writer.error).toBeUndefined();
    expect(writer.signal).toBe("SIGKILL");

    const sqljs = JSON.stringify(pathToFileURL(resolve(root, "src/lib/db/adapters/sqljsAdapter.js")).href);
    const stdout = evaluate(`
      import assert from 'node:assert/strict';
      import { existsSync, readFileSync } from 'node:fs';
      import { Database } from 'bun:sqlite';
      const { createSqlJsAdapter } = await import(${sqljs});
      const filename = ${JSON.stringify(file)};
      const main = readFileSync(filename);
      const wal = readFileSync(filename + '-wal');
      assert(wal.length > 0);
      await assert.rejects(createSqlJsAdapter(filename), { code: 'SQLJS_WAL_RECOVERY_REQUIRED' });
      assert(!existsSync(filename + '.sqljs-owner'));
      assert.deepEqual(readFileSync(filename), main);
      assert.deepEqual(readFileSync(filename + '-wal'), wal);
      const native = new Database(filename);
      const sql = 'SELECT value FROM ledger ORDER BY rowid';
      const expected = [{ value: 'checkpointed' }, { value: 'committed in the WAL' }];
      try { assert.deepEqual(native.query(sql).all(), expected); }
      finally { native.close(); }
      const fallback = await createSqlJsAdapter(filename);
      try { assert.deepEqual(fallback.all(sql), expected); }
      finally { fallback.close(); }
      console.log('native WAL recovered before SQL.js fallback');
    `, directory, {}, { bun: true, addons: false });
    expect(stdout).toContain("native WAL recovered before SQL.js fallback");
  }, 15000);
});
