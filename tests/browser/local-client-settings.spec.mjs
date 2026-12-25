import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

const local = "http://127.0.0.1:20128/v1";
const remote = "https://gateway.example/alternate/v1";
const saved = "team/one";
const credential = "fixture-selected-key-never-preview";
const tools = {
  droid: baseUrl => ({ settings: { customModels: [{ id: "custom:Kitsune Router-0", model: saved, baseUrl }] } }),
  openclaw: baseUrl => ({ settings: {
    agents: { defaults: { model: { primary: `kitsunerouter/${saved}` } } },
    models: { providers: { kitsunerouter: { baseUrl } } },
  }, agents: [{ id: "research", currentModel: "team/two" }] }),
  cowork: baseUrl => ({ cowork: { provider: "gateway", baseUrl, models: [saved], plugins: [], localPlugins: [], customPlugins: [] } }),
};

for (const [tool, details] of Object.entries(tools)) {
  test(`${tool} retries loading, scopes selected credentials to the endpoint, and refreshes after a successful retry`, async ({ page }) => {
    const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
    expect(login.status()).toBe(200);
    let blocked = true;
    let current = local;
    const submissions = [];
    await page.route("**/api/keys", route => route.fulfill({ json: { keys: [{ name: "Office", key: credential, isActive: true }] } }));
    await page.route(`**/api/cli-tools/${tool}-settings`, route => {
      if (route.request().method() === "POST") {
        const body = route.request().postDataJSON();
        submissions.push(body);
        if (!body.apiKey) return route.fulfill({ status: 400, json: { error: "Select a key for this gateway." } });
        current = body.baseUrl;
        return route.fulfill({ json: { success: true, message: "Profile saved." } });
      }
      if (blocked) return route.fulfill({ status: 409, json: { error: "Check the current profile." } });
      return route.fulfill({ json: { installed: true, hasKitsuneRouter: true, hasSavedCredential: true, ...details(current) } });
    });
    await page.goto(`/dashboard/cli-tools/${tool}`);
    const card = page.locator(".integration-config-card");
    await expect(card.getByRole("alert")).toContainText("Check the current profile.");
    await expect(card.getByText(/not detected/)).toHaveCount(0);
    blocked = false;
    await card.getByRole("button", { name: "Retry" }).click();
    const keys = card.getByRole("combobox", { name: "API key" });
    await expect(keys).toHaveValue("");
    await keys.selectOption({ index: 1 });
    await expect(card).not.toContainText(credential);
    await card.getByRole("button", { name: /Manual Config/ }).click();
    const manual = page.getByRole("dialog");
    await expect(manual.locator("pre")).toContainText(saved);
    await expect(manual.locator("pre")).not.toContainText(/fixture-selected-key|sk_kitsunerouter|your_api_key/);
    await manual.getByRole("button", { name: "Close" }).click();
    const urls = card.getByRole("combobox").filter({ has: page.getByRole("option", { name: "Custom URL..." }) });
    await urls.selectOption({ label: "Custom URL..." });
    await card.getByPlaceholder("https://example.com/v1").fill(remote);
    await expect(keys).toHaveValue("");
    const apply = card.getByRole("button", { name: /Apply/ });
    await apply.click();
    await expect(card.getByRole("alert")).toContainText("Select a key for this gateway.");
    expect(submissions[0]).toMatchObject({ baseUrl: remote, preserveCredential: false });
    expect(submissions[0]).not.toHaveProperty("apiKey");
    await keys.selectOption({ index: 1 });
    await apply.click();
    await expect(card.getByRole("status")).toContainText("Profile saved.");
    await expect(card.locator("span").filter({ hasText: remote })).toBeVisible();
    await expect(keys).toHaveValue("");
    expect(submissions[1]).toMatchObject({ apiKey: credential, baseUrl: remote });
    if (tool === "openclaw") expect(submissions[1].agentModels).toEqual({ research: "team/two" });
  });
}
