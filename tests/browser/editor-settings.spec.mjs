import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

const key = "editor-dashboard-fixture-secret";
const local = "http://127.0.0.1:20128/v1";

test.beforeEach(async ({ page }) => {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  for (const [path, json] of Object.entries({
    "/api/keys": { keys: [{ name: "Work", key, isActive: true }] },
    "/api/providers": { connections: [] }, "/api/tunnel/status": {}, "/api/settings": {},
    "/api/cli-tools/all-statuses": {}, "/api/models/alias": { aliases: {} },
  })) await page.route(`**${path}`, route => route.fulfill({ json }));
});

test("Cline retries a failed status, protects a saved key, and copies secrets only on demand", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const submitted = [];
  let invalid = true;
  await page.route("**/api/cli-tools/cline-settings", route => {
    if (route.request().method() === "POST") {
      submitted.push(route.request().postDataJSON());
      return route.fulfill({ status: 409, json: { error: "The saved key is unavailable for this endpoint." } });
    }
    if (invalid) return route.fulfill({ status: 409, json: { error: "Invalid Cline settings." } });
    return route.fulfill({ json: {
      installed: true, hasKitsuneRouter: true, canReset: true, hasSavedCredential: true,
      currentUrl: local, currentModel: "team/current",
    } });
  });
  await page.goto("/dashboard/cli-tools/cline");
  const card = page.locator(".integration-config-card");
  await expect(card.getByRole("alert")).toContainText("Invalid Cline settings.");
  await expect(card).not.toContainText("not detected locally");
  invalid = false;
  await card.getByRole("button", { name: "Retry" }).click();
  const model = card.getByRole("textbox", { name: "Model ID" });
  await expect(model).toHaveValue("team/current");
  await model.fill("team/next");
  await card.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(card.getByRole("alert")).toContainText("The saved key is unavailable");
  expect(submitted).toEqual([{ baseUrl: local, model: "team/next", preserveCredential: true }]);
  await card.getByRole("button", { name: "Change saved credential" }).click();
  const keys = card.getByRole("combobox", { name: "API key" });
  await expect(keys).toHaveValue("");
  await keys.selectOption({ index: 1 });
  await card.getByRole("button", { name: "Manual Config" }).click();
  const dialog = page.getByRole("dialog", { name: "Cline - Manual Configuration" });
  await expect(dialog).toContainText("team/next");
  expect(await dialog.innerHTML()).not.toContain(key);
  expect(await keys.innerHTML()).not.toContain(key);
  await dialog.getByRole("button", { name: "Copy with API key" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("openAiApiKey");
  expect(JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))).toEqual({ openAiApiKey: key });
  expect(submitted).toHaveLength(1);
});

test("Kilo drops a chosen key after changing the target and accepts a new explicit key after a rejected save", async ({ page }) => {
  const submitted = [];
  let saved = false;
  const destination = "https://gateway.example/tenant/v1";
  await page.route("**/api/cli-tools/kilo-settings", route => {
    if (route.request().method() === "POST") {
      submitted.push(route.request().postDataJSON());
      if (submitted.length === 1) return route.fulfill({ status: 409, json: { error: "Cannot replace auth.json." } });
      saved = true;
      return route.fulfill({ json: { success: true, message: "Kilo Code settings applied." } });
    }
    return route.fulfill({ json: {
      installed: true, hasSavedCredential: saved, hasKitsuneRouter: saved,
      currentModel: saved ? "team/model" : null, currentUrl: saved ? destination : null,
    } });
  });
  await page.goto("/dashboard/cli-tools/kilo");
  const card = page.locator(".integration-config-card");
  const keys = card.getByRole("combobox", { name: "API key" });
  const model = card.getByRole("textbox", { name: "Model ID" });
  const apply = card.getByRole("button", { name: "Apply", exact: true });
  const endpoint = card.getByRole("combobox").filter({ has: page.getByRole("option", { name: "Custom URL..." }) });
  await expect(keys).toHaveValue("");
  await keys.selectOption({ index: 1 });
  await model.fill("team/model");
  await endpoint.selectOption({ label: "Custom URL..." });
  await card.getByPlaceholder("https://example.com/v1").fill("https://gateway.example/tenant");
  await expect(keys).toHaveValue("");
  await apply.click();
  await expect(card.getByRole("alert")).toContainText("Select an active API key");
  expect(submitted).toEqual([]);
  await keys.selectOption({ label: "Custom..." });
  await card.getByLabel("Custom API key").fill("fixture-destination-key");
  await apply.click();
  await expect(card.getByRole("alert")).toContainText("Cannot replace auth.json.");
  await expect(model).toHaveValue("team/model");
  await apply.click();
  await expect(card.getByText("Kilo Code settings applied.")).toBeVisible();
  await expect(card.getByRole("button", { name: "Change saved credential" })).toBeVisible();
  const expected = { baseUrl: destination, model: "team/model", apiKey: "fixture-destination-key" };
  expect(submitted).toEqual([expected, expected]);
  expect(await card.innerHTML()).not.toContain("fixture-destination-key");
});
