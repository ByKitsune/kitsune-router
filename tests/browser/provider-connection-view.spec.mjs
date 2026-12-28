import { expect, test } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

// Use a real dashboard session with browser-local account metadata. Inference,
// credentials and persistent provider settings never leave the fixture.
test.beforeEach(async ({ page }) => {
  expect((await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } })).status()).toBe(200);
});

async function accountsView(page, provider, accounts, options = {}) {
  const writes = [], checks = [], errors = [], reads = { accounts: 0, settings: 0 };
  page.on("pageerror", error => errors.push(error.message));
  const refuse = route => {
    errors.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
    return route.fulfill({ status: 400, json: {} });
  };
  await page.route("**/v1/**", refuse);
  await page.route("**/api/models/test", refuse);
  await page.route("**/api/provider-nodes", route => route.fulfill({ json: { nodes: [] } }));
  await page.route("**/api/proxy-pools?*", route => route.fulfill({ json: { proxyPools: [] } }));
  await page.route("**/api/models/alias", route => route.fulfill({ json: { aliases: {} } }));
  await page.route("**/api/models/custom", route => route.fulfill({ json: { models: [] } }));
  await page.route("**/api/models/disabled**", route => route.fulfill({ json: { ids: [] } }));
  await page.route("**/api/settings", route => {
    if (route.request().method() !== "GET") return refuse(route);
    reads.settings++;
    return route.fulfill({ json: {} });
  });
  await page.route("**/api/providers", route => {
    if (route.request().method() !== "GET") return refuse(route);
    reads.accounts++;
    if (options.offline) return route.fulfill({ status: 503, json: { error: "Private response" } });
    return route.fulfill({ json: { connections: accounts } });
  });
  await page.route("**/api/providers/**", route => {
    const request = route.request();
    const [, , , id, action] = new URL(request.url()).pathname.split("/");
    const index = accounts.findIndex(row => row.id === id);
    if (index < 0) return refuse(route);
    if (action === "models" && request.method() === "GET") return route.fulfill({ json: { models: [] } });
    if (action === "test" && request.method() === "POST" && options.probe) {
      checks.push(id);
      return route.fulfill({ json: options.probe(accounts[index]) });
    }
    if (action) return refuse(route);
    if (request.method() === "DELETE") {
      writes.push([id, "delete"]);
      accounts.splice(index, 1);
      accounts.forEach((row, i) => { row.priority = i + 1; });
      return route.fulfill({ json: { message: "Deleted" } });
    }
    if (request.method() !== "PUT") return refuse(route);
    const body = request.postDataJSON();
    writes.push([id, body]);
    Object.assign(accounts[index], body);
    return route.fulfill({ json: { connection: accounts[index] } });
  });
  await page.goto(options.library ? "/dashboard/providers" : `/dashboard/providers/${provider}`);
  const card = page.locator("#provider-connections");
  const list = card.getByRole("group", { name: "Connections", exact: true });
  const row = name => list.getByRole("group", { name, exact: true });
  const checkbox = name => card.getByRole("checkbox", { name: `Select ${name}`, exact: true });
  const button = name => card.getByRole("button", { name, exact: true });
  const sort = card.getByRole("combobox", { name: "Sort connections" });
  const status = card.getByRole("combobox", { name: "Filter connections by status" });
  const search = card.getByRole("searchbox", { name: "Search connections" });
  return { card, list, row, checkbox, button, sort, status, search, writes, checks, errors, reads };
}

const pool = (provider, count) => Array.from({ length: count }, (_, i) => ({
  id: `row-${i + 1}`, provider, priority: i + 1, name: `Key ${i + 1}`, authType: "apikey", isActive: true, testStatus: "active",
}));

