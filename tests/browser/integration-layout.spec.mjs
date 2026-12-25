import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

async function expectContained(page) {
  await expect.poll(() => page.evaluate(() => {
    const main = document.querySelector("#dashboard-content");
    return Boolean(main) && main.scrollWidth <= main.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1;
  })).toBe(true);
}

test.beforeEach(async ({ page }) => {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  await page.route("**/api/cli-tools/all-statuses", route => route.fulfill({ json: {
    claude: { installed: true, hasKitsuneRouter: true },
    codex: { installed: true, hasKitsuneRouter: false },
  } }));
  await page.route("**/api/cli-tools/claude-settings", route => route.fulfill({ json: { installed: false, settings: null } }));
  await page.route("**/api/cli-tools/antigravity-mitm", route => {
    expect(route.request().method()).toBe("GET");
    return route.fulfill({ json: { running: false, certExists: false, dnsStatus: {}, isAdmin: false, needsSudoPassword: true } });
  });
});

test("integration library filters actual connection status and recovers from an empty search", async ({ page }) => {
  await page.goto("/dashboard/cli-tools");
  const library = page.locator("#tool-integrations");
  const tiles = library.locator(".integration-tool-link");
  const filter = library.getByRole("button", { name: /^Connected/ });
  await expect(filter).toBeEnabled();
  const total = await tiles.count();
  expect(total).toBeGreaterThan(3);
  await filter.click();
  await expect(filter).toHaveAttribute("aria-pressed", "true");
  await expect(tiles).toHaveCount(1);
  await expect(tiles.first()).toHaveAttribute("href", "/dashboard/cli-tools/claude");
  await library.getByRole("searchbox", { name: "Search", exact: true }).fill("__no_matching_integration__");
  await expect(tiles).toHaveCount(0);
  await expect(library.getByText("No results", { exact: true })).toBeVisible();
  await library.getByRole("button", { name: "Reset", exact: true }).click();
  await expect(filter).toHaveAttribute("aria-pressed", "false");
  await expect(tiles).toHaveCount(total);
});

test("Hermes keeps a selected key scoped to its endpoint and shows config errors without suggesting an install", async ({ page }) => {
  const submitted = [];
  let invalid = true;
  await page.route("**/api/keys", route => route.fulfill({ json: { keys: [{ key: "fixture-local-key", isActive: true }] } }));
  await page.route("**/api/cli-tools/hermes-settings", route => {
    if (route.request().method() === "POST") {
      submitted.push(route.request().postDataJSON());
      return route.fulfill({ status: 400, json: { error: "Select a key for this endpoint" } });
    }
    if (invalid) return route.fulfill({ status: 409, json: { error: "Invalid Hermes config.yaml" } });
    return route.fulfill({ json: {
      installed: true, hasKitsuneRouter: true,
      settings: { model: { default: "fixture/model", base_url: "http://127.0.0.1:20128/v1" } },
    } });
  });
  await page.goto("/dashboard/cli-tools/hermes");
  const card = page.locator(".integration-config-card");
  await expect(card.getByRole("alert")).toContainText("Invalid Hermes config.yaml");
  await expect(card.getByText("Hermes Agent not detected locally")).toHaveCount(0);
  invalid = false;
  await card.getByRole("button", { name: "Retry" }).click();
  const endpoint = card.getByRole("combobox").filter({ has: page.getByRole("option", { name: "Custom URL..." }) });
  const keys = card.getByRole("combobox").filter({ has: page.getByRole("option", { name: "Select API key" }) });
  await expect(keys).toHaveValue("");
  await keys.selectOption({ index: 1 });
  await expect(keys).not.toContainText("fixture-local-key");
  await endpoint.selectOption({ label: "Custom URL..." });
  await card.getByPlaceholder("https://example.com/v1").fill("https://external.example/team");
  await expect(keys).toHaveValue("");
  await card.getByRole("button", { name: /Apply/ }).click();
  await expect(card.getByText("Select a key for this endpoint")).toBeVisible();
  expect(submitted).toEqual([{ model: "fixture/model", baseUrl: "https://external.example/team/v1" }]);
  await card.getByRole("button", { name: /Manual Config/ }).click();
  await expect(page.locator("pre").filter({ hasText: "KITSUNE_ROUTER_API_KEY" })).toHaveCount(2);
  await expect(page.locator("pre").filter({ hasText: /fixture-local-key|sk_kitsunerouter/ })).toHaveCount(0);
});

