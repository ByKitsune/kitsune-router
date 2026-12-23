import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

test("partial recorded costs stay legible and link to pricing without changing saved estimates", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const response = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(response.status()).toBe(200);
  const costCoverage = {
    totalCost: { knownCost: 3.5, unknownRequests: 2 },
    inputCost: { knownCost: 2.5, unknownRequests: 2 },
    cachedCost: { knownCost: 0.25, unknownRequests: 0 },
    outputCost: { knownCost: 0.75, unknownRequests: 2 },
  };
  const model = {
    rawModel: "synthetic-dynamic-model", provider: "bykitsune", requests: 12,
    promptTokens: 1000, cachedTokens: 100, completionTokens: 100,
    totalCost: null, cost: null, inputCost: null, cachedCost: 0.25, outputCost: null,
    costCoverage, lastUsed: new Date().toISOString(),
  };
  const byAccount = {
    first: { ...model, accountName: "main", connectionId: "account-alpha", requests: 10, promptTokens: 800, completionTokens: 80,
      costCoverage: { ...costCoverage, totalCost: { knownCost: 2, unknownRequests: 2 },
        inputCost: { knownCost: 1.5, unknownRequests: 2 }, outputCost: { knownCost: 0.25, unknownRequests: 2 } } },
    legacy: { ...model, accountName: "main", connectionId: "account-alpha", rawModel: "", modelAllocationUnknown: true,
      requests: 1, promptTokens: 100, cachedTokens: 0, completionTokens: 10,
      totalCost: 0, cost: 0, inputCost: null, cachedCost: 0, outputCost: null,
      costCoverage: { totalCost: { knownCost: 0, unknownRequests: 0 }, inputCost: { knownCost: null, unknownRequests: null },
        cachedCost: { knownCost: 0, unknownRequests: 0 }, outputCost: { knownCost: null, unknownRequests: null } } },
    second: { ...model, accountName: "main", connectionId: "account-beta", requests: 1, promptTokens: 100, cachedTokens: 0, completionTokens: 10,
      totalCost: 1.5, cost: 1.5, inputCost: 1, cachedCost: 0, outputCost: 0.5,
      costCoverage: { totalCost: { knownCost: 1.5, unknownRequests: 0 }, inputCost: { knownCost: 1, unknownRequests: 0 },
        cachedCost: { knownCost: 0, unknownRequests: 0 }, outputCost: { knownCost: 0.5, unknownRequests: 0 } } },
  };
  // This response is synthetic recorded history; no provider, billing or model
  // catalog service is contacted and no usage records are written.
  await page.route("**/api/usage/stats?*", route => route.fulfill({ json: {
    totalRequests: 12, totalPromptTokens: 1000, totalCachedTokens: 100, totalCompletionTokens: 100,
    totalCost: null, costCoverage, byModel: { synthetic: model }, byAccount,
  } }));
  await page.route("**/api/usage/chart?*", route => route.fulfill({ json: [] }));
  await page.goto("/dashboard/usage");
  const coverage = page.getByRole("complementary", { name: "Recorded price coverage", exact: true });
  await expect(coverage).toBeVisible();
  await expect(coverage).toContainText("2 unpriced");
  const total = page.locator("tr.group-summary td").last();
  await expect(total).toContainText("$3.50");
  await expect(total).toContainText("known subtotal");
  await expect(total).toContainText("2 unpriced");
  expect(await total.evaluate(element => element.innerText)).toMatch(/\$3\.50\s+known subtotal\s+2 unpriced/);
  await coverage.getByText("Why can prices be missing?", { exact: true }).click();
  await expect(coverage).toContainText("A recorded $0.00 can mean no charge or no tokens used for that component.");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole("combobox", { name: "Group usage by", exact: true }).selectOption("account");
  await expect(page.locator("tr.group-summary")).toHaveCount(2);
  await expect(page.locator("tr.group-summary").first()).toContainText("account-alpha");
  await expect(page.locator("tr.group-summary").last()).toContainText("account-beta");
  await page.locator("tr.group-summary").first().getByRole("button").click();
  await expect(page.locator("tr.group-detail")).toHaveCount(2);
  await expect(page.locator("tr.group-detail").first()).toContainText("main");
  await expect(page.locator("tr.group-detail").filter({ hasText: "Model allocation unavailable" })).toHaveCount(1);
  const breakdownMetric = page.getByRole("button", { name: "Costs", exact: true }).locator("..");
  await breakdownMetric.getByRole("button", { name: "Tokens", exact: true }).click();
  await expect(coverage).not.toBeVisible();
  await breakdownMetric.getByRole("button", { name: "Costs", exact: true }).click();
  await coverage.getByRole("link", { name: "Review pricing", exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard\/settings\/pricing$/);
  await expect(page.getByRole("button", { name: "Edit Pricing", exact: true })).toBeEnabled();
});

