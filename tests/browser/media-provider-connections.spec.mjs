import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

const provider = "selfhosted-stt";

async function openPool(page, count) {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  const errors = [], operations = [];
  page.on("pageerror", error => errors.push(error.message));
  const until = new Date(Date.now() + 120_000).toISOString();
  const accounts = Array.from({ length: count }, (_, i) => ({
    id: `media-${i + 1}`, name: `Account ${i + 1}`, provider, authType: "apikey", isActive: true,
    priority: i + 1, testStatus: "unavailable", modelLock_old: "2000-01-01T00:00:00Z", modelLock_live: until,
  }));
  // Browser-local synthetic pool only. Neither credentials nor live provider
  // tests go through to the gateway; native SQLite ordering has its own tests.
  await page.route("**/api/providers", route => route.fulfill({ json: { connections: [
    { id: "other", provider: "openai", name: "Other provider", priority: 1 }, ...accounts,
  ] } }));
  await page.route("**/api/providers/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const id = path.split("/")[3];
    const index = accounts.findIndex(row => row.id === id);
    const method = request.method();
    const body = request.postDataJSON();
    if (method !== "GET") operations.push({ method, path, body });
    if (index === -1) return route.fulfill({ status: 404, json: { error: "Unknown fixture account" } });
    if (method === "POST" && path.endsWith("/test")) return route.fulfill({ json: { valid: true } });
    if (method === "DELETE") {
      accounts.splice(index, 1);
      return route.fulfill({ json: {} });
    }
    if (method !== "PUT") return route.fulfill({ status: 405, json: {} });
    if (body.move) {
      const to = index + (body.move.direction === "up" ? -1 : 1);
      if (body.move.provider !== provider || accounts[to]?.id !== body.move.neighborId) {
        return route.fulfill({ status: 409, json: { code: "STALE_CONNECTION_ORDER" } });
      }
      [accounts[index], accounts[to]] = [accounts[to], accounts[index]];
      accounts[to].priority = to + 1;
      accounts[index].priority = index + 1;
      return route.fulfill({ json: {
        connection: { id, priority: to + 1 }, neighbor: { id: accounts[index].id, priority: index + 1 },
      } });
    }
    Object.assign(accounts[index], body);
    return route.fulfill({ json: { connection: accounts[index] } });
  });
  await page.route("**/api/settings", route => route.fulfill({ json: {} }));
  await page.route("**/api/proxy-pools?*", route => route.fulfill({ json: { proxyPools: [] } }));
  await page.route("**/api/keys", route => route.fulfill({ json: { keys: [] } }));
  await page.route("**/api/tunnel/status", route => route.fulfill({ json: { publicUrl: null } }));
  await page.route("**/api/models/alias", route => route.fulfill({ json: { aliases: {} } }));
  await page.route("**/api/models/custom", route => route.fulfill({ json: { models: [] } }));
  await page.goto(`/dashboard/media-providers/stt/${provider}`);
  const card = page.locator("#provider-connections");
  const row = number => card.getByRole("group", { name: `Account ${number}`, exact: true });
  const button = name => card.getByRole("button", { name, exact: true });
  const list = card.getByRole("group", { name: "Connections", exact: true });
  await expect(row(1)).toBeVisible();
  return { card, list, button, row, accounts, operations, errors };
}

