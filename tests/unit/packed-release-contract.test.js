import { spawnSync, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../", import.meta.url));
const manifest = (file) => JSON.parse(readFileSync(path.join(root, file), "utf8"));
const specs = {
  "package.json": manifest("cli/package.json"),
  "app/package.json": manifest("package.json"),
  "app/node_modules/next/package.json": manifest("node_modules/next/package.json"),
};
let fixture;

beforeEach(() => {
  fixture = mkdtempSync(path.join(tmpdir(), "kitsune-pack-contract-"));
  for (const [name, { name: pkg, version }] of Object.entries(specs)) {
    const file = path.join(fixture, "package", name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ name: pkg, version }));
  }
});

afterEach(() => rmSync(fixture, { recursive: true, force: true }));

it.each([
  ["package.json", "CLI package version differs from release"],
  ["app/package.json", "Bundled application version differs from release"],
  ["app/node_modules/next/package.json", "Bundled Next.js version differs"],
  ["app/.npmrc", "Refusing runtime state in application bundle"],
  ["extra.txt", "Unexpected files in packed CLI"],
])("rejects inconsistent or private artifacts in %s before starting the app", (name, error) => {
  const original = specs[name];
  const file = path.join(fixture, "package", name);
  writeFileSync(file, original ? JSON.stringify({ name: original.name, version: "0.0.0-test" }) : "synthetic");
  const archive = path.join(fixture, "fixture.tgz");
  execFileSync("tar", ["-czf", archive, "-C", fixture, "package"]);
  const result = spawnSync(process.execPath, [
    path.join(root, "scripts/verify-cli-sqljs-package.mjs"), archive, ...(process.versions.bun ? ["--bun"] : []),
  ], { cwd: root, env: { ...process.env, RUNNER_TEMP: fixture }, encoding: "utf8", timeout: 10000 });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain(error);
});
