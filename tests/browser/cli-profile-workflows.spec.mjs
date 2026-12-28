import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

const baseUrl = "http://127.0.0.1:20128/v1";
const key = "synthetic-profile-key";
test.beforeEach(async ({ page }) => {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  await page.route("**/api/keys", route => route.fulfill({ json: { keys: [{ name: "Selected key", key }] } }));
  await page.route("**/api/providers", route => route.fulfill({ json: { connections: [] } }));
  await page.route("**/api/settings", route => route.fulfill({ json: {} }));
  await page.route("**/api/tunnel/status", route => route.fulfill({ json: {} }));
  await page.route("**/api/models/alias", route => route.fulfill({ json: { aliases: {} } }));
});

async function expectContained(page) {
  await expect.poll(() => page.evaluate(() => {
    const main = document.querySelector("#dashboard-content");
    return main && main.scrollWidth <= main.clientWidth + 1 && document.documentElement.scrollWidth <= innerWidth + 1;
  })).toBe(true);
}

for (const width of [390, 1440]) {
  test(`Hermes switches profiles without carrying a key, draft or reset across homes at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 880 });
    const changes = [];
    await page.route("**/api/cli-tools/hermes-profiles", route => route.fulfill({ json: { profiles: [
      { name: "default" }, { name: "work" }, { name: "other" },
    ] } }));
    await page.route("**/api/cli-tools/hermes-settings*", route => {
      const request = route.request();
      const profile = new URL(request.url()).searchParams.get("profile") || "default";
      if (request.method() !== "GET") {
        changes.push([profile, request.method(), request.postDataJSON()]);
        return route.fulfill({ json: { success: true } });
      }
      return route.fulfill({ json: { profile, installed: true, hasKitsuneRouter: true, hasSavedCredential: true, canReset: true,
        settings: { model: { base_url: baseUrl, default: `team/${profile}-model` } } } });
    });
    await page.goto("/dashboard/cli-tools/hermes");
    const card = page.locator(".integration-config-card");
    const profile = card.getByRole("combobox", { name: "Hermes profile" });
    const model = card.getByRole("textbox", { name: "Default Model" });
    const keys = card.getByRole("combobox", { name: "API key" });
    await expect(model).toHaveValue("team/default-model");
    await keys.selectOption({ index: 1 });
    await model.fill("team/unsaved");
    await profile.selectOption("work");
    await expect(model).toHaveValue("team/work-model");
    await expect(keys).toHaveValue("");
    await model.fill("team/work-updated");
    await card.getByRole("button", { name: "Apply", exact: true }).click();
    await expect(card.getByRole("status")).toContainText("successfully");
    await profile.selectOption("other");
    await expect(model).toHaveValue("team/other-model");
    await keys.selectOption({ index: 1 });
    await card.getByRole("button", { name: "Manual Config" }).click();
    const preview = page.getByRole("dialog");
    await expect(preview).toContainText("~/.hermes/profiles/other/config.yaml");
    await expect(preview).toContainText("${KITSUNE_ROUTER_API_KEY}");
    await expect(preview).not.toContainText(key);
    await preview.getByRole("button", { name: "Close" }).click();
    await card.getByRole("button", { name: "Reset", exact: true }).click();
    await expect.poll(() => changes.length).toBe(2);
    expect(changes).toEqual([["work", "POST", { model: "team/work-updated", baseUrl }], ["other", "DELETE", null]]);
    await expectContained(page);
  });
}

test("a late Hermes profile response cannot replace the active draft or change its destination", async ({ page }) => {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route("**/api/cli-tools/hermes-profiles", route => route.fulfill({ json: { profiles: [{ name: "work" }, { name: "home" }] } }));
  await page.route("**/api/cli-tools/hermes-settings*", async route => {
    const profile = new URL(route.request().url()).searchParams.get("profile") || "default";
    if (profile === "work") { entered.resolve(); await release.promise; }
    await route.fulfill({ json: { profile, installed: true, settings: { model: { default: `p/${profile}`, base_url: baseUrl } } } });
  });
  await page.goto("/dashboard/cli-tools/hermes");
  const picker = page.getByRole("combobox", { name: "Hermes profile" });
  const aborted = page.waitForEvent("requestfailed", req => req.url().endsWith("hermes-settings?profile=work"));
  try {
    await picker.selectOption("work");
    await entered.promise;
    await picker.selectOption("home");
    await expect(page.getByLabel("Default Model", { exact: true })).toHaveValue("p/home");
    expect((await aborted).failure().errorText).toMatch(/abort|cancel/i);
  } finally { release.resolve(); }
  await expect(picker).toHaveValue("home");
});

test("Pi uses the active runtime inventory and preserves an edited model during bulk addition", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 920 });
  const writes = [];
  const saved = { id: "user/hand-set", contextWindow: 88000, maxTokens: 4400, input: ["text"] };
  const id = "fixture-free-catalog";
  const value = `oc/${id}`;
  const caps = { vision: true, contextWindow: 48000, maxOutput: 9000, reasoning: true };
  await page.route("**/api/models", route => route.fulfill({ json: { models: [{ fullModel: value, caps }] } }));
  await page.route("**/api/provider-nodes", route => route.fulfill({ json: { nodes: [] } }));
  await page.route("**/api/models/custom", route => route.fulfill({ json: { models: [
    { providerAlias: "oc", id, name: id, type: "llm", caps },
    { providerAlias: "oc", id: "fixture-free-disabled", type: "llm" },
  ] } }));
  await page.route("**/api/models/disabled*", route => route.fulfill({ json: { disabled: { oc: ["fixture-free-disabled"] } } }));
  await page.route("**/api/combos*", route => route.fulfill({ json: { combos: [] } }));
  await page.route("**/api/providers/kilo/free-models", route => route.fulfill({ json: { models: [] } }));
  await page.route("**/api/cli-tools/pi-settings", route => {
    const request = route.request();
    if (request.method() !== "GET") {
      writes.push({ method: request.method(), body: request.postDataJSON() });
      return route.fulfill({ json: { success: true } });
    }
    return route.fulfill({ json: { installed: true, canReset: true, hasSavedCredential: true, hasKitsuneRouter: true,
      settings: { baseUrl, models: [saved] } } });
  });
  await page.goto("/dashboard/cli-tools/pi");
  const card = page.locator(".integration-config-card");
  await expect(card).toContainText("user/hand-set");
  await expect(card).toContainText("~/.pi/agent/models.json");
  await card.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Pi model settings" });
  await expect(editor.getByLabel("Context window")).toHaveValue("88000");
  await editor.getByLabel("Max output tokens").fill("-5");
  await expect(editor.getByRole("button", { name: "Save" })).toBeDisabled();
  await editor.getByLabel("Max output tokens").fill("4000");
  await editor.getByLabel("Image input").check();
  await editor.getByLabel("Reasoning").check();
  await editor.getByLabel("max", { exact: true }).check();
  await editor.getByLabel("medium", { exact: true }).uncheck();
  await editor.getByRole("button", { name: "Save" }).click();
  await card.getByRole("button", { name: "Add Model" }).click();
  const picker = page.getByRole("dialog", { name: "Select Model", exact: true });
  await expect(picker.getByTitle(value, { exact: true })).toBeVisible();
  await expect(picker.getByTitle("oc/fixture-free-disabled", { exact: true })).toHaveCount(0);
  await picker.getByRole("button", { name: "Add all active models" }).click();
  await expect(picker).not.toBeVisible();
  await expectContained(page);
  await card.getByRole("combobox", { name: "API key" }).selectOption({ index: 1 });
  await card.getByRole("button", { name: "Manual Config" }).click();
  const preview = page.getByRole("dialog");
  await expect(preview).toContainText("$KITSUNE_ROUTER_API_KEY");
  await expect(preview).not.toContainText(key);
  const manual = JSON.parse(await preview.locator("pre").textContent()).providers.kitsunerouter;
  expect(manual.models.find(row => row.id === value)).toMatchObject({ input: ["text", "image"], reasoning: true });
  await preview.getByRole("button", { name: "Close" }).click();
  await card.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(card.getByRole("status")).toContainText("successfully");
  expect(writes[0].body.models[0]).toEqual({ id: saved.id, maxTokens: 4000, input: ["text", "image"], reasoning: true,
    thinkingLevelMap: { max: "max", medium: null } });
  expect(writes[0].body.models.some(row => row.id === value)).toBe(true);
  expect(JSON.stringify(writes)).not.toContain("fixture-free-disabled");
  expect(writes[0].body.apiKey).toBe(key);
  await card.getByRole("button", { name: "Reset" }).click();
  const confirm = page.getByRole("dialog", { name: "Reset Pi provider?" });
  await confirm.getByRole("button", { name: "Reset", exact: true }).click();
  await expect.poll(() => writes.map(item => item.method)).toEqual(["POST", "DELETE"]);
});