test("a phone mounts 40 of 1,000 media accounts and reorders a paused key across the last page boundary", async ({ page }) => {
  await page.clock.install();
  const { card, list, button, row, operations, errors } = await openPool(page, 1000);
  const switches = list.getByRole("switch");
  await expect(switches).toHaveCount(40);
  await expect(card.getByText("1–40 / 1000")).toBeVisible();
  await expect(button("Previous page")).toBeDisabled();
  await expect(row(1).getByRole("button", { name: "Move up" })).toBeDisabled();
  await expect(row(41)).toHaveCount(0);
  await expect(list.getByText("unavailable", { exact: true })).toHaveCount(40);
  await button("Last Page").tap();
  await expect(card.getByText("961–1000 / 1000")).toBeFocused();
  await expect(switches).toHaveCount(40);
  await expect(row(1)).toHaveCount(0);
  await expect(button("Next page")).toBeDisabled();
  await expect(row(1000).getByRole("button", { name: "Move down" })).toBeDisabled();
  expect(await list.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);

  const toggle = row(961).getByRole("switch", { name: "Account 961" });
  await toggle.tap();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(row(961).getByText("disabled", { exact: true })).toBeVisible();
  await row(961).getByRole("button", { name: "Move up" }).press("Enter");
  await expect(row(960).getByText("#961")).toBeVisible();
  await expect(row(961)).toHaveCount(0);
  await button("Previous page").press("Enter");
  await expect(row(961).getByText("#960")).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await row(961).getByRole("button", { name: "Move down" }).tap();
  await expect(row(960).getByText("#960")).toBeVisible();
  await button("Next page").press("Enter");
  await expect(row(961).getByText("#961")).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  const put = body => ({ method: "PUT", path: "/api/providers/media-961", body });
  expect(operations).toEqual([
    put({ isActive: false }),
    put({ move: { provider, direction: "up", neighborId: "media-960" } }),
    put({ move: { provider, direction: "down", neighborId: "media-960" } }),
  ]);
  await expect(list.getByText("unavailable", { exact: true })).toHaveCount(39);
  await page.clock.fastForward(130_000);
  await expect(list.getByText("active", { exact: true })).toHaveCount(39);
  await button("First Page").press("Space");
  await expect(row(1)).toBeVisible();
  await expect(switches).toHaveCount(40);
  await expect(list.getByText("active", { exact: true })).toHaveCount(40);
  expect(errors).toEqual([]);
});

test("the last partial page edits and tests the selected key, then returns to a populated page on deletion", async ({ page }) => {
  const { card, button, row, operations, errors } = await openPool(page, 41);
  await button("Next page").press("Enter");
  await expect(card.getByRole("switch")).toHaveCount(1);
  await row(41).getByRole("button", { name: "Edit" }).press("Enter");
  const editor = page.getByRole("dialog", { name: "Edit Connection", exact: true });
  await expect(editor.getByLabel("Priority", { exact: true })).toHaveValue("41");
  await editor.getByRole("button", { name: "Test Connection" }).click();
  await expect(editor.getByText("Valid", { exact: true })).toBeVisible();
  await editor.getByLabel("Name", { exact: true }).fill("Renamed 41");
  await editor.getByRole("button", { name: "Save", exact: true }).click();
  await expect(editor).not.toBeVisible();
  const renamed = card.getByRole("group", { name: "Renamed 41", exact: true });
  await renamed.getByRole("button", { name: "Delete" }).press("Enter");
  await page.getByRole("dialog", { name: "Delete Connection" }).getByRole("button", { name: "Confirm" }).press("Enter");
  await expect(card.getByRole("switch")).toHaveCount(40);
  await expect(row(40).getByRole("button", { name: "Move down" })).toBeDisabled();
  await expect(button("Next page")).toHaveCount(0);
  await expect(renamed).toHaveCount(0);
  expect(operations.map(({ method, path }) => `${method} ${path}`)).toEqual([
    "POST /api/providers/media-41/test", "PUT /api/providers/media-41", "DELETE /api/providers/media-41",
  ]);
  expect(operations[1].body).toMatchObject({ name: "Renamed 41", priority: 41 });
  expect(errors).toEqual([]);
});

