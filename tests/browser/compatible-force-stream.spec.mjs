import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

test("an expired session does not masquerade as a deleted compatible provider", async ({ page }) => {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  await page.route("**/api/provider-nodes", route => route.fulfill({ status: 401, json: { error: "Unauthorized" } }));
  await page.goto("/dashboard/providers/openai-compatible-chat-session-expired");
  await expect(page.getByRole("link", { name: "Sign in again" })).toHaveAttribute("href", "/login?reauth=1");
  await expect(page.getByText("Provider not found")).toHaveCount(0);
});

for (const type of ["openai-compatible", "custom-embedding"]) {
  test(type + " deletion uses the version reviewed before confirmation", async ({ page }) => {
    const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
    expect(login.status()).toBe(200);
    const prefix = "fenced-" + crypto.randomUUID();
    const created = await page.request.post("/api/provider-nodes", { data: {
      type, prefix, name: "Original selector", baseUrl: "http://127.0.0.1:9/v1", ...(type === "openai-compatible" && { apiType: "chat" }),
    } });
    expect(created.status()).toBe(201);
    const { node } = await created.json();
    const path = "/api/provider-nodes/" + node.id;
    const url = (type === "openai-compatible" ? "/dashboard/providers/" : "/dashboard/media-providers/embedding/") + node.id;
    try {
      await page.goto(url);
      const open = page.getByRole("button", { name: "Delete", exact: true });
      await open.click();
      const dialog = page.getByRole("dialog", { name: "Delete provider node" });
      await expect(dialog).toContainText("Original selector");
      expect((await page.request.patch(path, { data: { name: "Newer edit" } })).status()).toBe(200);
      const stale = page.waitForResponse(r => new URL(r.url()).pathname === path && r.request().method() === "DELETE");
      await dialog.getByRole("button", { name: "Delete", exact: true }).click();
      expect((await stale).status()).toBe(409);
      await expect(page.getByRole("alert").filter({ hasText: "Reload before deleting" })).toBeVisible();
      await page.reload();
      await open.click();
      await expect(dialog).toContainText("Newer edit");
      await dialog.getByRole("button", { name: "Delete", exact: true }).click();
      await expect(page).toHaveURL(type === "openai-compatible" ? /\/dashboard\/providers$/ : /\/dashboard\/media-providers\/embedding$/);
      expect((await (await page.request.get("/api/provider-nodes")).json()).nodes.some(row => row.id === node.id)).toBe(false);
    } finally {
      await page.request.delete(path);
    }
  });
}

test("compatible checks stay on the typed endpoint and a stale editor cannot replace newer routing", async ({ page }) => {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  const prefix = `probe-${crypto.randomUUID()}`;
  const name = `Local ${prefix}`;
  const checks = [];
  await page.route("**/api/provider-nodes/validate", async route => {
    const input = route.request().postDataJSON();
    checks.push(input);
    await route.fulfill({ json: checks.length === 1 ? { valid: true, method: "responses" }
      : { valid: false, error: "Synthetic catalog denial" } });
  });
  await page.goto("/dashboard/providers");
  await page.getByRole("button", { name: /Add OpenAI Compatible/ }).click();
  const dialog = page.getByRole("dialog");
  const base = dialog.getByLabel("Base URL", { exact: true });
  const key = dialog.getByLabel("API Key (for Check)", { exact: true });
  const check = dialog.getByRole("button", { name: "Check", exact: true });
  const url = "http://127.0.0.1:9/tenant/v1";
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByLabel("Prefix", { exact: true }).fill(prefix);
  await base.fill(url);
  await key.fill("synthetic-original");
  await dialog.getByLabel("API Type").selectOption("responses");
  await expect(base).toHaveValue(url);
  await expect(key).toHaveValue("");
  await base.fill(`${url}/responses/`);
  await key.fill("synthetic-check-only");
  await dialog.getByLabel("Model ID (optional)").fill("vendor/demo");
  await check.click();
  await expect(dialog.getByText("Valid", { exact: true })).toBeVisible();
  expect(checks).toEqual([{ apiKey: "synthetic-check-only", baseUrl: `${url}/responses/`,
    type: "openai-compatible", apiType: "responses", modelId: "vendor/demo" }]);
  await key.fill("synthetic-change");
  await expect(dialog.getByText("Valid", { exact: true })).toHaveCount(0);
  const creation = page.waitForResponse(response => new URL(response.url()).pathname === "/api/provider-nodes" && response.request().method() === "POST");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  const created = await creation;
  expect(created.status()).toBe(201);
  const { node } = await created.json();
  try {
    expect(created.request().postDataJSON()).not.toHaveProperty("apiKey");
    expect(node.baseUrl).toBe(url);
    await page.getByRole("link").filter({ hasText: name }).click();
    await page.getByRole("button", { name: /^(?:edit\s+)?Edit$/ }).click();
    await expect(base).toHaveValue(url);
    await expect(key).toHaveValue("");
    await key.fill("synthetic-retest");
    await check.click();
    await expect(dialog.getByText("Synthetic catalog denial")).toBeVisible();
    expect(checks[1]).toMatchObject({ baseUrl: url, apiType: "responses" });
    const edit = await page.request.patch(`/api/provider-nodes/${node.id}`, { data: { prefix: `${prefix}-new` } });
    expect(edit.status()).toBe(200);
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText("Reload before saving");
    const list = await (await page.request.get("/api/provider-nodes")).json();
    expect(list.nodes.find(row => row.id === node.id).prefix).toBe(`${prefix}-new`);
  } finally {
    await page.request.delete(`/api/provider-nodes/${node.id}`);
  }
});

