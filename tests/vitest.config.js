import { defineConfig } from "vitest/config";
import { resolve } from "path";
import { fileURLToPath } from "url";
import { existsSync, readFileSync } from "fs";

// Bun auto-loads .env* files from the working directory into every process
// it spawns, including Vitest workers (envDir:false only stops Vite's own
// loading). Scrub values that came from those files so tests observe only
// explicitly provided environment variables. A key is removed only when its
// current value still equals the file value, so explicit CI/dev environment
// values that differ from file contents are preserved.
if (process.versions.bun) {
  for (const name of [".env", ".env.local", ".env.test", ".env.test.local"]) {
    const file = resolve(process.cwd(), name);
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, "utf8").split("\n")) {
      const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!match) continue;
      const value = match[2].replace(/^["']|["']$/g, "");
      if (process.env[match[1]] === value) delete process.env[match[1]];
    }
  }
}

const __dirname = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  // Never load repository .env files into automated tests. Supply synthetic
  // configuration and deliberate live-test opt-ins explicitly via process.env.
  envDir: false,
  // Resolve the suite from the repository even when npm --prefix tests runs
  // the independent test package from tests/.
  root: resolve(__dirname, ".."),
  test: {
    environment: "node",
    // Log fixtures use exact UTC timestamps. Tests for local time can override TZ.
    env: { TZ: "UTC" },
    // Runs in every worker before test files: scrubs Bun-autoloaded .env
    // values (see tests/setup/env-scrub.js).
    setupFiles: [resolve(__dirname, "setup/env-scrub.js")],
    globals: true,
    include: ["tests/**/*.test.js"],
    // Don't scan into git worktrees nested under .claude/ — they carry their
    // own copies of the test files but lack an installed node_modules (open-sse,
    // etc.), which makes provider imports fail during collection.
    exclude: ["**/node_modules/**", "**/.claude/**", "**/dist/**"],
    // Allow many it.concurrent cases (real provider smoke runs ~50 providers in parallel)
    maxConcurrency: 60,
    // Suppress noisy console output from handlers under test
    silent: false,
  },
  resolve: {
    // Use array form so subpath aliases (e.g. "@/lib/db/index.js") resolve correctly.
    alias: [
      { find: /^open-sse\//, replacement: resolve(__dirname, "../open-sse") + "/" },
      { find: "open-sse", replacement: resolve(__dirname, "../open-sse") },
      { find: /^@\//, replacement: resolve(__dirname, "../src") + "/" },
    ],
  },
});