test("manual integration guides copy escaped config only on explicit selection and keep key material out of previews", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-write", "clipboard-read"]);
  const key = "private-fixture-setup-key";
  await page.route("**/api/keys", route => route.fulfill({ json: { keys: [
    { name: "Inactive", key: "inactive-fixture", isActive: false }, { name: "Template", key: "sk_kitsunerouter", isActive: true },
    { name: "Work", key, isActive: true },
  ] } }));
  await page.goto("/dashboard/cli-tools/roo");
  const card = page.locator(".integration-config-card");
  await expect(card).toContainText("OpenAI Compatible");
  await expect(card.locator("code")).toContainText("/v1");
  await page.goto("/dashboard/cli-tools/qwen");
  const copy = card.getByRole("button", { name: "Copy with API key" });
  const model = 'p/a"b {{apiKey}}';
  await card.getByRole("textbox", { name: "Model ID" }).fill(model);
  await expect(copy).toBeDisabled();
  const keys = card.getByRole("combobox", { name: "API key" });
  await expect(keys).not.toContainText(/Inactive|Template/);
  await keys.selectOption({ index: 1 });
  await expect(copy).toBeEnabled();
  await expect(card).not.toContainText(key);
  expect(await keys.innerHTML()).not.toContain(key);
  await copy.click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain(key);
  const config = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
  expect(config.security.auth.apiKey).toBe(key);
  expect(config.model.name).toBe(model);
  await card.getByRole("button", { name: "Copy model ID" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(model);
});
test("integration library, access, MITM and detail layouts fit phone and desktop widths", async ({ page }) => {
  for (const width of [390, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    for (const route of ["cli-tools", "endpoint", "mitm", "cli-tools/claude"]) {
      await page.goto(`/dashboard/${route}`);
      await expect(page.locator(".integration-workspace")).toBeVisible();
      await expectContained(page);
    }
  }
});

test("a changed local management destination cannot inherit the previously selected client key", async ({ page }) => {
  const privateKey = "management-fixture-key";
  await page.route("**/api/keys", route => route.fulfill({ json: { keys: [{ name: "Office", key: privateKey, isActive: true }] } }));
  await page.goto("/dashboard/mitm");
  const server = page.locator("#mitm-server");
  const control = server.getByRole("button", { name: /Start Server/ });
  const keys = server.getByRole("combobox", { name: "API key" });
  await expect(control).toBeDisabled();
  await expect(keys.getByRole("option", { name: /Office/ })).toHaveCount(1);
  await keys.selectOption({ index: 1 });
  await expect(control).toBeEnabled();
  expect(await server.innerHTML()).not.toContain(privateKey);
  await server.getByRole("textbox", { name: "Kitsune Router Base URL" }).fill("https://other.example");
  await expect(keys).toHaveValue("");
  await expect(control).toBeDisabled();
});
test("MITM tool configuration expands and collapses with keyboard without starting interception", async ({ page }) => {
  const mutations = [];
  page.on("request", request => {
    if (request.url().includes("/api/cli-tools/antigravity-mitm") && request.method() !== "GET") mutations.push(request.method());
  });
  await page.goto("/dashboard/mitm");
  const kiro = page.getByRole("button", { name: "Kiro", exact: true });
  await expect(kiro).toHaveAttribute("aria-expanded", "false");
  await kiro.focus();
  await page.keyboard.press("Enter");
  await expect(kiro).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Space");
  await expect(kiro).toHaveAttribute("aria-expanded", "false");
  expect(mutations).toEqual([]);
});
