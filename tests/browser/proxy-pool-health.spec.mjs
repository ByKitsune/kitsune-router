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
    const proxyPool = pools.find(pool => pool.id === id);
    Object.assign(proxyPool, route.request().postDataJSON());
    return route.fulfill({ json: { proxyPool } });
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

test("proxy ranges stay inside the filtered page and failed deletes stay actionable", async ({ page }) => {
  expect((await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } })).status()).toBe(200);
  const pools = Array.from({ length: 86 }, (_, index) => ({
    id: String(index + 1), name: `Pool ${index + 1}`, isActive: index % 2 === 0, boundConnectionCount: index === 85 ? 2 : 0,
    proxyUrl: "https://fixture:private-value@proxy.example.invalid:8443/private-path?token=private-query",
  }));
  const removed = [];
  await page.route("**/api/proxy-pools?*", route => route.fulfill({ json: { proxyPools: pools } }));
  await page.route("**/api/proxy-pools/*", route => {
    const id = new URL(route.request().url()).pathname.split("/").pop();
    removed.push([route.request().method(), id]);
    if (id === "84") return route.fulfill({ status: 409, json: { boundConnectionCount: 1 } });
    pools.splice(pools.findIndex(pool => pool.id === id), 1);
    return route.fulfill({ json: { success: true } });
  });
  await page.goto("/dashboard/proxy-pools");
  const list = page.getByRole("group", { name: "Proxy pools", exact: true });
  const checkbox = number => list.getByRole("checkbox", { name: `Select Pool ${number}`, exact: true });
  const toolbar = page.locator(".operations-toolbar");
  const selectPage = toolbar.getByRole("checkbox", { name: "Select page" });
  const filter = page.getByRole("combobox", { name: "Filter proxy pools by status" });
  await expect(list.getByRole("checkbox")).toHaveCount(40);
  await expect(list).not.toContainText("private-");
  await expect(list.getByText("https://proxy.example.invalid:8443", { exact: true })).toHaveCount(40);
  await selectPage.check();
  await filter.selectOption("disabled");
  await expect(selectPage).not.toBeChecked();
  await expect(checkbox(1)).toHaveCount(0);
  await checkbox(10).click();
  await checkbox(4).click({ modifiers: ["Shift"] });
  await expect(toolbar.getByRole("status")).toHaveText("4 selected");
  await expect(checkbox(6)).toBeChecked();
  await checkbox(8).click({ modifiers: ["Shift"] });
  await expect(checkbox(10)).not.toBeChecked();
  await expect(checkbox(8)).not.toBeChecked();
  await expect(checkbox(6)).toBeChecked();
  await expect(selectPage).toHaveJSProperty("indeterminate", true);
  await toolbar.getByRole("button", { name: "Next page" }).press("Enter");
  await expect(toolbar.getByText("41–43 / 43")).toBeFocused();
  await expect(list.getByRole("checkbox")).toHaveCount(3);
  await expect(toolbar.getByRole("button", { name: "Health Check" })).toHaveCount(0);
  await selectPage.check();
  await expect(toolbar.getByRole("button", { name: "Deactivate" })).toBeDisabled();
  await expect(list.getByRole("group", { name: "Pool 86", exact: true }).getByRole("button", { name: "Delete" })).toBeDisabled();
  await toolbar.getByRole("button", { name: "Delete", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Delete Proxy Pools" });
  await expect(dialog).toContainText("Delete 2 proxy pool(s)?");
  await dialog.getByRole("button", { name: "Confirm" }).press("Enter");
  await expect(page.locator(".operations-page").getByRole("alert")).toContainText("Proxy pools deleted: 1. In use: 1. Failed: 0.");
  await expect(checkbox(84)).toBeChecked();
  await expect(checkbox(86)).not.toBeChecked();
  expect(removed.sort()).toEqual([["DELETE", "82"], ["DELETE", "84"]]);
  await filter.selectOption("enabled");
  await expect(toolbar.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
  await expect(checkbox(1)).toBeVisible();
});

test("health refresh never prompts for hidden or unverified proxies, and failed reads are retryable", async ({ page }) => {
  expect((await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } })).status()).toBe(200);
  const pools = ["changed", "unverified", "other"].map(id => ({
    id, name: id, isActive: id !== "other", proxyUrl: "https://example.invalid",
  }));
  let offline = true;
  const checks = [];
  await page.route("**/api/proxy-pools?*", route => offline
    ? route.fulfill({ status: 503, json: { error: "Offline" } })
    : route.fulfill({ json: { proxyPools: pools } }));
  await page.route("**/api/proxy-pools/*/test", route => {
    const id = new URL(route.request().url()).pathname.split("/").at(-2);
    checks.push(id);
    if (id === "changed") {
      pools[0].isActive = false;
      return route.fulfill({ json: { ok: false } });
    }
    return route.fulfill({ json: {} });
  });
  await page.goto("/dashboard/proxy-pools");
  await expect(page.locator(".operations-page").getByRole("alert")).toContainText("Could not load proxy pools.");
  await expect(page.getByText("No proxy pool entries yet")).toHaveCount(0);
  offline = false;
  await page.getByRole("button", { name: "Retry" }).click();
  await page.getByRole("combobox", { name: "Filter proxy pools by status" }).selectOption("enabled");
  await page.getByRole("checkbox", { name: "Select all", exact: true }).check();
  await page.getByRole("button", { name: "Health Check" }).click();
  await expect(page.locator(".operations-page").getByRole("alert")).toContainText("0 passed, 1 failed, 1 unavailable.");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "Select changed" })).toHaveCount(0);
  await expect(page.getByRole("checkbox", { name: "Select unverified" })).toBeChecked();
  expect(checks.sort()).toEqual(["changed", "unverified"]);
});