test("a 1,000-key view selects only visible sorted ranges without changing routing priority", async ({ page }) => {
  const accounts = pool("groq", 1000);
  accounts[1].isActive = false;
  const { card, list, row, checkbox, button, sort, search, writes, checks, errors, reads } = await accountsView(page, "groq", accounts);
  await expect(list.getByRole("switch")).toHaveCount(40);
  const initial = { ...reads };
  await sort.selectOption("enabled");
  await expect(row("Key 2")).toHaveCount(0);
  await expect(row("Key 3").getByRole("button", { name: "Move up" })).toBeDisabled();
  await checkbox("Key 1").click();
  await checkbox("Key 5").click({ modifiers: ["Shift"] });
  await expect(card.getByText("4 selected", { exact: true })).toBeVisible();
  await checkbox("Key 5").click();
  await checkbox("Key 3").press("Shift+Space");
  await expect(card.getByText("1 selected", { exact: true })).toBeVisible();
  await expect(checkbox("Key 1")).toBeChecked();
  await checkbox("Key 5").press("Space");
  await checkbox("Key 3").press("Shift+Space");
  await button("Disable Selected").press("Enter");
  await expect(card.getByText("Updated: 4", { exact: true })).toBeVisible();
  expect(writes.sort()).toEqual([1, 3, 4, 5].map(i => [`row-${i}`, { isActive: false }]));
  await button("Last Page").press("Enter");
  await expect(card.getByText("961–1000 / 1000")).toBeFocused();
  await expect(row("Key 1").getByRole("switch")).not.toBeChecked();
  await checkbox("Key 1").check();
  await search.fill("Key 999");
  await expect(button("Enable Selected")).toHaveCount(0);
  await expect(row("Key 999")).toBeVisible();
  await expect(button("Test Connection One-by-One")).toBeDisabled();
  await button("Clear filters").click();
  await expect(sort).toHaveValue("priority");
  await expect(list.getByRole("switch").first()).toHaveAccessibleName("Key 1");
  await expect(row("Key 2").getByRole("button", { name: "Move up" })).toBeEnabled();
  expect(reads).toEqual(initial);
  expect(checks).toEqual([]);
  expect(errors).toEqual([]);
});