test("separate retired keys with the same mask keep their own totals and expandable models", async ({ page }) => {
  expect((await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } })).status()).toBe(200);
  const common = { keyName: "sk-twins***", provider: "fixture", requests: 1, promptTokens: 2, completionTokens: 1, cachedTokens: 0 };
  const byApiKey = {
    first: { ...common, keyGroupId: "anon-12345678abcdef", rawModel: "first-model", cost: 0.5 },
    second: { ...common, keyGroupId: "anon-87654321abcdef", rawModel: "other-model", cost: 0.25 },
    third: { ...common, keyGroupId: "anon-12345678abcdef", rawModel: "third-model", cost: 1 },
  };
  await page.route("**/api/usage/stats?*", route => route.fulfill({ json: {
    totalRequests: 3, totalPromptTokens: 6, totalCompletionTokens: 3, totalCost: 1.75, byApiKey,
  } }));
  await page.route("**/api/usage/chart?*", route => route.fulfill({ json: [] }));
  await page.goto("/dashboard/usage");
  await page.getByRole("combobox", { name: "Group usage by" }).selectOption("apiKey");
  const summaries = page.locator("tr.group-summary");
  await expect(summaries).toHaveCount(2);
  const first = summaries.filter({ hasText: "anon-12345678" });
  await expect(first).toContainText("$1.50");
  await expect(summaries.filter({ hasText: "anon-87654321" })).toContainText("$0.25");
  await first.getByRole("button").click();
  const details = page.locator("tr.group-detail");
  await expect(details).toHaveCount(2);
  await expect(details.filter({ hasText: "first-model" })).toHaveCount(1);
  await expect(details.filter({ hasText: "third-model" })).toHaveCount(1);
});

