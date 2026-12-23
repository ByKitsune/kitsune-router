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
