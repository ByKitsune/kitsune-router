import { expect, test } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

const saved = { base_url: "http://127.0.0.1:20128/v1", model: "fixture/saved" };
const tools = {
  "deepseek-tui": { client: "codewhale", settings: { "providers.openai": saved } },
  "grok-build": { settings: { model: saved } },
  jcode: { config: { providers: { kitsunerouter: { base_url: saved.base_url, default_model: saved.model } } } },
};

test("jcode keeps manual models, selects a new default and removes only a managed row", async ({ page }) => {
  const auth = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(auth.status()).toBe(200);
  const submissions = [];
  await page.route("**/api/keys", route => route.fulfill({ json: { keys: [{ key: "fixture-jcode-key", isActive: true }] } }));
  await page.route("**/api/cli-tools/jcode-settings", route => {
    const req = route.request();
    if (req.method() === "POST") {
      submissions.push(req.postDataJSON());
      return route.fulfill({ json: { success: true } });
    }
    return route.fulfill({ json: { installed: true, hasKitsuneRouter: true, hasSavedCredential: true, config: {
      providers: { kitsunerouter: { default_model: saved.model, base_url: saved.base_url, models: [
        { id: saved.model, managed: true }, { id: "team/manually-configured", managed: false }, { id: "team/old", managed: true },
      ] } },
    } } });
  });
  await page.goto("/dashboard/cli-tools/jcode");
  const card = page.locator(".integration-config-card");
  const manual = card.getByRole("listitem").filter({ hasText: "team/manually-configured" });
  await expect(manual).toBeVisible();
  await expect(manual.getByRole("button", { name: "Remove" })).toHaveCount(0);
  await card.getByRole("listitem").filter({ hasText: "team/old" }).getByRole("button", { name: "Remove" }).click();
  const additional = card.getByRole("textbox", { name: "Additional model ID" });
  await additional.fill("team/new");
  await additional.press("Enter");
  await card.getByRole("listitem").filter({ hasText: "team/new" }).getByRole("button", { name: "Set as default" }).click();
  await card.getByRole("combobox", { name: "API key" }).selectOption({ index: 1 });
  await card.getByRole("button", { name: /Manual Config/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText('default_model = "team/new"');
  await expect(dialog).toContainText('id = "fixture/saved"');
  await expect(dialog).toContainText('id = "team/manually-configured"');
  await expect(dialog).not.toContainText(/team\/old|fixture-jcode-key/);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await card.getByRole("button", { name: /Apply/ }).click();
  await expect(card.getByRole("status")).toContainText("applied successfully");
  expect(submissions).toEqual([{
    models: ["team/new", saved.model, "team/manually-configured"], removeModels: ["team/old"],
    baseUrl: saved.base_url, apiKey: "fixture-jcode-key",
  }]);
});

for (const [tool, detail] of Object.entries(tools)) {
  test(`${tool} retries settings, isolates explicit keys by URL, and surfaces rejected Apply`, async ({ page }) => {
    const auth = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
    expect(auth.status()).toBe(200);
    const key = "fixture-terminal-key";
    const submitted = [];
    let invalid = true;
    await page.route("**/api/keys", route => route.fulfill({ json: { keys: [{ key, isActive: true }] } }));
    await page.route(`**/api/cli-tools/${tool}-settings`, route => {
      if (route.request().method() === "POST") {
        const body = route.request().postDataJSON();
        submitted.push(body);
        return body.apiKey === key ? route.fulfill({ json: { success: true } })
          : route.fulfill({ status: 400, json: { error: "Choose a key for this endpoint" } });
      }
      if (invalid) return route.fulfill({ status: 409, json: { error: "Invalid terminal config" } });
      return route.fulfill({ json: { installed: true, hasKitsuneRouter: true, ...detail } });
    });
    await page.goto(`/dashboard/cli-tools/${tool}`);
    const card = page.locator(".integration-config-card");
    await expect(card.getByRole("alert")).toContainText("Invalid terminal config");
    invalid = false;
    await card.getByRole("button", { name: "Retry" }).click();
    const keys = card.getByRole("combobox", { name: "API key" });
    const endpoint = card.getByRole("combobox").filter({ has: page.getByRole("option", { name: "Custom URL..." }) });
    const apply = card.getByRole("button", { name: /Apply/ });
    await expect(keys).toHaveValue("");
    await expect(card.getByPlaceholder("provider/model-id", { exact: true })).toHaveValue(saved.model);
    await keys.selectOption({ index: 1 });
    expect(await keys.innerHTML()).not.toContain(key);
    await endpoint.selectOption({ label: "Custom URL..." });
    await expect(apply).toBeDisabled();
    await card.getByPlaceholder("https://example.com/v1").fill("https://outside.example/team");
    await expect(keys).toHaveValue("");
    await card.getByRole("button", { name: /Manual Config/ }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("https://outside.example/team/v1");
    await expect(dialog).not.toContainText(/fixture-terminal-key|sk_kitsunerouter|sk_9router/);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await apply.click();
    await expect(card.getByRole("alert")).toContainText("Choose a key for this endpoint");
    expect(submitted[0]).not.toHaveProperty("apiKey");
    expect(submitted[0].baseUrl).toBe("https://outside.example/team/v1");
    await keys.selectOption({ index: 1 });
    await apply.click();
    await expect(card.getByRole("status")).toContainText("applied successfully");
    expect(submitted[1]).toMatchObject({ apiKey: key, baseUrl: "https://outside.example/team/v1" });
  });
}
