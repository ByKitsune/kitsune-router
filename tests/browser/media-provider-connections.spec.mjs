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
