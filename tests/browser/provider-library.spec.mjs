import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

test.beforeEach(async ({ page }) => {
  expect((await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } })).status()).toBe(200);
});

test("ready custom credentials sort first; disabled history, unknown checks and pauses are not ready", async ({ page }) => {
  await page.clock.install();
  const nodes = ["A unconfigured", "B disabled", "C unverified", "D paused", "Z connected"].map((name, i) => ({
    type: "openai-compatible", id: `openai-compatible-chat-${i}`, name, apiType: "chat",
  }));
  const row = (index, id, extra = {}) => ({
    provider: nodes[index].id, id, isActive: true, authType: "api_key", testStatus: "active", ...extra,
  });
  const connections = [
    row(1, "disabled", { isActive: false }), row(2, "unverified", { testStatus: "unknown" }),
    row(3, "paused", { pausedUntil: new Date(Date.now() + 60_000).toISOString() }),
    row(4, "live"), row(4, "conflict", { authType: "apikey" }),
    row(4, "prior-error", { isActive: false, testStatus: "error", errorCode: 401 }),
  ];
  const writes = [];
  let offline = true;
  await page.route("**/api/provider-nodes", route => route.fulfill({ json: { nodes } }));
  await page.route("**/api/providers", route => offline
    ? route.fulfill({ status: 503, json: { error: "Offline" } }) : route.fulfill({ json: { connections } }));
  await page.route("**/api/providers/*", route => {
    const id = new URL(route.request().url()).pathname.split("/").pop();
    const body = route.request().postDataJSON();
    writes.push([id, body]);
    if (id === "conflict") return route.fulfill({ status: 409, json: {} });
    const connection = connections.find(item => item.id === id);
    Object.assign(connection, body);
    return route.fulfill({ json: { connection } });
  });
  await page.goto("/dashboard/providers");
  const custom = page.locator("#custom-providers");
  const titles = custom.getByRole("heading", { level: 3 });
  const card = name => custom.locator(".provider-library-card").filter({ has: page.getByRole("heading", { name, exact: true }) });
  const filter = page.getByRole("combobox", { name: "Filter providers by connection status" });
  await expect(page.locator(".provider-library-workspace").getByRole("alert")).toContainText("Could not load saved connections.");
  await expect(filter).toBeDisabled();
  await expect(custom.getByText("No connections", { exact: true })).toHaveCount(0);
  await expect(custom.getByRole("switch")).toHaveCount(0);
  offline = false;
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await expect(titles.first()).toHaveText("Z connected");
  await expect(card("Z connected")).toContainText("2 Connected");
  await expect(card("Z connected")).not.toContainText("Error");
  await expect(card("B disabled")).toContainText("Disabled");
  await expect(card("C unverified")).toContainText("1 unverified");
  await expect(card("D paused")).toContainText("1 paused");
  await filter.selectOption("paused");
  await expect(titles).toHaveText(["D paused"]);
  await page.clock.fastForward(65_000);
  await expect(custom).toHaveCount(0);
  await filter.selectOption("active");
  await expect(titles).toHaveText(["D paused", "Z connected", "C unverified"]);
  await card("Z connected").getByRole("switch").press("Space");
  await expect(page.locator(".provider-library-workspace").getByRole("alert")).toContainText("Connections updated: 1. Failed: 1.");
  await expect(card("Z connected")).toContainText("1 Connected");
  await expect(card("Z connected").getByRole("switch")).toHaveAttribute("aria-checked", "true");
  expect(writes.sort()).toEqual([["conflict", { isActive: false }], ["live", { isActive: false }]]);
});

test("the API key metric counts discoverable chat cards and a revoked key stays unavailable", async ({ page }) => {
  const held = { id: "key", provider: "openai", authType: "apikey", name: "Inactive key",
    isActive: false, testStatus: "needs_reauth", lastError: "private-key-error" };
  await page.route("**/api/providers", route => route.fulfill({ json: { connections: [held] } }));
  await page.route("**/api/provider-nodes", route => route.fulfill({ json: { nodes: [] } }));
  await page.goto("/dashboard/providers");
  const category = page.getByRole("group", { name: "Provider library" }).getByRole("button", { name: /API Key Providers/ });
  await category.click();
  const catalog = page.locator("#api-key-providers");
  const expand = catalog.getByRole("button", { name: /^Show all/ });
  if (await expand.isVisible()) await expand.click();
  const rows = catalog.locator(".provider-library-card");
  const count = await rows.count();
  expect(count).toBeGreaterThan(0);
  await expect(category).toContainText(String(count));
  await expect(page.locator(".provider-page-metrics div").filter({ hasText: "API key providers" }).locator("dd")).toHaveText(String(count));
  const row = rows.filter({ has: page.locator('a[href="/dashboard/providers/openai"]') });
  await expect(row).toContainText("Sign-in required: 1");
  await expect(row.getByRole("switch")).toBeDisabled();
  await expect(row).not.toContainText("private-key-error");
});