test("a retired image service retains its saved accounts without offering a new key or generation", async ({ page }) => {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  const calls = [];
  await page.route("**/api/providers", route => route.fulfill({ json: { connections: [
    { id: "saved-image", provider: "stability-ai", name: "Existing image key", isActive: true, testStatus: "active" },
  ] } }));
  await page.route("**/api/combos", route => route.fulfill({ json: { combos: [] } }));
  await page.route("**/api/settings", route => route.fulfill({ json: {} }));
  await page.route("**/api/proxy-pools?*", route => route.fulfill({ json: { proxyPools: [] } }));
  await page.route("**/api/providers/saved-image/**", route => { calls.push(route.request().method()); return route.abort(); });
  await page.goto("/dashboard/media-providers/image");
  const card = page.locator('a[href="/dashboard/media-providers/image/stability-ai"]');
  await expect(card).toContainText("Retired by the provider");
  await expect(card).not.toContainText("Connected");
  await card.click();
  await expect(page.getByText("Existing image key", { exact: true })).toBeVisible();
  await expect(page.getByText(/Stability AI retired its direct image API/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Release notes" })).toHaveAttribute("href", "https://docs.stability.ai/release-notes");
  await expect(page.getByRole("link", { name: /Test Example|Get API Key/ })).toHaveCount(0);
  const connections = page.locator("#provider-connections");
  await expect(connections.getByRole("button", { name: /^(Add|Add Connection|Test|Enable Selected)$/ })).toHaveCount(0);
  await expect(connections.getByRole("button", { name: /Delete/ }).first()).toBeVisible();
  expect(calls).toEqual([]);
});

test("media library shows failed reads and only activates eligible accounts after verified writes", async ({ page }) => {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  const connections = [
    { id: "held", provider: "openai", name: "Held", isActive: false, testStatus: "restricted" },
    { id: "revoked", provider: "openai", name: "Revoked", isActive: false, testStatus: "needs_reauth" },
    { id: "good", provider: "openai", name: "Available", isActive: false, testStatus: "active" },
    { id: "wrong", provider: "openai", name: "Stale", isActive: false, testStatus: "active" },
    { id: "another", provider: "stability-ai", name: "Other", isActive: false },
  ];
  let unavailable = true;
  const writes = [];
  await page.route("**/api/combos", route => route.fulfill({ json: { combos: [] } }));
  await page.route("**/api/providers", route => unavailable
    ? route.fulfill({ status: 503, json: { error: "private" } })
    : route.fulfill({ json: { connections } }));
  await page.route("**/api/providers/*", route => {
    const request = route.request();
    const id = new URL(request.url()).pathname.split("/").at(-1);
    writes.push({ id, active: request.postDataJSON().isActive });
    return route.fulfill({ json: { connection: { id: id === "good" ? id : "foreign", isActive: true } } });
  });
  await page.goto("/dashboard/media-providers/image");
  const alert = page.getByRole("alert").filter({ hasText: "Could not load providers." });
  await expect(alert).toBeVisible();
  unavailable = false;
  await alert.getByRole("button", { name: "Retry" }).click();
  const card = page.locator(".provider-library-card").filter({ has: page.locator('a[href="/dashboard/media-providers/image/openai"]') });
  await expect(card).toContainText("1 restricted");
  await expect(card).toContainText("Sign-in required: 1");
  await card.getByRole("switch").click();
  await expect(page.getByText("Connections updated: 1. Failed: 1.")).toBeVisible();
  await expect(card).toContainText("1 Connected");
  await expect(card).toContainText("1 disabled");
  expect(writes.sort((a, b) => a.id.localeCompare(b.id))).toEqual([{ id: "good", active: true }, { id: "wrong", active: true }]);
});

test("switching media providers opens the first page of the new pool", async ({ page }) => {
  const { card, button, row, accounts, operations } = await openPool(page, 41);
  await button("Next page").press("Enter");
  await expect(row(41)).toBeVisible();
  // Keep both providers multipage: clamping alone would leave page 2 selected.
  for (let i = 2; i <= 42; i++) accounts.push({
    id: `other-${i}`, provider: "openai", name: `Other ${i}`, priority: i, isActive: true,
  });
  await page.route("**/api/combos", route => route.fulfill({ json: { combos: [] } }));
  await page.getByRole("link", { name: "Back to Speech To Text", exact: true }).click();
  await page.locator('a[href="/dashboard/media-providers/stt/openai"]').click();
  await expect(card.getByText("1–40 / 42")).toBeVisible();
  await expect(button("Previous page")).toBeDisabled();
  await expect(card.getByRole("switch", { name: "Other provider", exact: true })).toBeVisible();
  await expect(row(41)).toHaveCount(0);
  expect(operations).toEqual([]);
});

test("a conflicting move refreshes the changed order without replaying or moving the wrong neighbor", async ({ page }) => {
  const { card, button, row, accounts, operations } = await openPool(page, 41);
  await button("Next page").click();
  await expect(row(41)).toBeVisible();
  // A sibling dashboard removed the previous neighbor after our initial read.
  accounts.splice(39, 1);
  accounts[39].priority = 40;
  await row(41).getByRole("button", { name: "Move up" }).click();
  await expect(card.getByRole("alert")).toContainText("Failed to save");
  await expect(row(41).getByText("#40")).toBeVisible();
  await expect(button("Next page")).toHaveCount(0);
  expect(operations).toHaveLength(1);
  await row(41).getByRole("button", { name: "Move up" }).press("Enter");
  await expect(row(41).getByText("#39")).toBeVisible();
  await expect(card.getByRole("alert")).toHaveCount(0);
  expect(operations[1].body.move.neighborId).toBe("media-39");
});

test("media selection is page-local and a failed disable remains selected without changing hidden accounts", async ({ page }) => {
  const { card, button, row, accounts, operations, errors } = await openPool(page, 42);
  await card.getByRole("checkbox", { name: "Select page" }).check();
  await expect(button("Enable Selected")).toBeDisabled();
  await button("Next page").press("Enter");
  await expect(button("Disable Selected")).toHaveCount(0);
  const failed = [];
  await page.route("**/api/providers/media-42", route => {
    failed.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: { error: "Changed account" } });
  });
  await card.getByRole("checkbox", { name: "Select Account 41" }).press("Space");
  await card.getByRole("checkbox", { name: "Select Account 42" }).press("Shift+Space");
  await button("Disable Selected").press("Enter");
  await expect(card.getByRole("alert")).toHaveText("Connections updated: 1. Failed: 1.");
  await expect(row(41).getByRole("switch")).toHaveAttribute("aria-checked", "false");
  await expect(row(42).getByRole("switch")).toHaveAttribute("aria-checked", "true");
  await expect(card.getByRole("checkbox", { name: "Select Account 42" })).toBeChecked();
  await expect(card.getByRole("checkbox", { name: "Select Account 41" })).not.toBeChecked();
  await card.getByRole("combobox", { name: "Filter connections by status" }).selectOption("disabled");
  await expect(button("Disable Selected")).toHaveCount(0);
  await expect(row(41).getByRole("button", { name: "Move up" })).toBeDisabled();
  await expect(row(42)).toHaveCount(0);
  await card.getByRole("searchbox", { name: "Search connections" }).fill("Account 42");
  await expect(card.getByText("No connections match your filters.")).toBeVisible();
  await button("Clear filters").tap();
  await expect(row(1)).toBeVisible();
  expect(accounts.filter(account => !account.isActive).map(account => account.id)).toEqual(["media-41"]);
  expect(operations).toEqual([{ method: "PUT", path: "/api/providers/media-41", body: { isActive: false } }]);
  expect(failed).toEqual([{ isActive: false }]);
  expect(errors).toEqual([]);
});