test("a redacted embedding endpoint must be replaced explicitly and checked under its own model", async ({ page }) => {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  const baseUrl = "http://127.0.0.1:9/team/v1";
  const created = await page.request.post("/api/provider-nodes", { data: {
    name: "Synthetic vectors", type: "custom-embedding", prefix: `vectors-${crypto.randomUUID()}`, baseUrl: `${baseUrl}/embeddings///`,
  } });
  expect(created.status()).toBe(201);
  const { node } = await created.json();
  try {
    expect(node.baseUrl).toBe(baseUrl);
    await page.route("**/api/provider-nodes", route => route.fulfill({ json: { nodes: [{ ...node, baseUrl: "" }] } }));
    const checks = [];
    await page.route("**/api/provider-nodes/validate", async route => {
      checks.push(route.request().postDataJSON());
      await route.fulfill({ json: { valid: true, method: "embeddings", dimensions: 7 } });
    });
    await page.goto(`/dashboard/media-providers/embedding/${node.id}`);
    await page.getByRole("button", { name: /^(?:edit\s+)?Edit$/ }).click();
    const dialog = page.getByRole("dialog");
    const base = dialog.getByLabel("Base URL", { exact: true });
    const key = dialog.getByLabel("API Key (for Check)", { exact: true });
    const check = dialog.getByRole("button", { name: "Check", exact: true });
    const save = dialog.getByRole("button", { name: "Save", exact: true });
    await expect(base).toHaveValue("");
    await expect(save).toBeDisabled();
    await base.fill(`${baseUrl}/embeddings/`);
    await key.fill("synthetic-vector-key");
    await expect(check).toBeDisabled();
    await dialog.getByLabel("Model ID (for Check)").fill("vendor/vector");
    await check.click();
    await expect(dialog.getByText("7 dims")).toBeVisible();
    expect(checks).toEqual([{ type: "custom-embedding", baseUrl: `${baseUrl}/embeddings/`,
      apiKey: "synthetic-vector-key", modelId: "vendor/vector" }]);
    await base.fill(baseUrl);
    await expect(key).toHaveValue("");
    await expect(dialog.getByText("7 dims")).toHaveCount(0);
    await dialog.getByLabel("Prefix", { exact: true }).fill("openai");
    await save.click();
    await expect(dialog.getByRole("alert")).toContainText("built-in provider");
    await dialog.getByLabel("Prefix", { exact: true }).fill(node.prefix);
    const changed = await page.request.patch(`/api/provider-nodes/${node.id}`, { data: { name: "New vectors" } });
    expect(changed.status()).toBe(200);
    await save.click();
    await expect(dialog.getByRole("alert")).toContainText("Reload before saving");
  } finally {
    await page.request.delete(`/api/provider-nodes/${node.id}`);
  }
});

test("compatible nodes keep the upstream streaming toggle across creation, edits and reloads", async ({ page }) => {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  const prefix = `stream-${crypto.randomUUID()}`;
  const name = `Local ${prefix}`;
  const switchName = "Force streaming upstream";
  const dialog = page.getByRole("dialog");
  const toggle = dialog.getByRole("switch", { name: switchName });
  await page.goto("/dashboard/providers");
  await page.getByRole("button", { name: /Add Anthropic Compatible/ }).click();
  await expect(dialog.getByLabel("Prefix", { exact: true })).toBeVisible();
  await expect(toggle).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: /Add OpenAI Compatible/ }).click();
  await expect(toggle).not.toBeChecked();
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByLabel("Prefix", { exact: true }).fill(prefix);
  await dialog.getByLabel("Base URL", { exact: true }).fill("http://127.0.0.1:9/v1");
  await toggle.press("Space");
  await expect(toggle).toBeChecked();
  const creation = page.waitForResponse(response => new URL(response.url()).pathname === "/api/provider-nodes" && response.request().method() === "POST");
  await dialog.getByRole("button", { name: "Create", exact: true }).click();
  const created = await creation;
  expect(created.status()).toBe(201);
  const { node } = await created.json();
  try {
    expect(node).toMatchObject({ name, apiType: "chat", forceStream: true });
    await page.getByRole("link").filter({ hasText: name }).click();
    const edit = page.getByRole("button", { name: /^(?:edit\s+)?Edit$/ });
    await edit.click();
    await expect(toggle).toBeChecked();
    await dialog.getByLabel("API Type").selectOption("responses");
    await expect(toggle).toBeChecked();
    await toggle.click();
    await dialog.getByRole("button", { name: "Save", exact: true }).click();
    await expect(dialog).toBeHidden();
    await page.reload();
    await edit.click();
    await expect(dialog.getByLabel("API Type")).toHaveValue("responses");
    await expect(toggle).not.toBeChecked();
  } finally {
    await page.request.delete(`/api/provider-nodes/${node.id}`);
  }
});
