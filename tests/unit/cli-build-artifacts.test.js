import assert from "node:assert/strict";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

let testApi;
try {
  testApi = await import("vitest");
} catch (error) {
  if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
  testApi = await import("node:test");
}
const { afterEach, describe, it } = testApi;

const require = createRequire(import.meta.url);
const {
  assertRequiredApiArtifacts,
  copyStandaloneBuild,
  ensureSqlJsWasm,
  mergeServerArtifacts,
} = require("../../cli/scripts/build-cli.js");

const tempDirs = [];

function createTempDir() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "kitsunerouter-cli-build-"));
  tempDirs.push(tempDir);
  return tempDir;
}

function writeFixture(root, relativePath, contents = relativePath) {
  const filePath = path.join(root, relativePath);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, contents);
  return filePath;
}

function createCompleteServer(buildDistDir) {
  const serverDir = path.join(buildDistDir, "server");
  writeFixture(serverDir, "app/api/v1/chat/completions/route.js", "chat route");
  writeFixture(serverDir, "app/api/v1/messages/route.js", "messages route");
  writeFixture(serverDir, "chunks/openai-provider.js", "openai chunk");
  writeFixture(serverDir, "chunks/anthropic-provider.js", "anthropic chunk");
  return serverDir;
}

afterEach(() => {
  for (const tempDir of tempDirs.splice(0)) {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

describe("CLI build server artifacts", () => {
  it("checks packed SQLite persistence on Bun and with the SQL.js fallback before publication", () => {
    const ci = fs.readFileSync(new URL("../../.github/workflows/ci.yml", import.meta.url), "utf8");
    const release = fs.readFileSync(new URL("../../.github/workflows/release.yml", import.meta.url), "utf8");
    for (const check of ["node scripts/verify-cli-sqljs-package.mjs", "bun --no-env-file scripts/verify-cli-sqljs-package.mjs"]) {
      assert(ci.includes(check));
      assert(ci.indexOf(check) < ci.indexOf("name: Preserve unpublished candidate and build metadata"));
      assert(release.includes(check));
      assert(release.indexOf(check) < release.indexOf("name: Publish exact CLI tarball to npm"));
    }
  });

  it("completes a trace-pruned sql.js with the matching WebAssembly binary", () => {
    const root = createTempDir();
    const appDir = path.join(root, "project");
    const cliAppDir = path.join(root, "cli-app");
    const source = path.join(appDir, "node_modules/sql.js");
    const traced = path.join(cliAppDir, "node_modules/sql.js");
    writeFixture(source, "package.json", '{"version":"1.15.2"}');
    writeFixture(source, "dist/sql-wasm.js", "matching JavaScript");
    writeFixture(source, "dist/sql-wasm.wasm", "matching WebAssembly");
    writeFixture(traced, "package.json", '{"version":"1.15.2"}');
    writeFixture(traced, "dist/sql-wasm.js", "matching JavaScript");

    ensureSqlJsWasm(appDir, root, cliAppDir);
    ensureSqlJsWasm(appDir, root, cliAppDir);

    assert.equal(fs.readFileSync(path.join(traced, "dist/sql-wasm.wasm"), "utf8"), "matching WebAssembly");
  });

  it("rejects a missing or mismatched sql.js runtime rather than shipping a broken fallback", () => {
    const root = createTempDir();
    const appDir = path.join(root, "project");
    const cliAppDir = path.join(root, "cli-app");
    const source = path.join(appDir, "node_modules/sql.js");
    const traced = path.join(cliAppDir, "node_modules/sql.js");
    writeFixture(source, "package.json", '{"version":"1.15.2"}');
    writeFixture(source, "dist/sql-wasm.js", "source JavaScript");
    writeFixture(traced, "package.json", '{"version":"1.15.2"}');
    writeFixture(traced, "dist/sql-wasm.js", "source JavaScript");
    assert.throws(() => ensureSqlJsWasm(appDir, root, cliAppDir), /sql\.js.*WebAssembly/i);

    writeFixture(source, "dist/sql-wasm.wasm", "source WebAssembly");
    writeFixture(traced, "package.json", '{"version":"1.14.1"}');
    assert.throws(() => ensureSqlJsWasm(appDir, root, cliAppDir), /sql\.js.*mismatch/i);

    writeFixture(traced, "package.json", '{"version":"1.15.2"}');
    writeFixture(traced, "dist/sql-wasm.js", "different JavaScript");
    assert.throws(() => ensureSqlJsWasm(appDir, root, cliAppDir), /sql\.js.*mismatch/i);
  });

  it("excludes traced build HOME and SQLite ownership state while retaining executable server artifacts", () => {
    const root = createTempDir();
    const appDir = path.join(root, "kitsunerouter");
    const buildDistDir = path.join(appDir, ".next-cli-build");
    const standaloneDir = path.join(buildDistDir, "standalone", "kitsunerouter");
    const cliAppDir = path.join(root, "cli-app");
    writeFixture(standaloneDir, "server.js", "standalone server");
    writeFixture(standaloneDir, ".next-cli-build/server/app/api/v1/messages/route.js", "messages runtime");
    writeFixture(standaloneDir, "cli/.build-home/.kitsune-router/machine-id", "build identity");
    writeFixture(standaloneDir, "cli/.build-home/.kitsune-router/db/data.sqlite", "build database");
    writeFixture(standaloneDir, "cli/.build-home/.config/nextjs-nodejs/config.json", "build settings");
    writeFixture(standaloneDir, "state/db/data.sqlite.sqljs-owner/traced.json", "sql.js ownership fixture");
    writeFixture(standaloneDir, "state/db/data.sqlite.native-owners/handle-fixture/traced.json", "native ownership fixture");

    copyStandaloneBuild(appDir, buildDistDir, cliAppDir);

    assert.equal(fs.existsSync(path.join(cliAppDir, "cli/.build-home")), false);
    assert.equal(fs.existsSync(path.join(cliAppDir, "state/db/data.sqlite.sqljs-owner")), false);
    assert.equal(fs.existsSync(path.join(cliAppDir, "state/db/data.sqlite.native-owners")), false);
    assert.equal(fs.readFileSync(path.join(cliAppDir, "server.js"), "utf8"), "standalone server");
    assert.equal(fs.readFileSync(path.join(cliAppDir, ".next-cli-build/server/app/api/v1/messages/route.js"), "utf8"), "messages runtime");
  });

  for (const { name, standalonePath } of [
    {
      name: "legacy nested app",
      standalonePath: (appDir, buildDistDir) => path.join(appDir, ".next", "standalone", "app"),
    },
    {
      name: "Next 16 workspace",
      standalonePath: (appDir, buildDistDir) => path.join(buildDistDir, "standalone", path.basename(appDir)),
    },
  ]) {
    it(`merges complete API routes and provider chunks for the ${name} layout`, () => {
      const root = createTempDir();
      const appDir = path.join(root, "kitsunerouter");
      const buildDistDir = path.join(appDir, ".next-cli-build");
      const cliAppDir = path.join(root, "cli-app");
      const standaloneDir = standalonePath(appDir, buildDistDir);

      writeFixture(standaloneDir, "server.js", "standalone server");
      writeFixture(
        standaloneDir,
        ".next-cli-build/server/app/api/v1/chat/completions/route.js",
        "standalone chat route",
      );
      createCompleteServer(buildDistDir);

      copyStandaloneBuild(appDir, buildDistDir, cliAppDir);
      mergeServerArtifacts(buildDistDir, cliAppDir);
      assertRequiredApiArtifacts(cliAppDir);

      const packagedServer = path.join(cliAppDir, ".next-cli-build", "server");
      assert.equal(
        fs.readFileSync(path.join(packagedServer, "app/api/v1/messages/route.js"), "utf8"),
        "messages route",
      );
      assert.equal(
        fs.readFileSync(path.join(packagedServer, "chunks/openai-provider.js"), "utf8"),
        "openai chunk",
      );
      assert.equal(
        fs.readFileSync(path.join(packagedServer, "chunks/anthropic-provider.js"), "utf8"),
        "anthropic chunk",
      );
    });
  }

  it("merges idempotently without removing standalone-generated files", () => {
    const root = createTempDir();
    const buildDistDir = path.join(root, ".next-cli-build");
    const cliAppDir = path.join(root, "cli-app");
    const packagedServer = path.join(cliAppDir, ".next-cli-build", "server");

    createCompleteServer(buildDistDir);
    writeFixture(packagedServer, "standalone-only.js", "keep me");

    mergeServerArtifacts(buildDistDir, cliAppDir);
    mergeServerArtifacts(buildDistDir, cliAppDir);

    assert.equal(
      fs.readFileSync(path.join(packagedServer, "standalone-only.js"), "utf8"),
      "keep me",
    );
    assert.equal(
      fs.readFileSync(path.join(packagedServer, "app/api/v1/messages/route.js"), "utf8"),
      "messages route",
    );
  });

  it("reports the missing required API route artifact path", () => {
    const root = createTempDir();
    const buildDistDir = path.join(root, ".next-cli-build");
    const cliAppDir = path.join(root, "cli-app");

    writeFixture(
      path.join(buildDistDir, "server"),
      "app/api/v1/chat/completions/route.js",
      "chat route",
    );
    mergeServerArtifacts(buildDistDir, cliAppDir);

    assert.throws(
      () => assertRequiredApiArtifacts(cliAppDir),
      (error) => error.message.includes(path.join(
        cliAppDir,
        ".next-cli-build/server/app/api/v1/messages/route.js",
      )),
    );
  });
});
