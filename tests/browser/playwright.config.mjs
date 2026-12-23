import { defineConfig } from "@playwright/test";
import { fileURLToPath } from "node:url";
import { UI_BACKUP_TEST_ORIGIN, UI_TEST_ORIGIN } from "./test-settings.mjs";
import { normalizePlaywrightColorEnvironment } from "../../scripts/playwright-environment.mjs";

const root = fileURLToPath(new URL("../..", import.meta.url));
normalizePlaywrightColorEnvironment(process.env);
// The runner's health probe must reach its own loopback fixture, including in
// cloud/corporate shells that route ordinary HTTP through an egress proxy.
// Preserve every existing exclusion; add only the fixture's local hostnames.
for (const key of ["NO_PROXY", "no_proxy"]) {
  process.env[key] = [...new Set([...(process.env[key] || "").split(",").filter(Boolean), "127.0.0.1", "localhost"])].join(",");
}
export default defineConfig({
  testDir: fileURLToPath(new URL(".", import.meta.url)),
  testMatch: "**/*.spec.mjs",
  fullyParallel: true,
  workers: 2,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 45000,
  expect: { timeout: 10000 },
  outputDir: `${root}/verification/ui-playwright/results`,
  reporter: [["list"], ["html", { outputFolder: `${root}/verification/ui-playwright/report`, open: "never" }]],
  use: {
    baseURL: UI_TEST_ORIGIN,
    browserName: "chromium",
    viewport: { width: 1440, height: 1000 },
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
      args: ["--disable-dev-shm-usage"],
    },
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  // Importing a database revokes all dashboard sessions and replaces the
  // provider inventory. Do not race an unrelated test on the same DATA_DIR.
  webServer: [UI_TEST_ORIGIN, UI_BACKUP_TEST_ORIGIN].map(origin => ({
    command: `bun --no-env-file scripts/ui-test-server.mjs${origin === UI_BACKUP_TEST_ORIGIN ? " --backup" : ""}`,
    cwd: root,
    url: `${origin}/api/health`,
    reuseExistingServer: false,
    timeout: 45000,
    gracefulShutdown: { signal: "SIGTERM", timeout: 12000 },
  })),
});
