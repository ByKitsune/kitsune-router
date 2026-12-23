import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createBunSqliteAdapter } from "@/lib/db/adapters/bunSqliteAdapter.js";
import { acquireCodexResetLease } from "@/lib/db/helpers/codexResetLease.js";
import { TABLES, buildCreateTableSql } from "@/lib/db/schema.js";

let db, directory;
beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "codex-lease-"));
  db = await createBunSqliteAdapter(join(directory, "lease.sqlite"));
  db.exec(buildCreateTableSql("_meta", TABLES._meta));
});
afterEach(() => {
  vi.restoreAllMocks();
  db?.close();
  if (directory) rmSync(directory, { recursive: true, force: true });
});

it("fences an independent Bun worker by connection and account, then recovers abandoned leases", () => {
  const expiresAt = Date.now() + 60_000;
  const original = { id: "row-original", accessToken: "private-original" };
  const first = acquireCodexResetLease(db, original, "workspace-original", expiresAt);
  const child = spawnSync(process.execPath, ["--no-env-file", "--eval", `
    import { join } from "node:path";
    import { createBunSqliteAdapter } from "./src/lib/db/adapters/bunSqliteAdapter.js";
    import { acquireCodexResetLease } from "./src/lib/db/helpers/codexResetLease.js";
    const db = await createBunSqliteAdapter(join(process.env.DATA_DIR, "lease.sqlite"));
    const claim = (id, workspace) => Boolean(acquireCodexResetLease(db,
      { id, accessToken: "private-shared" }, workspace, Number(process.env.EXPIRY)));
    console.log(JSON.stringify({
      changedWorkspace: claim("row-original", "workspace-other"),
      alias: claim("row-other", "workspace-original"),
      independent: claim("row-other", "workspace-other"),
      legacy: claim("row-legacy", null),
    }));
    // Exit without releasing the claims, as if the owner crashed during I/O.
    process.exit(0);
  `], {
    cwd: fileURLToPath(new URL("../..", import.meta.url)), encoding: "utf8", timeout: 3000,
    env: { HOME: directory, DATA_DIR: directory, RUN_REAL: "0", RUN_LIVE_TESTS: "0", EXPIRY: String(expiresAt) },
  });
  expect(child.status, child.stderr || child.error?.message).toBe(0);
  expect(JSON.parse(child.stdout)).toEqual({ changedWorkspace: false, alias: false, independent: true, legacy: true });
  expect(first.isCurrent()).toBe(true);
  const fallback = { id: "another-alias", accessToken: "private-shared" };
  expect(acquireCodexResetLease(db, fallback, null, expiresAt)).toBeNull();
  expect(acquireCodexResetLease(db, fallback, "workspace-other", expiresAt)).toBeNull();
  expect(JSON.stringify(db.all("SELECT key, value FROM _meta"))).not.toMatch(/private-|row-original|workspace-original/);

  vi.spyOn(Date, "now").mockReturnValue(expiresAt);
  expect(first.isCurrent()).toBe(false);
  const recovered = acquireCodexResetLease(db, fallback, null, expiresAt + 1000);
  const replacement = acquireCodexResetLease(db, original, "workspace-original", expiresAt + 1000);
  first.release();
  expect(recovered.isCurrent()).toBe(true);
  expect(replacement.isCurrent()).toBe(true);
});

it("limits cleanup per acquisition and never sweeps unrelated metadata or active claims", () => {
  const expiresAt = Date.now() + 60_000;
  db.run("INSERT INTO _meta(key, value) VALUES (?, ?)", ["other-service", "1"]);
  const current = acquireCodexResetLease(db, { id: "live" }, "live", expiresAt + 1000);
  for (let i = 0; i < 24; i++) acquireCodexResetLease(db, { id: `old-${i}` }, `stale-${i}`, expiresAt);
  const count = () => db.get("SELECT COUNT(*) AS n FROM _meta").n;
  const before = count();
  vi.spyOn(Date, "now").mockReturnValue(expiresAt);
  acquireCodexResetLease(db, { id: "new" }, "new", expiresAt + 1000).release();
  expect(count()).toBeLessThan(before);
  expect(count()).toBeGreaterThan(3);
  expect(current.isCurrent()).toBe(true);
  expect(db.get("SELECT value FROM _meta WHERE key = ?", ["other-service"]).value).toBe("1");
});
