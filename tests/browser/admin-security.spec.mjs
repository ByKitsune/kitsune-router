import { readFile } from "node:fs/promises";
import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

test("downloads a database backup after the operator supplies both credentials", async ({ page }) => {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.ok()).toBe(true);
  const keyResponse = await page.request.post("/api/keys", { data: { name: "Database backup browser fixture" } });
  expect(keyResponse.status()).toBe(201);
  const gatewayKey = await keyResponse.json();

  try {
    await page.goto("/dashboard/profile");
    await page.getByRole("button", { name: "Download Backup" }).click();
    const dialog = page.getByRole("dialog", { name: "Confirm Database Access" });
    const confirm = dialog.getByRole("button", { name: "Confirm", exact: true });
    await dialog.getByLabel("Current password").fill(UI_TEST_PASSWORD);
    await expect(confirm).toBeDisabled();
    await dialog.getByLabel("Gateway API key").fill(gatewayKey.key);

    const response = page.waitForResponse(result => result.url().endsWith("/api/settings/database/export") && result.request().method() === "POST");
    const download = page.waitForEvent("download");
    await confirm.click();
    const result = await response;
    expect(result.ok()).toBe(true);
    expect(result.headers()["cache-control"]).toContain("no-store");
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/^kitsunerouter-backup-.*\.json$/);
    const payload = JSON.parse(await readFile(await file.path(), "utf8"));
    expect(payload.apiKeys.some(({ id }) => id === gatewayKey.id)).toBe(true);
    await expect(page.getByText("Database backup downloaded", { exact: true })).toBeVisible();
  } finally {
    const cleanup = await page.request.delete(`/api/keys/${gatewayKey.id}`);
    expect(cleanup.ok()).toBe(true);
  }
});
