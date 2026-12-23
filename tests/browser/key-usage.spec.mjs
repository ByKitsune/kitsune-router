import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

const keys = [
  { id: "first-id", name: "Team", key: "short-key", isActive: true, createdAt: "2026-12-21" },
  { id: "second-id", name: "Team", key: "private-other-key", isActive: false, createdAt: "2026-12-22" },
];
const row = (requests, cost) => ({ requests, promptTokens: requests * 7, completionTokens: requests * 3, cost });
const report = { view: "summary", keys: [
  { keyId: "second-id", today: row(0, 0), "30d": row(0, 0), all: row(0, 0), lastUsed: null },
  { keyId: "first-id", today: row(1, 0), "30d": row(6, 1.25), all: row(7, null), lastUsed: "2026-12-23T01:00:00.000Z" },
] };

test.beforeEach(async ({ page }) => {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.ok()).toBe(true);
});

test("Endpoint loads all key windows on demand, separates reused names and retries without exposing keys", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let reports = 0;
  await page.route("**/api/keys", route => route.fulfill({ json: { keys } }));
  await page.route("**/api/usage/keys?view=summary", route => ++reports === 1
    ? route.fulfill({ status: 503, json: { error: "private error detail" } }) : route.fulfill({ json: report }));
  await page.goto("/dashboard/endpoint");
  const panel = page.locator("#require-api-key");
  const show = panel.getByRole("button", { name: "Show usage" });
  await expect(show).toBeVisible();
  expect(reports).toBe(0);
  await expect(panel).not.toContainText("short-key");
  await show.press("Enter");
  await expect(panel).toContainText("Could not load key usage.");
  await expect(panel).not.toContainText("private error detail");
  await expect(panel.getByRole("button", { name: "Copy API key Team" })).toHaveCount(2);
  await panel.getByRole("button", { name: "Retry" }).click();
  const list = panel.getByRole("listitem");
  const first = list.filter({ hasText: "first-id" });
  const second = list.filter({ hasText: "second-id" });
  await expect(first.getByRole("row", { name: /Today/ })).toContainText("$0.00");
  await expect(first.getByRole("row", { name: /30 days/ })).toContainText("$1.25");
  await expect(first.getByRole("row", { name: /All time/ })).toContainText("Not specified");
  await expect(second).toContainText("Paused");
  await expect(second).toContainText("No usage yet.");
  await expect(second).not.toContainText("private-other-key");
  expect(reports).toBe(2);
  expect(await panel.evaluate(node => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
  await panel.getByRole("button", { name: "Hide usage" }).click();
  await expect(panel.getByRole("table")).toHaveCount(0);
  await expect(panel).not.toContainText("first-id");
});

test("key-list failures do not grant a default credential or permit a misleading empty state", async ({ page }) => {
  const methods = [];
  await page.route("**/api/keys", route => {
    methods.push(route.request().method());
    return methods.length === 1 ? route.fulfill({ status: 503, json: { error: "unavailable" } }) : route.fulfill({ json: { keys } });
  });
  await page.goto("/dashboard/endpoint");
  const panel = page.locator("#require-api-key");
  await expect(panel).toContainText("Could not load API keys.");
  await expect(panel).not.toContainText("No API keys yet");
  await panel.getByRole("button", { name: "Retry" }).click();
  await expect(panel.getByRole("listitem")).toHaveCount(2);
  expect(methods).toEqual(["GET", "GET"]);
});
