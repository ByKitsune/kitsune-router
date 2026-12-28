// Bun auto-loads .env* files from the working directory into every process
// it spawns, including Vitest workers. Scrub values that came from those
// files so tests observe only explicitly provided environment variables
// (envDir:false in vitest.config.js stops Vite's own loading; this stops
// Bun's runtime loading for keys whose current value still equals the file
// value, preserving explicit values that differ).
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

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

// Unit fixtures replace fetch before importing an executor. A direct-IP
// transport is not intercepted by that stub. Only a deliberate live or
// transport-specific test may opt in to that separate network path.
if (process.env.RUN_LIVE_TESTS !== "1" && process.env.RUN_REAL !== "1" && process.env.RUN_E2E !== "1") {
  process.env.DISABLE_MITM_BYPASS = "1";
}