const deploymentForms = [
  { platform: "Cloudflare", submit: "Deploy Worker", fields: { "Account ID": "00000000000000000000000000000000", "API Token": "fixture" } },
  { platform: "Deno", submit: "Deploy Relay", fields: { "Deno Deploy API Token": "fixture", "Organization Domain": "example.deno.net" } },
  { platform: "Vercel", submit: "Deploy", fields: { "Vercel API Token": "fixture" } },
];

for (const { platform, submit, fields } of deploymentForms) {
  test(`${platform} relay deploys with catalog origins or an explicit list`, async ({ page }) => {
    expect((await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } })).status()).toBe(200);
    await page.route("**/api/proxy-pools?*", route => route.fulfill({ json: { proxyPools: [] } }));
    const submitted = [];
    await page.route(`**/api/proxy-pools/${platform.toLowerCase()}-deploy`, route => {
      const { originMode, allowedOrigins } = route.request().postDataJSON();
      submitted.push({ originMode, allowedOrigins });
      return route.fulfill({ status: 201, json: { deployUrl: "https://relay.example" } });
    });
    await page.goto("/dashboard/proxy-pools");

    const dialog = page.getByRole("dialog", { name: `Deploy ${platform} Relay` });
    const mode = dialog.getByRole("combobox", { name: "Relay destinations" });
    const deploy = dialog.getByRole("button", { name: submit, exact: true });
    for (const originMode of ["manual", "providers"]) {
      await page.getByRole("button", { name: /Deploy Relay/ }).click();
      await page.getByRole("button", { name: new RegExp(`${platform} Relay`) }).click();
      await expect(mode).toHaveValue("providers");
      await expect(deploy).toBeDisabled();
      for (const [label, value] of Object.entries(fields)) await dialog.getByLabel(label).fill(value);
      if (originMode === "manual") {
        await mode.selectOption("manual");
        await expect(deploy).toBeDisabled();
        await dialog.getByLabel("Allowed HTTPS Origins").fill("https://provider.example");
      } else {
        await expect(dialog.getByLabel("Additional HTTPS origins (optional)")).toBeEmpty();
      }
      await deploy.click();
      await expect(dialog).toBeHidden();
    }
    expect(submitted).toEqual([
      { originMode: "manual", allowedOrigins: "https://provider.example" },
      { originMode: "providers", allowedOrigins: "" },
    ]);
  });
}