test("held accounts cannot be reactivated individually or as part of a media selection", async ({ page }) => {
  const { card, button, row, accounts, operations } = await openPool(page, 2);
  Object.assign(accounts[0], { isActive: false, testStatus: "needs_reauth" });
  Object.assign(accounts[1], { isActive: false, providerAccessFailure: "account_suspended" });
  await page.reload();
  for (const number of [1, 2]) {
    await expect(row(number).getByRole("switch")).toBeDisabled();
    await card.getByRole("checkbox", { name: `Select Account ${number}`, exact: true }).check();
  }
  await expect(button("Enable Selected")).toBeDisabled();
  await expect(row(1)).toContainText("Reconnect with a new credential.");
  expect(operations).toEqual([]);
});

test("media account pauses expire separately from manual disablement and failed saves preserve the draft", async ({ page }) => {
  await page.clock.install();
  const { card, row, accounts, operations } = await openPool(page, 2);
  const until = new Date(Date.now() + 120_000).toISOString();
  accounts[0].pausedUntil = until;
  await page.reload();
  const pause = row(1).getByText(/Paused until/);
  await expect(pause).toBeVisible();
  await expect(pause.locator("time")).toHaveAttribute("datetime", until);
  await expect(row(1).getByRole("switch")).toHaveAttribute("aria-checked", "true");
  await row(1).getByRole("switch").tap();
  await expect(row(1).getByText("disabled", { exact: true })).toBeVisible();
  await expect(pause).toBeVisible();
  await page.clock.fastForward(130_000);
  await expect(pause).toHaveCount(0);
  await expect(row(1).getByRole("switch")).toHaveAttribute("aria-checked", "false");
  expect(operations).toEqual([{ method: "PUT", path: "/api/providers/media-1", body: { isActive: false } }]);
  await page.route("**/api/providers/media-1", route => route.fulfill({ status: 409, json: { error: "private response" } }));
  await row(1).getByRole("button", { name: "Edit", exact: true }).tap();
  const editor = page.getByRole("dialog", { name: "Edit Connection", exact: true });
  await editor.getByLabel("Name", { exact: true }).fill("Not yet saved");
  await editor.getByRole("button", { name: "Save", exact: true }).tap();
  await expect(editor.getByRole("alert")).toContainText("Connection not saved");
  await expect(editor.getByLabel("Name", { exact: true })).toHaveValue("Not yet saved");
  await expect(card.getByText("private response")).toHaveCount(0);
});