test("failed checks refresh saved health once and never label a replacement credential", async ({ page }) => {
  const rows = pool("groq", 4);
  Object.assign(rows[0], { isActive: false, testStatus: "error", lastError: "Request failed: Bearer synthetic-redacted-key", errorCode: 401 });
  Object.assign(rows[1], { isActive: false, testStatus: "restricted", lastError: "private-policy-detail", errorCode: 403 });
  Object.assign(rows[2], { credentialEpoch: "initial" });
  Object.assign(rows[3], { credentialEpoch: "before" });
  const { card, list, row, button, sort, status, search, checks, errors, reads, writes } = await accountsView(page, "groq", rows, {
    probe(account) {
      if (account.id === "row-3") Object.assign(account, { testStatus: "error", lastError: "Unauthorized", errorCode: 401 });
      else Object.assign(account, { name: "Replacement", credentialEpoch: "after" });
      return { valid: false, statusCode: 401, error: "Private probe response" };
    },
  });
  await expect(row("Key 1")).toContainText("Request failed: Bearer [REDACTED]");
  await expect(list).not.toContainText("synthetic-redacted-key");
  await expect(list).not.toContainText("private-policy-detail");
  const initial = { ...reads };
  await button("Test Connection One-by-One").click();
  await expect(row("Replacement")).toBeVisible();
  expect(checks).toEqual(["row-3", "row-4"]);
  expect(reads).toEqual({ ...initial, accounts: initial.accounts + 1 });
  await expect(list).not.toContainText("Private probe response");
  await expect(row("Key 3")).toContainText("Unauthorized");
  await expect(row("Replacement")).not.toContainText("Failed");
  await status.selectOption("failed");
  await expect(list.getByRole("switch")).toHaveCount(1);
  await expect(row("Key 3")).toBeVisible();
  await status.selectOption("auth");
  await sort.selectOption("name");
  await search.fill("401");
  await expect(list.getByRole("switch")).toHaveCount(2);
  await card.getByRole("checkbox", { name: "Select all", exact: true }).check();
  await button("Delete Selected (2)").click();
  expect(writes).toEqual([]);
  await page.getByRole("dialog").getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(page.getByText("No connections match your filters.")).toBeVisible();
  expect(writes.sort()).toEqual([["row-1", "delete"], ["row-3", "delete"]]);
  await button("Clear filters").click();
  await expect(row("Key 2").getByRole("switch")).toBeDisabled();
  await expect(row("Replacement").getByText("#2", { exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("a phone can filter plans, recover failed reads, and inspect independent pause and cooldown deadlines", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.clock.install();
  const accounts = pool("codex", 3);
  const until = seconds => new Date(Date.now() + 1000 * seconds).toISOString();
  for (const row of accounts) Object.assign(row, { authType: "oauth", providerSpecificData: { chatgptPlanType: row.id === "row-1" ? "plus" : "free" } });
  Object.assign(accounts[0], { lastRefreshAt: until(-600), updatedAt: until(-1), pausedUntil: until(90), rateLimitedUntil: until(150) });
  Object.assign(accounts[1], { isActive: false, testStatus: "needs_reauth" });
  Object.assign(accounts[2], { isActive: false, pausedUntil: until(90) });
  const options = { offline: true };
  const { card, list, row, button, status, errors, writes } = await accountsView(page, "codex", accounts, options);
  await expect(card.getByRole("alert")).toContainText("Could not load saved connections.");
  await expect(card).not.toContainText("No connections yet");
  options.offline = false;
  await button("Retry").click();
  await card.getByRole("combobox", { name: "Filter connections by plan" }).selectOption("plus");
  await expect(list.getByRole("switch")).toHaveCount(1);
  await expect(row("Key 1").getByText(/Last refresh:/).locator("time")).toHaveAttribute("datetime", accounts[0].lastRefreshAt);
  await expect(row("Key 1").getByText(/Paused until/).locator("time")).toHaveAttribute("datetime", accounts[0].pausedUntil);
  await expect(row("Key 1").getByText(/Cooldown/).locator("time")).toHaveAttribute("datetime", accounts[0].rateLimitedUntil);
  expect(await list.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
  await button("Clear filters").press("Space");
  await status.selectOption("paused");
  await expect(list.getByRole("switch")).toHaveCount(2);
  await card.getByRole("checkbox", { name: "Select all", exact: true }).check();
  await button("Delete Selected (2)").press("Enter");
  const confirmation = page.getByRole("dialog", { name: "Delete 2 Connections" });
  await expect(confirmation).toBeVisible();
  await page.clock.fastForward(100_000);
  await expect(card.getByText("No connections match your filters.")).toBeVisible();
  await confirmation.getByRole("button", { name: "Confirm", exact: true }).click();
  await expect(card.getByRole("alert")).toContainText("Failed: 2");
  await status.selectOption("healthy");
  await expect(list).toHaveCount(0);
  await page.clock.fastForward(60_000);
  await expect(row("Key 1")).toBeVisible();
  await status.selectOption("disabled");
  await expect(row("Key 2").getByRole("switch")).toBeDisabled();
  await expect(row("Key 3").getByRole("switch")).not.toBeChecked();
  expect(writes).toEqual([]);
  expect(errors).toEqual([]);
});

test("reversing a library switch confirms multiple activations and leaves individually disabled keys alone", async ({ page }) => {
  const accounts = pool("groq", 4);
  Object.assign(accounts[0], { isActive: false });
  Object.assign(accounts[1], { isActive: false, testStatus: "restricted" });
  const { writes, errors } = await accountsView(page, "groq", accounts, { library: true });
  const filter = page.getByRole("combobox", { name: "Filter providers by connection status" });
  await filter.selectOption("error");
  const provider = page.locator(".provider-library-card").filter({ has: page.locator('a[href="/dashboard/providers/groq"]') });
  const toggle = provider.getByRole("switch");
  await expect(provider).toContainText("1 restricted");
  await toggle.press("Space");
  await expect(toggle).not.toBeChecked();
  await toggle.press("Space");
  const dialog = page.getByRole("dialog", { name: "Enable provider" });
  await expect(dialog).toContainText("Enable 2 connections");
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  expect(writes.sort()).toEqual([["row-3", { isActive: false }], ["row-4", { isActive: false }]]);
  await toggle.click();
  await dialog.getByRole("button", { name: "Enable", exact: true }).click();
  await expect(provider).toContainText("2 Connected");
  expect(accounts.map(row => row.isActive)).toEqual([false, false, true, true]);
  expect(writes.slice(2).sort()).toEqual([["row-3", { isActive: true }], ["row-4", { isActive: true }]]);
  expect(errors).toEqual([]);
});
