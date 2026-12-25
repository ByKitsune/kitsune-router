import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

// Every OAuth and account request is synthetic, including Zed auto-import.
// Nothing opens a real authorization page or modifies account storage.
async function dashboard(page, provider) {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  const errors = [], starts = [], stops = [], exchanges = [], unexpected = [];
  const release = Promise.withResolvers();
  page.on("pageerror", error => errors.push(error.message));
  await page.context().route("https://idp.invalid/**", route => route.fulfill({ contentType: "text/html", body: "Synthetic sign-in" }));
  await page.route("**/api/providers", route => route.fulfill({ json: { connections: [] } }));
  await page.route("**/api/provider-nodes", route => route.fulfill({ json: { nodes: [] } }));
  await page.route("**/api/providers/*/models", route => route.fulfill({ json: { models: [] } }));
  await page.route("**/api/oauth/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.search || !url.pathname.startsWith(`/api/oauth/${provider}/`)) unexpected.push(request.url());
    const action = url.pathname.split("/").at(-1);
    if (action === "auto-import") return route.fulfill({ json: { found: false } });
    if (request.method() !== "POST") unexpected.push(request.method());
    const data = request.postDataJSON();
    if (action === "start-proxy") {
      const state = `state-${starts.length + 1}`;
      const auth = {
        state, codeVerifier: `opaque-${state}`,
        redirectUri: provider === "zed" ? "http://127.0.0.1:58443/" : "http://localhost:1455/auth/callback",
        serverSide: true, authUrl: `https://idp.invalid/authorize?state=${state}`,
      };
      starts.push(auth);
      return route.fulfill({ json: auth });
    }
    if (action === "poll-status") return route.fulfill({ json: { status: "pending" } });
    if (action === "stop-proxy") {
      stops.push(data);
      return route.fulfill({ json: { success: true } });
    }
    if (action === "exchange") {
      exchanges.push(data);
      if (data.callbackUrl === "code=foreign&state=other") {
        return route.fulfill({ status: 400, json: { code: "invalid_callback", error: "Invalid callback for this login." } });
      }
      await release.promise;
      return route.fulfill({ json: { success: true } });
    }
    unexpected.push(action);
    return route.fulfill({ status: 400, json: { error: "Unexpected request" } });
  });
  await page.goto(`/dashboard/providers/${provider}`);
  const add = page.getByRole("button", { name: "Add Connection", exact: true });
  await add.click();
  const dialog = page.getByRole("dialog", { name: provider === "zed" ? "Connect Zed" : "Connect OpenAI Codex" });
  await expect(dialog.getByLabel("Authorization URL")).toHaveValue(/state-1$/);
  return { errors, unexpected, starts, stops, exchanges, release, add, dialog,
    callback: dialog.getByLabel("Callback URL", { exact: true }),
    connect: dialog.getByRole("button", { name: "Connect", exact: true }) };
}

test("a standalone callback is removed from history, not displayed or stored, and can be copied explicitly", async ({ page, context }) => {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const input = "/callback?code=4/synthetic-credential&state=standalone";
  await page.goto(input);
  const copy = page.getByRole("button", { name: "Copy callback URL" });
  await expect(copy).toBeVisible();
  expect(new URL(page.url()).search).toBe("");
  await expect(page.locator("body")).not.toContainText("synthetic-credential");
  expect(await page.evaluate(() => localStorage.getItem("oauth_callback"))).toBeNull();
  await copy.click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(new URL(input, page.url()).href);
  await page.goto("/callback?code=synthetic-credential&state=one&state=two");
  await expect(page.getByRole("heading", { name: "Invalid or expired callback" })).toBeVisible();
  await expect(copy).toBeHidden();
  expect(new URL(page.url()).search).toBe("");
});

test("a remote Codex login can correct a malformed callback and submit one original query while automatic polling is active", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const ui = await dashboard(page, "codex");
  await expect(ui.callback).toBeEditable();
  await ui.callback.fill("code=foreign&state=other");
  await ui.connect.click();
  await expect(ui.dialog.getByRole("alert")).toBeVisible();
  await expect(ui.callback).toHaveAttribute("aria-invalid", "true");
  await expect(ui.callback).toHaveAccessibleDescription(/Invalid callback for this login\./);
  expect(ui.stops).toEqual([]);
  await ui.callback.fill("code=4/synthetic%2Bvalue&state=state-1");
  await ui.connect.click();
  try {
    await expect(ui.dialog.getByRole("button", { name: "Connecting…" })).toBeDisabled();
    await expect(ui.callback).toBeDisabled();
    await expect.poll(() => ui.exchanges.length).toBe(2);
    expect(ui.exchanges[1]).toEqual({
      callbackUrl: "code=4/synthetic%2Bvalue&state=state-1", state: "state-1",
      codeVerifier: "opaque-state-1", redirectUri: "http://localhost:1455/auth/callback",
    });
  } finally { ui.release.resolve(); }
  await expect(ui.dialog).toBeHidden();
  await expect.poll(() => ui.stops).toEqual([{ state: "state-1" }]);
  expect(ui.starts).toHaveLength(1);
  expect(ui.unexpected).toEqual([]);
  expect(ui.errors).toEqual([]);
});

test("Zed offers manual callback, not a paste-token tab; closing and reopening releases only the previous state", async ({ page }) => {
  const ui = await dashboard(page, "zed");
  await expect(ui.dialog.getByRole("button", { name: /Paste token/ })).toHaveCount(0);
  await ui.callback.fill("http://127.0.0.1:58443/?user_id=1&access_token=synthetic");
  await ui.dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(ui.dialog).toBeHidden();
  await expect.poll(() => ui.stops).toEqual([{ state: "state-1" }]);
  await ui.add.click();
  await expect(ui.dialog.getByLabel("Authorization URL")).toHaveValue(/state-2$/);
  await expect(ui.callback).toHaveValue("");
  await expect(ui.connect).toBeDisabled();
  await ui.callback.fill("user_id=1&access_token=synthetic");
  ui.release.resolve();
  await ui.connect.click();
  await expect(ui.dialog).toBeHidden();
  await expect.poll(() => ui.stops).toEqual([{ state: "state-1" }, { state: "state-2" }]);
  expect(ui.exchanges).toEqual([{
    state: "state-2", codeVerifier: "opaque-state-2", redirectUri: "http://127.0.0.1:58443/",
    callbackUrl: "user_id=1&access_token=synthetic",
  }]);
  expect(ui.unexpected).toEqual([]);
  expect(ui.errors).toEqual([]);
});