test("media Add clears closed credentials and validates only the current endpoint and pool", async ({ page }) => {
  const { card, button } = await openPool(page, 1);
  const checks = [];
  await page.route("**/api/proxy-pools?*", route => route.fulfill({ json: { proxyPools: [
    { id: "p1", name: "Fixture proxy", isActive: true, proxyUrl: "http://proxy.invalid:8080" },
  ] } }));
  await page.route("**/api/providers/validate", route => {
    checks.push(route.request().postDataJSON());
    return route.fulfill({ json: { valid: true } });
  });
  await page.reload();
  await expect(card.getByRole("switch", { name: "Account 1" })).toBeVisible();
  await button("Add").tap();
  const dialog = page.getByRole("dialog", { name: /^Add .*API Key$/ });
  const key = dialog.getByLabel("API Key", { exact: true });
  const pool = dialog.getByLabel("Proxy Pool", { exact: true });
  await key.fill("synthetic-credential");
  await dialog.getByLabel("Base URL", { exact: true }).fill("https://speech.invalid/transcribe");
  await pool.selectOption("p1");
  await dialog.getByRole("button", { name: "Check", exact: true }).tap();
  await expect(dialog.getByText("Valid", { exact: true })).toBeVisible();
  await pool.selectOption("__none__");
  await expect(dialog.getByText("Valid", { exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(dialog).not.toBeVisible();
  await button("Add").tap();
  await expect(key).toHaveValue("");
  await expect(pool).toHaveValue("__none__");
  await expect(dialog.getByLabel("Base URL", { exact: true })).toHaveValue("");
  expect(checks).toEqual([{
    provider, apiKey: "synthetic-credential", proxyPoolId: "p1",
    providerSpecificData: { baseUrl: "https://speech.invalid/transcribe" },
  }]);
});
