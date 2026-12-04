import { describe, expect, it } from "vitest";
import fs from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import nextConfig from "../../next.config.mjs";

const require = createRequire(import.meta.url);
const source = fs.readFileSync(new URL("../../src/app/(dashboard)/dashboard/translator/page.js", import.meta.url), "utf8");

describe("translator editor stable runtime", () => {
  it("configures the wrapper with installed ESM Monaco instead of its stale CDN default", () => {
    expect(source).toMatch(/import\(["']monaco-editor\/index\.js["']\)/);
    expect(source).toMatch(/loader\.config\(\{\s*monaco\s*\}\)/);
    const installed = JSON.parse(fs.readFileSync(new URL("../../node_modules/monaco-editor/package.json", import.meta.url), "utf8"));
    expect(installed.version).toBe(require("../../package.json").dependencies["monaco-editor"].replace(/^\^/, ""));
  });

  it("resolves the editor's sanitizer import to the installed DOMPurify package", async () => {
    const consumer = require.resolve("monaco-editor/base/browser/domSanitize.js");
    const directory = dirname(consumer);
    const sanitizerSource = fs.readFileSync(consumer, "utf8");
    const specifier = sanitizerSource.match(/from ["']([^"']*dompurify[^"']*)["']/)?.[1];
    expect(specifier).toBeTruthy();
    const { webpack } = require("next/dist/compiled/webpack/webpack");
    const config = nextConfig.webpack({ resolve: {} }, { isServer: false });
    const compiler = webpack({ mode: "production", target: "web", optimization: { minimize: false }, resolve: config.resolve });
    try {
      const resolver = compiler.resolverFactory.get("normal", compiler.options.resolve);
      const resolved = await new Promise((accept, reject) => {
        resolver.resolve({}, directory, specifier, {}, (error, file) => error ? reject(error) : accept(file));
      });
      expect(dirname(resolved)).toBe(dirname(require.resolve("dompurify")));
      expect(nextConfig.turbopack.resolveAlias[specifier]).toBe("dompurify");
    } finally {
      await new Promise((accept, reject) => compiler.close(error => error ? reject(error) : accept()));
    }
  });

  it("bundles explicit JSON and editor module workers instead of raw emitted ESM assets", () => {
    expect(source).toMatch(/MonacoEnvironment\s*=\s*\{/);
    expect(source).toMatch(/new Worker\(new URL\(["']monaco-editor\/language\/json\/json\.worker\.js["']/);
    expect(source).toMatch(/new Worker\(new URL\(["']monaco-editor\/editor\/editor\.worker\.js["']/);
  });
});
