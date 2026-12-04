import { afterEach, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../..", import.meta.url));
const bun = process.versions.bun ? process.execPath : process.platform === "win32" ? "bun.exe" : "bun";
const hasBun = spawnSync(bun, ["--version"], { timeout: 3000 }).status === 0;
const hasPosixProbe = process.platform === "linux" && spawnSync("python3", ["--version"], { timeout: 3000 }).status === 0;
const temporary = [];
afterEach(() => {
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const fixture = String.raw`
  import assert from 'node:assert/strict';
  import { spawnSync } from 'node:child_process';
  import { readFileSync, readdirSync, existsSync, writeFileSync } from 'node:fs';
  import { join } from 'node:path';
  import { ensureDirs, DATA_FILE, LEGACY_FILES, DB_DIR } from './src/lib/db/paths.js';
  import { getAdapter, closeDb } from './src/lib/db/driver.js';
  import { createBunSqliteAdapter } from './src/lib/db/adapters/bunSqliteAdapter.js';
  import { runMigrationOnce } from './src/lib/db/migrate.js';
  import { SCHEMA_VERSION } from './src/lib/db/schema.js';
  import { getAppVersion } from './src/lib/db/version.js';
  import { makeBackupDir, publishBackup } from './src/lib/db/backup.js';

  function child(command, args) {
    const result = spawnSync(command, args, { encoding: 'utf8', timeout: 12000,
      env: { ...process.env, FIXTURE_DB: DATA_FILE } });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }

  function competingWriter(source) {
    child(process.execPath, ['--no-env-file', '--no-addons', '--eval', source]);
  }

  const plan = process.argv[1];
  if (plan === 'upgrades an unstamped legacy SQLite layout') {
    ensureDirs();
    const old = await createBunSqliteAdapter(DATA_FILE);
    old.exec('CREATE TABLE providerConnections (' +
      'id TEXT PRIMARY KEY, provider TEXT NOT NULL, authType TEXT NOT NULL,' +
      'isActive INTEGER DEFAULT 1, data TEXT NOT NULL, createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL);' +
      'CREATE TABLE usageHistory (id INTEGER PRIMARY KEY AUTOINCREMENT, timestamp TEXT NOT NULL, cost REAL);');
    old.run('INSERT INTO providerConnections VALUES (?,?,?,?,?,?,?)',
      ['legacy-account', 'openai', 'apikey', 0, '{"apiKey":"synthetic-retained"}', '2026-12-01', '2026-12-01']);
    old.run('INSERT INTO usageHistory (timestamp,cost) VALUES (?,?)', ['2026-12-01T07:00:00+07:00', 0.125]);
    old.close();

    const current = await getAdapter();
    try {
      assert.equal(current.driver, 'bun:sqlite');
      assert.deepEqual(current.get('SELECT name,isActive,data FROM providerConnections'),
        { name: null, isActive: 0, data: '{"apiKey":"synthetic-retained"}' });
      assert.deepEqual(current.get('SELECT timestamp,sourceTimestamp,cost FROM usageHistory'),
        { timestamp: '2026-12-01T00:00:00.000Z', sourceTimestamp: '2026-12-01T07:00:00+07:00', cost: 0.125 });
      assert(current.all('PRAGMA index_list(providerConnections)').some(row => row.name === 'idx_pc_provider_auth_name'));
      assert.equal(current.get('PRAGMA quick_check').quick_check, 'ok');
    } finally { await closeDb(); }
    const backups = join(DB_DIR, 'backups');
    const [generation] = readdirSync(backups);
    const { Database } = await import('bun:sqlite');
    const restored = new Database(join(backups, generation, 'data.sqlite'), { readonly: true });
    try {
      assert.equal(restored.query('PRAGMA quick_check').get().quick_check, 'ok');
      assert.equal(restored.query('SELECT timestamp FROM usageHistory').get().timestamp, '2026-12-01T07:00:00+07:00');
      assert(!restored.query('PRAGMA table_info(providerConnections)').all().some(column => column.name === 'name'));
      assert.equal(restored.query('SELECT name FROM sqlite_schema WHERE name = ?').get('_meta'), null);
    } finally { restored.close(); }
    const reopened = await getAdapter();
    try {
      assert.equal(reopened.get('SELECT count(*) AS n FROM usageHistory').n, 1);
      assert.deepEqual(readdirSync(backups), [generation]);
    } finally { await closeDb(); }
    process.exit(0);
  }
  if (plan === 'publishes competing backups in the same second') {
    function fixClock() {
      globalThis.Date = class extends Date {
        constructor(...args) { super(...(args.length ? args : ['2026-12-03T08:00:00Z'])); }
      };
    }
    fixClock();
    const ours = publishBackup('same-second', stage => {
      competingWriter('(' + fixClock.toString() + ")(); import { publishBackup } from './src/lib/db/backup.js'; " +
        "import { writeFileSync } from 'node:fs'; import { join } from 'node:path'; " +
        "publishBackup('same-second', secondStage => { const file = join(secondStage, 'db.json'); writeFileSync(file, '{\"peer\":true}'); return [file]; });");
      const member = join(stage, 'db.json');
      writeFileSync(member, '{"owner":true}');
      return [member];
    });
    assert(ours.includes('same-second'));
    const backups = join(DB_DIR, 'backups');
    const values = readdirSync(backups).map(name => {
      const backup = join(backups, name);
      assert(existsSync(join(backup, '.complete.json')));
      return readFileSync(join(backup, 'db.json'), 'utf8');
    });
    assert.deepEqual(values.sort(), ['{"owner":true}', '{"peer":true}']);
    process.exit(0);
  }
  const fresh = plan === 'peer completes fresh install' || plan === 'peer writes unexpected legacy state';
  if (fresh) ensureDirs();
  else { assert.equal((await getAdapter()).driver, 'bun:sqlite'); await closeDb(); }
  const adapter = await createBunSqliteAdapter(DATA_FILE);
  const meta = key => adapter.get('SELECT value FROM _meta WHERE key = ?', [key])?.value;
  try {
    if (plan === 'holds main-file locks while preparing backups') {
      // Linux SQLite's pending byte is 0x40000000. An independent process
      // cannot take an exclusive lock over the 510-byte shared-lock range.
      const check = () => child('python3', ['-c', [
        'import errno, fcntl, os',
        'fd = os.open(os.environ["FIXTURE_DB"], os.O_RDWR)',
        'try:',
        '  fcntl.lockf(fd, fcntl.LOCK_EX | fcntl.LOCK_NB, 510, 0x40000002)',
        '  print("unlocked")',
        'except OSError as error:',
        '  if error.errno not in (errno.EACCES, errno.EAGAIN): raise',
        '  print("locked")',
        'finally:',
        '  os.close(fd)',
      ].join('\n')]);
      adapter.exec('BEGIN');
      try {
        assert.equal(meta('appVersion'), getAppVersion());
        assert.equal(check(), 'locked');
        ensureDirs();
        assert.equal(check(), 'locked');
        makeBackupDir('manual-fixture');
        assert.equal(check(), 'locked');
        publishBackup('automatic-fixture', stage => {
          assert.equal(check(), 'locked');
          const member = join(stage, 'db.json');
          writeFileSync(member, '{}', { mode: 0o600 });
          return [member];
        });
      } finally { adapter.exec('ROLLBACK'); }
    } else {
      const legacy = JSON.stringify({ settings: { fixture: 'legacy' } });
      if (fresh) writeFileSync(LEGACY_FILES.main, legacy, { mode: 0o600 });
      const transaction = adapter.transaction.bind(adapter);
      let interleaved = false;
      adapter.transaction = callback => {
        if (!interleaved) {
          interleaved = true;
          if (plan === 'peer completes fresh install') {
            competingWriter("const {getAdapter, closeDb} = await import('./src/lib/db/driver.js'); await getAdapter(); await closeDb();");
          } else {
            const sql = plan === 'peer advances schema' ?
              "UPDATE _meta SET value = '" + String(SCHEMA_VERSION + 1) + "' WHERE key = 'backupSchemaVersion'; " : '';
            const commit = plan === 'peer writes unexpected legacy state' ?
              "CREATE TABLE peer_state(value TEXT); INSERT INTO peer_state VALUES ('committed');" :
              sql + "UPDATE _meta SET value = '99.0.0' WHERE key = 'appVersion';";
            competingWriter("import { Database } from 'bun:sqlite'; const db = new Database(process.env.FIXTURE_DB); " +
              "db.exec('PRAGMA busy_timeout = 5000'); db.transaction(() => db.exec(" + JSON.stringify(commit) + ")).immediate(); db.close();");
          }
        }
        return transaction(callback);
      };
      if (plan === 'peer advances schema') {
        await assert.rejects(runMigrationOnce(adapter), { code: 'DB_SCHEMA_TOO_NEW' });
        assert.equal(meta('backupSchemaVersion'), String(SCHEMA_VERSION + 1));
        assert.equal(meta('appVersion'), '99.0.0');
      } else if (plan === 'peer writes unexpected legacy state') {
        await assert.rejects(runMigrationOnce(adapter), { code: 'DB_MIGRATION_SOURCE_CHANGED' });
        assert.equal(adapter.get('SELECT value FROM peer_state').value, 'committed');
        assert.equal(readFileSync(LEGACY_FILES.main, 'utf8'), legacy);
        assert(!existsSync(join(DB_DIR, '.migrated-from-json')));
      } else {
        await runMigrationOnce(adapter);
        assert.equal(meta('backupSchemaVersion'), String(SCHEMA_VERSION));
        if (plan === 'peer advances compatible app version') assert.equal(meta('appVersion'), '99.0.0');
        else {
          assert.equal(meta('appVersion'), getAppVersion());
          assert.deepEqual(JSON.parse(adapter.get('SELECT data FROM settings WHERE id = 1').data), { fixture: 'legacy' });
          assert(existsSync(join(DB_DIR, '.migrated-from-json')));
        }
      }
      assert(interleaved);
    }
    assert.equal(adapter.get('PRAGMA integrity_check').integrity_check, 'ok');
  } finally { adapter.close(); }
`;

function run(plan) {
  const data = mkdtempSync(join(tmpdir(), "kitsune-native-migration-race-"));
  temporary.push(data);
  const result = spawnSync(bun, ["--no-env-file", "--no-addons", "--eval", fixture, plan], {
    cwd: root, encoding: "utf8", timeout: 15000, env: {
      PATH: process.env.PATH, HOME: data, DATA_DIR: data, KITSUNE_ROUTER_MIGRATION: "skip",
      MODEL_CATALOG_SYNC: "off", DISABLE_BACKGROUND_TOKEN_REFRESH: "1", KITSUNE_ROUTER_DISABLE_MITM: "1",
    },
  });
  expect(result.error).toBeUndefined();
  expect(result.status, result.stderr + result.stdout).toBe(0);
}

it.skipIf(!hasBun).each([
  "peer advances schema",
  "peer advances compatible app version",
  "peer completes fresh install",
  "peer writes unexpected legacy state",
])("serializes migration preparation when a %s", run, 20000);

it.skipIf(!hasBun || !hasPosixProbe)("preserves native Bun SQLite main-file locks when a backup is staged", () => {
  run("holds main-file locks while preparing backups");
}, 20000);

it.skipIf(!hasBun)("publishes both verified backups when a peer wins the same timestamp path", () => {
  run("publishes competing backups in the same second");
}, 20000);

it.skipIf(!hasBun)("repairs an unstamped layout before indexing and preserves the pre-upgrade snapshot", () => {
  run("upgrades an unstamped legacy SQLite layout");
}, 20000);
