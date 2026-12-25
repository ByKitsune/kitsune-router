import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

// Model probes and mutations are browser-local fixtures. No account, paid
// request, or credential is created. SQLite ownership has separate coverage.
async function dashboard(page, provider, count = 1) {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  const accounts = Array.from({ length: count }, (_, index) => ({
    id: `fixture-${index + 1}`, provider, name: `Key ${index + 1}`, authType: "apikey", isActive: true, priority: index + 1,
  }));
  const nodes = provider.startsWith("openai-compatible-") ? [
    { id: provider, type: "openai-compatible", apiType: "chat", name: "Local", prefix: "local", baseUrl: "https://fixture.invalid/v1" },
  ] : [];
  const custom = [], edits = [], tests = [], errors = [];
  let reject = false;
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/api/providers", route => route.fulfill({ json: { connections: accounts } }));
  await page.route("**/api/provider-nodes", route => route.fulfill({ json: { nodes } }));
  await page.route("**/api/settings", route => route.fulfill({ json: {} }));
  await page.route("**/api/proxy-pools?*", route => route.fulfill({ json: { proxyPools: [] } }));
  await page.route("**/api/models/disabled**", route => route.fulfill({ json: { ids: [], disabled: {} } }));
  await page.route("**/api/models/alias", route => route.fulfill({ json: { aliases: {} } }));
  await page.route("**/api/providers/*/models", route => route.fulfill({ json: { models: [] } }));
  await page.route("**/api/models", route => route.fulfill({ json: {
    models: custom.filter(row => row.type === "llm").map(row => ({ ...row, model: row.id, fullModel: `${provider}/${row.id}` })),
  } }));
  await page.route("**/api/models/test", route => {
    tests.push(route.request().postDataJSON());
    return route.fulfill({ json: { ok: true } });
  });
  await page.route("**/api/models/custom", route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { models: custom, importRevision: "1" } });
    const body = route.request().postDataJSON();
    edits.push(body);
    if (reject) return route.fulfill({ status: 409, json: { error: "Configuration changed" } });
    for (const row of body.models || [body]) {
      const current = custom.find(model => model.id === row.id && model.type === row.type);
      if (!current) custom.push({ ...row, providerAlias: body.providerAlias });
      else Object.assign(current.caps, row.caps);
    }
    return route.fulfill({ json: { success: true, added: true } });
  });
  await page.goto(`/dashboard/providers/${provider}`);
  const models = page.locator("#provider-models");
  const add = models.getByRole("button", { name: "Add Model", exact: true });
  await expect(add).toBeEnabled();
  return { accounts, models, add, edits, tests, errors, reject: value => { reject = value; } };
}

test("OpenCode Free shows the quota reset and clears the warning after a successful model test", async ({ page }) => {
  await page.route("**/api/providers/suggested-models?*", route => route.fulfill({ json: { data: [] } }));
  const { models, errors } = await dashboard(page, "opencode", 0);
  let attempts = 0;
  const diagnostic = "HTTP 429: OpenCode Free usage limit reached. Retry after 57s.";
  await page.route("**/api/models/test", route => {
    expect(route.request().postDataJSON()).toMatchObject({ model: "oc/big-pickle", kind: "llm" });
    attempts++;
    return route.fulfill({ json: attempts === 1 ? {
      ok: false, status: 429, code: "free_usage_limit", retryAfterSeconds: 57, error: diagnostic,
    } : { ok: true, status: 200 } });
  });
  const row = models.getByRole("group", { name: "oc/big-pickle", exact: true });
  const testModel = row.getByRole("button", { name: "Test oc/big-pickle" });
  await testModel.click();
  await expect(models.getByRole("alert")).toHaveText(diagnostic);
  await testModel.click();
  await expect(row.getByRole("status")).toHaveText("Model is reachable");
  await expect(models.getByRole("alert")).toHaveCount(0);
  expect(attempts).toBe(2);
  expect(errors).toEqual([]);
});