test("Codex credits remain separate from USD and history requires a fresh explicit preview", async ({ page }) => {
  const response = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(response.status()).toBe(200);
  const pricedAt = "2026-12-22T17:04:00.000Z";
  const summary = {
    totalRequests: 1, totalCost: null, costCoverage: { totalCost: { knownCost: null, unknownRequests: 1 } },
    apiEquivalent: { requests: 1, priced: 1, subtotal: 0.02724 },
    purchasedCredits: { requests: 1, priced: 1, subtotal: 0.681 },
  };
  const operations = [];
  let enabled = false;
  await page.route("**/api/usage/current-pricing*", async route => {
    const request = route.request();
    if (request.method() === "GET") {
      return route.fulfill({ json: {
        ...summary, pricedAt, subscriptionApiEstimates: enabled,
        models: [{ ...summary, provider: "codex", model: "gpt-6.3-astra" }],
      } });
    }
    const body = request.postDataJSON();
    operations.push(body);
    if (request.method() === "PATCH") {
      enabled = body.subscriptionApiEstimates;
      return route.fulfill({ json: body });
    }
    return route.fulfill({ json: {
      ...body, pricedAt, eligible: 1, checked: 1, skipped: 0, updated: body.dryRun ? 0 : 1,
      previousKnownCost: 0, estimatedCost: 0.02724, recovered: 1, refreshed: 0, apiReferences: 1,
    } });
  });
  await page.goto("/dashboard/usage");
  const box = page.getByRole("region", { name: "Usage at current rates" });
  await expect(box).toContainText("0.681");
  await expect(box).not.toContainText("$0.681");
  await box.getByText("Compare estimates by model").click();
  await expect(box.getByRole("row", { name: /gpt-6.3-astra/ })).toContainText("0.681");
  await box.getByText("Update usage estimates", { exact: true }).click();
  const include = box.getByRole("checkbox", { name: /Include Codex/ });
  await expect(include).not.toBeChecked();
  await include.check();
  const preview = box.getByRole("button", { name: "Preview changes" });
  const apply = box.getByRole("button", { name: "Apply changes (1)" });
  expect(operations).toHaveLength(0);
  await preview.click();
  await expect(apply).toBeVisible();
  expect(operations[0]).toMatchObject({ mode: "missing", includeApiReferences: true, dryRun: true });
  await box.getByRole("combobox").selectOption("refresh");
  await expect(apply).toHaveCount(0);
  await preview.click();
  await apply.click();
  await expect(box).toContainText("1 updated");
  expect(operations[2]).toEqual({ ...operations[1], mode: "refresh", dryRun: false, confirm: true, pricedAt });
  const future = box.getByRole("checkbox", { name: /Record API equivalents/ });
  await expect(future).not.toBeChecked();
  await future.click();
  await expect(future).toBeChecked();
  expect(operations[3]).toEqual({ subscriptionApiEstimates: true });
});

test("account headers sort the displayed label and active metric when switching between costs and tokens", async ({ page }) => {
  const response = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(response.status()).toBe(200);
  const row = { provider: "openai", requests: 1, completionTokens: 1, cachedTokens: 0, outputCost: 0, cachedCost: 0 };
  const byAccount = {
    first: { ...row, accountName: "Alpha", connectionId: "a", rawModel: "z-model", promptTokens: 20, inputCost: 3, totalCost: 3 },
    second: { ...row, accountName: "Beta", connectionId: "b", rawModel: "a-model", promptTokens: 40, inputCost: 1, totalCost: 1 },
  };
  await page.route("**/api/usage/stats?*", route => route.fulfill({ json: {
    totalRequests: 2, totalPromptTokens: 60, totalCachedTokens: 0, totalCompletionTokens: 2, totalCost: 4, byAccount,
  } }));
  await page.route("**/api/usage/chart?*", route => route.fulfill({ json: [] }));
  await page.goto("/dashboard/usage");
  await page.getByRole("combobox", { name: "Group usage by" }).selectOption("account");
  const table = page.locator(".usage-data-table");
  const first = table.locator("tr.group-summary").first();
  const header = label => table.getByRole("columnheader", { name: label });
  await expect(table.getByRole("columnheader").first()).toContainText("Account");
  await expect(header("Account")).toHaveAttribute("aria-sort", "ascending");
  await expect(first).toContainText("Alpha");
  await header("Account").getByRole("button").click();
  await expect(first).toContainText("Beta");
  await header("Input Cost").getByRole("button").click();
  await expect(header("Input Cost")).toHaveAttribute("aria-sort", "ascending");
  await expect(first).toContainText("Beta");
  const metrics = page.getByRole("button", { name: "Costs", exact: true }).locator("..");
  await metrics.getByRole("button", { name: "Tokens", exact: true }).click();
  await expect(header("Input Tokens")).toHaveAttribute("aria-sort", "ascending");
  await expect(first).toContainText("Alpha");
  await header("Input Tokens").getByRole("button").click();
  await expect(first).toContainText("Beta");
  await metrics.getByRole("button", { name: "Costs", exact: true }).click();
  await expect(header("Input Cost")).toHaveAttribute("aria-sort", "descending");
  await expect(first).toContainText("Alpha");
});
