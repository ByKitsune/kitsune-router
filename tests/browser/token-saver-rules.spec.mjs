import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

test.beforeEach(async ({ page }) => {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
});

test("one exclusion rule follows a group of renamed combos and rejects stale edits", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const rules = async () => (await (await page.request.get("/api/settings")).json()).comboTokenSaverRules ?? [];
  const before = await rules();
  const created = [];
  try {
    for (const name of ["saver-summary", "saver-review"]) {
      const response = await page.request.post("/api/combos", { data: { name, models: ["openai/gpt-4o"] } });
      expect(response.status()).toBe(201);
      created.push(await response.json());
    }
    await page.goto("/dashboard/token-saver");
    await page.locator("#combo-exclusions summary").click();
    const editor = page.locator("#combo-exclusions");
    await editor.getByLabel("Rule name").fill("Structured output");
    const save = editor.getByRole("button", { name: "Save rule", exact: true });
    await expect(save).toBeDisabled();
    for (const { name } of created) await editor.getByRole("checkbox", { name }).check();
    await editor.getByRole("checkbox", { name: "Caveman" }).check();
    await editor.getByRole("checkbox", { name: "Ponytail" }).check();
    await save.click();
    await expect(editor.getByRole("status")).toHaveText("Rule saved");
    const policy = { name: "Structured output", comboIds: created.map(combo => combo.id), skip: ["caveman", "ponytail"] };
    expect(await rules()).toEqual([...before, policy]);
    expect((await page.request.put(`/api/combos/${created[0].id}`, { data: { name: "saver-renamed" } })).status()).toBe(200);
    await page.reload();
    await page.locator("#combo-exclusions summary").click();
    await editor.getByRole("button", { name: "Structured output" }).click();
    await expect(editor.getByRole("checkbox", { name: "saver-renamed" })).toBeChecked();
    await expect(editor.getByRole("checkbox", { name: "Ponytail" })).toBeChecked();
    await expect(editor.getByRole("checkbox", { name: "RTK" })).not.toBeChecked();
    expect(await editor.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect((await page.request.patch("/api/settings", { data: { comboTokenSaverRules: before } })).status()).toBe(200);
    await editor.getByRole("button", { name: "Remove rule" }).click();
    await expect(editor.getByRole("alert")).toHaveText("This rule changed. Reload before editing it.");
    expect(await rules()).toEqual(before);
  } finally {
    for (const combo of created) await page.request.delete(`/api/combos/${combo.id}`);
  }
});

test("compression management is passive on view and never restarts after a failed switch write", async ({ page }) => {
  const operations = [];
  const settings = { headroomCodeAware: false, headroomKompress: true, pxpipeEnabled: false };
  await page.route("**/api/settings", route => route.request().method() === "PATCH"
    ? route.fulfill({ status: 409, json: { error: "rejected" } }) : route.fulfill({ json: settings }));
  await page.route("**/api/headroom/**", route => {
    const url = new URL(route.request().url());
    if (!url.pathname.endsWith("/status")) operations.push(url.pathname);
    return route.fulfill({ json: { installed: true, version: "0.46.0", managed: true, localUrl: true,
      running: true, extras: { code: true, ml: true } } });
  });
  await page.route("**/api/pxpipe/**", route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/logs")) return route.fulfill({ status: 403, json: { error: "Local only" } });
    if (url.pathname.endsWith("/stats")) return route.fulfill({ status: 503, json: { error: "unavailable" } });
    if (!url.pathname.endsWith("/status")) operations.push(url.pathname);
    return route.fulfill({ json: { installed: true, running: false, enabled: false, version: "0.18.4" } });
  });
  await page.goto("/dashboard/token-saver");
  const toggle = page.getByRole("switch", { name: "Headroom code compression" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await toggle.click();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Could not save token saver settings");
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await page.getByRole("button", { name: "Manage PXPIPE" }).click();
  const modal = page.getByRole("dialog", { name: "PXPIPE", exact: true });
  await expect(modal.getByLabel("Minimum prompt size (chars)")).toHaveValue("25000");
  await modal.getByRole("button", { name: "Done" }).click();
  await page.goto("/dashboard/pxpipe");
  await expect(page.getByText("Stopped", { exact: true })).toBeVisible();
  await expect(page.getByText("Installation logs are available only on the router host.")).toBeVisible();
  await expect(page.getByRole("main").getByRole("alert")).toContainText("Some PXPIPE data");
  expect(operations).toEqual([]);
});
