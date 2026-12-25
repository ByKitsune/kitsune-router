import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

const firstId = "shared-1-first-key-4242";
const secondId = "shared-1-second-key-4242";
const row = {
  keyName: "Team", provider: "fixture", requests: 1, cost: null,
  promptTokens: 500, cachedTokens: 0, completionTokens: 15,
};
const byApiKey = {
  one: { ...row, keyId: firstId, rawModel: "first-model" },
  two: { ...row, keyId: secondId, rawModel: "second-model" },
};

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.ok()).toBe(true);
  await page.route("**/api/usage/stats?*", route => route.fulfill({ json: {
    totalRequests: 2, totalPromptTokens: 1000, totalCompletionTokens: 30, totalCachedTokens: 0, totalCost: null,
    byModel: byApiKey, byApiKey,
  } }));
  await page.route("**/api/usage/chart?*", route => {
    const today = new URL(route.request().url()).searchParams.get("period") === "today";
    return route.fulfill({ json: [{ label: today ? "00:00" : "Dec 25", tokens: 1030, cost: today ? null : 0.00000025 }] });
  });
});

test("a single elapsed hour is visible, an unknown cost is not free and the chosen period survives reload", async ({ page }) => {
  await page.goto("/dashboard/usage?period=invalid&sortBy=requests");
  const period = page.getByRole("group", { name: "Usage period" });
  await expect(period.getByRole("button", { name: "Today" })).toHaveAttribute("aria-pressed", "true");
  const chart = page.locator(".usage-chart");
  await expect(chart).toContainText("Partial hour");
  await expect(chart).toContainText("1,030");
  await expect(chart.locator("circle.usage-chart-bucket")).toBeVisible();
  await chart.getByRole("button", { name: "Cost", exact: true }).click();
  await expect(chart).toContainText("No complete cost estimates were recorded.");
  await expect(chart).not.toContainText("$0.00");
  await period.getByRole("button", { name: "7D" }).click();
  await expect(chart).toContainText("Partial day");
  await expect(chart).toContainText("$0.00000025");
  expect(new URL(page.url()).searchParams.get("sortBy")).toBe("requests");
  await page.reload();
  await expect(period.getByRole("button", { name: "7D" })).toHaveAttribute("aria-pressed", "true");
  await expect(chart).toContainText("Dec 25");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test("leaving a private request trace drops only the trace filter", async ({ page }) => {
  await page.goto("/dashboard/usage?tab=details&requestId=synthetic-trace&period=7d");
  await page.getByRole("group", { name: "Usage views" }).getByRole("button", { name: "Overview", exact: true }).click();
  await expect(page.locator(".usage-chart")).toContainText("Partial day");
  expect(new URL(page.url()).searchParams.has("requestId")).toBe(false);
  await page.goBack();
  await expect(page.getByRole("searchbox", { name: "Request ID" })).toHaveValue("synthetic-trace");
});

test("disclosure state and visible key identifiers stay distinct across grouping changes", async ({ page }) => {
  await page.goto("/dashboard/usage");
  const table = page.getByRole("table", { name: "Usage breakdown table" });
  const group = page.getByRole("combobox", { name: "Group usage by" });
  const model = table.getByRole("button", { name: "first-model", exact: true });
  await model.press("Enter");
  await expect(model).toHaveAttribute("aria-expanded", "true");
  await group.selectOption("apiKey");
  const first = table.getByRole("button", { name: new RegExp(firstId) });
  const second = table.getByRole("button", { name: new RegExp(secondId) });
  await expect(first).toHaveAttribute("aria-expanded", "false");
  await second.press("Enter");
  await expect(table.locator(".group-detail")).toContainText("second-model");
  await group.selectOption("model");
  await expect(model).toHaveAttribute("aria-expanded", "true");
  await group.selectOption("apiKey");
  await expect(first).toHaveAttribute("aria-expanded", "false");
  await expect(second).toHaveAttribute("aria-expanded", "true");
  await expect(table.locator(".group-detail")).toContainText("second-model");
});