test("restricted and verification-required accounts offer clear next steps without leaking the upstream rejection", async ({ page }) => {
  const connections = ["TOS_VIOLATION", "VALIDATION_REQUIRED"].map((providerAccessFailure, index) => ({
    id: `review-${index}`, provider: "antigravity", authType: "oauth", name: `Review ${index}`,
    providerAccessFailure, isActive: false, testStatus: "restricted", lastError: "private-policy-detail",
  }));
  await page.route("**/api/providers", route => route.fulfill({ json: { connections } }));
  await page.route("**/api/oauth/antigravity/risk-status", route => route.fulfill({ json: { accepted: false } }));
  await page.goto("/dashboard/providers/antigravity");
  await expect(page.getByText("Terms restriction. Contact the provider to request a review.")).toBeVisible();
  await expect(page.getByText("Complete verification with the provider before reconnecting.")).toBeVisible();
  for (const row of connections) await expect(page.getByRole("group", { name: row.name, exact: true }).getByRole("switch")).toBeDisabled();
  await expect(page.locator("body")).not.toContainText("private-policy-detail");
});

test("Test All separates skipped and inconclusive probes and surfaces policy denials without exposing raw details", async ({ page }) => {
  const connections = Array.from({ length: 41 }, (_, index) => ({
    id: `test-${index}`, provider: "gemini", authType: "apikey", name: `Fixture ${index}`, isActive: true, testStatus: "active",
  }));
  const tests = [];
  const held = {
    provider: "claude", id: "held", name: "Restricted fixture", authType: "oauth", isActive: false,
    claudeAccessFailure: "claude_account_on_hold", testStatus: "restricted",
  };
  await page.route("**/api/providers", route => route.fulfill({ json: { connections: [held, ...connections] } }));
  await page.route("**/api/provider-nodes", route => route.fulfill({ json: { nodes: [] } }));
  await page.route("**/api/providers/test-batch", route => {
    tests.push(route.request().postDataJSON());
    const results = connections.map((row, i) => ({
      provider: row.provider, connectionId: row.id, connectionName: row.name, valid: i !== 1 && i !== 40,
      skipped: i === 0, inconclusive: i === 1,
      ...(i === 40 && { code: "upstream_account_policy_denied", statusCode: 403, error: "private probe details" }),
    }));
    return route.fulfill({ json: { results, mode: "free", summary: { total: 41, passed: 39, failed: 2 } } });
  });
  await page.goto("/dashboard/providers");
  await expect(page.getByRole("button", { name: "Test all API Key connections" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Test all OAuth connections" })).toBeDisabled();
  const claude = page.locator(".provider-library-card").filter({ has: page.locator('a[href="/dashboard/providers/claude"]') });
  await expect(claude).toContainText("1 restricted");
  await expect(claude.getByRole("switch")).toBeDisabled();
  const testGroup = page.getByRole("button", { name: "Test all Free provider connections" });
  await testGroup.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Test Results", exact: true });
  await expect(dialog.getByText("38 passed", { exact: true })).toBeVisible();
  await expect(dialog.getByText("1 failed", { exact: true })).toBeVisible();
  await expect(dialog.getByText("1 skipped", { exact: true })).toBeVisible();
  await expect(dialog.getByText("1 inconclusive", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Fixture 40", { exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Next page" }).press("Space");
  await expect(dialog.getByText("Fixture 40", { exact: true })).toBeVisible();
  await expect(dialog.getByText("restricted", { exact: true })).toBeVisible();
  await expect(dialog).not.toContainText("private probe details");
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  const gemini = page.locator('a[href="/dashboard/providers/gemini"]');
  await expect(gemini).toContainText("1 restricted");
  await expect(gemini).toContainText("40 Connected");
  await page.getByRole("combobox", { name: "Filter providers by connection status" }).selectOption("restricted");
  await expect(gemini).toBeVisible();
  await expect(testGroup).toBeDisabled();
  expect(tests).toEqual([{ mode: "free" }]);
});
