import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

test("bulk health prompts only for enabled pools with a completed failed check", async ({ page }) => {
  expect((await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } })).status()).toBe(200);
  const pools = ["failed", "unchecked", "disabled", "passing"].map(id => ({
    id, name: id, type: "deno", proxyUrl: "https://example.invalid", isActive: id !== "disabled",
    lastTestElapsedMs: 27, lastTestedAt: "2026-12-03T00:00:00Z", testStatus: "unknown",
  }));
  const updates = [];
  await page.route("**/api/proxy-pools?*", route => route.fulfill({ json: { proxyPools: pools } }));
  await page.route("**/api/proxy-pools/*/test", route => {
    const id = new URL(route.request().url()).pathname.split("/").at(-2);
    return route.fulfill({ status: id === "unchecked" ? 409 : 200, json: { ok: id === "passing" } });
  });
  await page.route("**/api/proxy-pools/*", route => {
    const id = new URL(route.request().url()).pathname.split("/").at(-1);
    updates.push({ id, ...route.request().postDataJSON() });
    return route.fulfill({ json: {} });
  });
  await page.goto("/dashboard/proxy-pools");
  await expect(page.getByText("deno relay", { exact: true })).toHaveCount(4);
  await expect(page.getByText(/27 ms/)).toHaveCount(4);
  await page.getByRole("checkbox", { name: "Select all", exact: true }).check();
  await page.getByRole("button", { name: /Health Check/ }).click();
  const dialog = page.getByRole("dialog", { name: "Disable proxies that failed the check?" });
  await expect(dialog).toContainText("1 passed, 2 failed, 1 unavailable. Disable 1 enabled proxy?");
  expect(updates).toEqual([]);
  await dialog.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect.poll(() => updates).toEqual([{ id: "failed", isActive: false }]);
});
