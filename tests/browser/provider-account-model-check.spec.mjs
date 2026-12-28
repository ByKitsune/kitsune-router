import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

// The dashboard and its local login are real. All model traffic and provider
// data stay inside this browser fixture; no provider or API key is created.
test("Edit Connection checks one saved account and distinguishes chat output from a failed or skipped test", async ({ page }) => {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  const provider = "openai";
  const connections = ["First account", "Selected account"].map((name, index) => ({
    name, provider, id: `fixture-${index}`, priority: index + 1, authType: "apikey", isActive: true,
  }));
  const calls = [], unexpected = [], errors = [];
  const first = Promise.withResolvers();
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/api/providers", route => route.fulfill({ json: { connections } }));
  await page.route("**/api/provider-nodes", route => route.fulfill({ json: { nodes: [] } }));
  await page.route("**/api/settings", route => route.fulfill({ json: {} }));
  await page.route("**/api/proxy-pools?*", route => route.fulfill({ json: { proxyPools: [] } }));
  await page.route("**/api/models/custom", route => route.fulfill({ json: { models: [] } }));
  await page.route("**/api/models/alias", route => route.fulfill({ json: { aliases: {} } }));
  await page.route("**/api/models/disabled**", route => route.fulfill({ json: { ids: [], disabled: {} } }));
  const refuse = route => {
    unexpected.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 409, json: { error: "Unexpected synthetic provider request" } });
  };
  await page.route("**/api/models/test", refuse);
  await page.route("**/v1/**", refuse);
  await page.route("**/api/providers/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (request.method() === "GET" && path.endsWith("/models")) return route.fulfill({ json: { models: [] } });
    if (request.method() !== "POST" || path !== "/api/providers/fixture-1/test-models") return refuse(route);
    const body = request.postDataJSON();
    const headers = request.headers();
    calls.push({ body, extraHeaders: ["authorization", "x-api-key", "x-connection-id", "x-kitsune-router-cli-token"].filter(key => key in headers) });
    const attempt = calls.length;
    if (attempt === 1) await first.promise;
    const success = { modelId: body.modelId, kind: "llm", ok: true, status: 200 };
    const row = attempt === 2 ? { ...success, ok: false, status: 404, error: "private upstream details" }
      : attempt === 3 ? { ...success, ok: false, status: 409, skipped: true } : success;
    return route.fulfill({ json: { provider, connectionId: attempt === 4 ? "fixture-0" : "fixture-1", results: [row] } });
  });

  await page.goto("/dashboard/providers/openai");
  await page.getByRole("group", { name: "Selected account", exact: true }).getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Edit Connection" });
  const input = dialog.getByLabel("Chat Model ID (optional)", { exact: true });
  const run = dialog.getByRole("button", { name: "Test Model", exact: true });
  await expect(dialog.getByText(/may incur charges/)).toBeVisible();
  await expect(run).toBeDisabled();
  await input.fill("gpt-6.1-sol");
  const replacement = dialog.getByLabel("API Key", { exact: true });
  await replacement.fill("synthetic-unsaved-key");
  await expect(run).toBeDisabled();
  await replacement.clear();
  try {
    await run.press("Enter");
    await expect(dialog.getByRole("button", { name: "Testing...", exact: true })).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
    await expect.poll(() => calls.length).toBe(1);
  } finally { first.resolve(); }
  await expect(dialog.getByRole("status")).toHaveText("Chat output received");
  await input.fill("gpt-6.3-astra");
  await expect(dialog.getByText("Chat output received")).toHaveCount(0);
  for (const label of ["Model test failed", "Model not tested", "Unable to verify"]) {
    await run.click();
    await expect(dialog.getByRole("status")).toHaveText(label);
    await expect(dialog).not.toContainText("private upstream details");
  }
  expect(calls).toEqual(["gpt-6.1-sol", "gpt-6.3-astra", "gpt-6.3-astra", "gpt-6.3-astra"].map(modelId => ({ body: { modelId }, extraHeaders: [] })));
  expect(unexpected).toEqual([]);
  expect(errors).toEqual([]);
});

test("Custom Test All checks only catalogs and reports skipped and inconclusive rows", async ({ page }) => {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  const nodes = ["openai-compatible", "anthropic-compatible"].map((type, i) => ({
    type, id: `${type}-fixture`, name: `Test node ${i}`, prefix: `custom${i}`, ...(i === 0 && { apiType: "chat" }),
  }));
  const connections = nodes.map((node, i) => ({
    id: `custom-account-${i}`, name: `Custom account ${i}`, provider: node.id, authType: "apikey", isActive: true, testStatus: "active",
  }));
  const requests = [];
  const unexpected = route => {
    requests.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 400, json: {} });
  };
  await page.route("**/api/providers", route => route.fulfill({ json: { connections } }));
  await page.route("**/api/provider-nodes", route => route.fulfill({ json: { nodes } }));
  await page.route("**/api/models/test", unexpected);
  await page.route("**/v1/**", unexpected);
  await page.route("**/api/providers/**", route => {
    if (new URL(route.request().url()).pathname !== "/api/providers/test-batch") return unexpected(route);
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { mode: "compatible", results: connections.map((connection, i) => ({
      connectionName: connection.name, connectionId: connection.id, provider: connection.provider,
      valid: false, skipped: i === 0, inconclusive: i === 1, error: "private upstream details",
    })) } });
  });
  await page.goto("/dashboard/providers");
  const run = page.locator("#custom-providers").getByRole("button", { name: "Test all custom connections (catalog only)" });
  await expect(run).toBeEnabled();
  await run.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Test Results" });
  await expect(dialog.getByText("Catalog access only. No model requests were sent.")).toBeVisible();
  await expect(dialog.getByText("1 skipped", { exact: true })).toBeVisible();
  await expect(dialog.getByText("1 inconclusive", { exact: true })).toBeVisible();
  await expect(dialog).not.toContainText("private upstream details");
  expect(requests).toEqual([{ mode: "compatible" }]);
});

test("the draft check distinguishes a catalog match from actual inference", async ({ page }) => {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  await page.route("**/api/providers", route => route.fulfill({ json: { connections: [] } }));
  await page.route("**/api/provider-nodes", route => route.fulfill({ json: { nodes: [] } }));
  const checks = [];
  await page.route("**/api/provider-nodes/validate", route => {
    checks.push(route.request().postDataJSON().modelId);
    return route.fulfill({ json: { valid: true, modelListed: true } });
  });
  await page.goto("/dashboard/providers");
  await page.getByRole("button", { name: /Add OpenAI Compatible/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Base URL", { exact: true }).fill("https://fixture.invalid/tenant/v1");
  await dialog.getByLabel("API Key (for Check)", { exact: true }).fill("synthetic-check-only");
  await dialog.getByLabel("Model ID (optional)", { exact: true }).fill("vendor/model");
  await dialog.getByRole("button", { name: "Check", exact: true }).click();
  await expect(dialog.getByText("Listed in catalog", { exact: true })).toBeVisible();
  await expect(dialog).not.toContainText("via inference test");
  expect(checks).toEqual(["vendor/model"]);
});