test("typed custom probes, failed writes and model filters preserve service identity", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { models, add, edits, tests, errors, reject } = await dashboard(page, "groq");
  await add.click();
  const dialog = page.getByRole("dialog", { name: "Add Custom Model" });
  const type = dialog.getByLabel("Model type", { exact: true });
  await expect(type).toHaveValue("llm");
  await dialog.getByLabel("Model ID", { exact: true }).fill("vendor/private-audio");
  await dialog.getByRole("switch", { name: "Audio input" }).click();
  await dialog.getByLabel("Context window", { exact: true }).fill("90000");
  await type.selectOption("stt");
  await expect(dialog.getByRole("switch", { name: "Audio input" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Test", exact: true }).click();
  await expect(dialog.getByRole("status")).toContainText("Model is reachable");
  expect(tests).toEqual([{ model: "groq/vendor/private-audio", kind: "stt" }]);
  reject(true);
  const save = dialog.getByRole("button", { name: "Add Model", exact: true });
  await save.click();
  await expect(dialog.getByRole("alert")).toContainText("Reload before saving");
  await expect(type).toHaveValue("stt");
  reject(false);
  await save.press("Enter");
  await expect(dialog).toBeHidden();
  expect(edits.at(-1)).toEqual({ id: "vendor/private-audio", type: "stt", caps: {}, providerAlias: "groq", importRevision: "1" });
  const row = models.getByRole("group", { name: "groq/vendor/private-audio" });
  await expect(row).toContainText("Speech To Text");
  await models.getByLabel("Model type", { exact: true }).selectOption("llm");
  await expect(row).toHaveCount(0);
  await models.getByLabel("Model type", { exact: true }).selectOption("stt");
  await row.getByRole("button", { name: /Test groq/ }).click();
  await expect.poll(() => tests.at(1)).toEqual({ model: "groq/vendor/private-audio", kind: "stt" });
  expect(errors).toEqual([]);
});

test("compatible imports select only visible prices and edit the native route without copying defaults", async ({ page }) => {
  const provider = "openai-compatible-chat-fixture";
  const { models, edits, errors } = await dashboard(page, provider);
  await page.route("**/api/providers/fixture-1/models", route => route.fulfill({ json: { models: [
    { id: "local/voice", type: "model", input_modalities: ["text", "audio"], max_input_tokens: 12345, pricing: { prompt: "0", completion: "0" } },
    { id: "other", pricing: { prompt: "0.1" } }, { id: "no-price" },
  ] } }));
  await models.getByRole("button", { name: "Import from /models" }).click();
  const preview = page.getByRole("dialog", { name: "Import from /models" });
  await preview.getByLabel("Price filter").selectOption("free");
  await preview.getByRole("checkbox", { name: "local/voice" }).check();
  await expect(preview.getByRole("checkbox", { name: "no-price" })).toHaveCount(0);
  await preview.getByRole("button", { name: /Import selected/ }).click();
  await expect(preview).toBeHidden();
  expect(edits[0]).toMatchObject({ connectionId: "fixture-1", providerAlias: provider, models: [
    { id: "local/voice", type: "llm", caps: { audioInput: true, maxInput: 12345 } },
  ] });
  const row = models.getByRole("group", { name: "local/local/voice", exact: true });
  await expect(row.getByRole("img", { name: "Audio" })).toBeVisible();
  await row.getByRole("button", { name: "Configure capabilities" }).click();
  const editor = page.getByRole("dialog", { name: "Configure Model Capabilities" });
  await expect(editor.getByRole("switch", { name: "Audio input" })).toBeChecked();
  await expect(editor.getByLabel("Max input", { exact: true })).toHaveValue("12345");
  await editor.getByLabel("Max input", { exact: true }).fill("");
  await editor.getByRole("switch", { name: "Vision" }).click();
  await editor.getByRole("button", { name: "Save Capabilities" }).click();
  await expect(editor).toBeHidden();
  expect(edits[1]).toEqual({ id: "local/voice", type: "llm", providerAlias: provider, importRevision: "1", caps: { maxInput: null, vision: true } });
  expect(errors).toEqual([]);
});

for (const kind of ["embedding", "image", "stt", "imageToText"]) {
  test(`${kind} management and example share one typed snapshot and never run inference on selection`, async ({ page }) => {
    const { errors, edits } = await dashboard(page, "openai");
    const upstream = [];
    await page.route("**/api/v1/**", route => { upstream.push(route.request().url()); return route.abort(); });
    await page.route("**/api/keys", route => route.fulfill({ json: { keys: [] } }));
    await page.route("**/api/tunnel/status", route => route.fulfill({ json: {} }));
    await page.route("**/api/providers/client", route => route.fulfill({ json: { connections: [] } }));
    await page.goto(`/dashboard/media-providers/${kind}/openai`);
    const editor = page.getByRole("dialog", { name: "Add Custom Model" });
    await page.locator("#provider-models").getByRole("button", { name: "Add Model", exact: true }).click();
    await expect(editor.getByLabel("Model type", { exact: true })).toHaveValue(kind);
    const id = `vendor/custom-${kind}`;
    await editor.getByLabel("Model ID", { exact: true }).fill(id);
    await editor.getByRole("button", { name: "Add Model", exact: true }).click();
    await expect(editor).toBeHidden();
    expect(edits.at(-1)).toMatchObject({ id, type: kind, providerAlias: "openai" });
    const example = page.locator("#provider-reference");
    const model = example.getByRole("combobox", { name: "Model", exact: true });
    await model.selectOption(id);
    const request = example.locator("pre").filter({ hasText: `openai/${id}` }).first();
    await expect(request).toBeVisible();
    expect(upstream).toEqual([]);
    if (kind === "imageToText") {
      await expect(request).toContainText("/v1/chat/completions");
      const image = "https://fixture.invalid/typed-input.png";
      await example.getByPlaceholder("https://example.com/image.png", { exact: true }).fill(image);
      const payloads = [];
      await page.route("**/api/v1/chat/completions", route => {
        payloads.push(route.request().postDataJSON());
        return route.fulfill({ json: { choices: [{ message: { content: "Synthetic response" } }] } });
      });
      await example.getByRole("button", { name: /\bRun$/ }).click();
      await expect.poll(() => payloads).toEqual([{
        model: `openai/${id}`, stream: false, messages: [{ role: "user", content: [
          { type: "text", text: "Describe this image in detail" }, { type: "image_url", image_url: { url: image } },
        ] }],
      }]);
    }
    expect(upstream).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test("connection bulk actions affect only this page and undo restores just successful changes", async ({ page }) => {
  const { accounts, errors } = await dashboard(page, "groq", 42);
  const writes = [];
  await page.route("**/api/providers/fixture-*", route => {
    const id = new URL(route.request().url()).pathname.split("/").at(-1);
    const body = route.request().postDataJSON();
    writes.push({ id, body });
    if (id === "fixture-42") return route.fulfill({ status: 409, json: { error: "Restricted" } });
    const account = accounts.find(row => row.id === id);
    Object.assign(account, body);
    return route.fulfill({ json: { connection: account } });
  });
  const card = page.locator("#provider-connections");
  const button = name => card.getByRole("button", { name, exact: true });
  await card.getByRole("checkbox", { name: "Select Key 1", exact: true }).check();
  await button("Next page").click();
  await expect(button("Disable Selected")).toHaveCount(0);
  await card.getByRole("checkbox", { name: "Select Page" }).check();
  await button("Disable Selected").click();
  await expect(card.getByRole("alert")).toContainText("Failed: 1");
  await expect(card.getByRole("checkbox", { name: "Select Key 42" })).toBeChecked();
  await expect(card.getByRole("switch", { name: "Key 41" })).not.toBeChecked();
  await button("Undo").click();
  await expect(card.getByRole("switch", { name: "Key 41" })).toBeChecked();
  expect(writes.slice(0, 2).map(write => write.id).sort()).toEqual(["fixture-41", "fixture-42"]);
  expect(writes.map(write => write.body)).toEqual([{ isActive: false }, { isActive: false }, { isActive: true }]);
  expect(writes[2].id).toBe("fixture-41");
  await expect(card.getByRole("checkbox", { name: "Select Key 42" })).toBeChecked();
  expect(errors).toEqual([]);
});
