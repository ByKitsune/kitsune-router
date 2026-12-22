// Run only against the disposable localhost fixture in inference_smoke.py.
import assert from "node:assert/strict";
import { chromium } from "playwright";

const port = Number(process.argv[2]);
assert(Number.isInteger(port) && port > 0 && port <= 65535);
const base = "http://localhost:" + port;
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined,
});
try {
  const context = await browser.newContext({ locale: "en-US", serviceWorkers: "block" });
  const page = await context.newPage();
  const attempts = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.name));
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (/\/(authorize|exchange)$/.test(url.pathname)) {
      attempts.push(url.pathname);
      return route.abort();
    }
    return url.origin === base ? route.continue() : route.abort();
  });

  page.setDefaultTimeout(35000);
  for (const provider of ["antigravity", "gemini-cli"]) {
    await page.goto(base + "/dashboard/providers/" + provider, {
      waitUntil: "domcontentloaded", timeout: 60000,
    });
    await page.getByText("Risk of suspension or permanent ban", { exact: true }).first().waitFor();
    const later = page.getByText("Remind Later", { exact: true });
    if (await later.isVisible()) await later.click();

    const connect = page.getByRole("button", { name: /Add Connection/i });
    if (provider === "antigravity") {
      await page.getByText("KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED=antigravity", { exact: true }).first().waitFor();
      assert.equal(await connect.count(), 0);
    } else {
      await page.getByText(/OAuth is enabled for this provider/).first().waitFor();
      await connect.first().click();
      const consent = page.getByText("Accept risk and sign in", { exact: true }).first();
      await consent.waitFor();
      await page.getByRole("button", { name: "Cancel", exact: true }).first().click();
      await consent.waitFor({ state: "hidden" });
    }
    console.log("ok", provider, "dashboard notice and consent gate");
  }
  assert.deepEqual(attempts, []);
  assert.deepEqual(errors, []);
  console.log("ok no authorization attempted on cancel");
} finally {
  await browser.close();
}
