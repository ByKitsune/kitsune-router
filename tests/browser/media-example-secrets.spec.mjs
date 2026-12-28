import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

// These cases exercise the browser's real clipboard rather than a JS stub.
test.describe.configure({ mode: "default" });

const active = "Q7z$k";
const inactive = "inactive-fixture-credential";
const tunnel = "https://media-preview.invalid";
const connectionId = "demo's $(printf changed)";

async function setup(page, context) {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const calls = [], egress = [], errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.origin === tunnel || (request.headers().authorization === `Bearer ${active}` &&
      (url.origin !== new URL(page.url()).origin || !url.pathname.startsWith("/api/v1/")))) egress.push(url.pathname);
  });
  await page.route(`${tunnel}/**`, route => route.abort());
  for (const [path, json] of Object.entries({
    "/api/keys": { keys: [{ id: "old", key: inactive, isActive: false }, { id: "active", key: active, isActive: true }] },
    "/api/providers": { connections: [] },
    "/api/providers/client": { connections: [{ id: connectionId, provider: "openai", name: "Image connection", isActive: true }] },
    "/api/provider-nodes": { nodes: [] }, "/api/settings": {}, "/api/usage/logs": [],
    "/api/combos/media-privacy": { id: "media-privacy", name: "media-privacy", kind: "webSearch", models: ["searxng"] },
    "/api/proxy-pools?*": { proxyPools: [] }, "/api/tunnel/status": { publicUrl: tunnel },
    "/api/models/custom": { models: [] }, "/api/models/alias": { aliases: {} }, "/api/models/disabled**": { ids: [], disabled: {} },
  })) await page.route(`**${path}`, route => route.fulfill({ json }));
  // No inference leaves the browser. The page must still construct the correct
  // authenticated same-origin request, including for an enabled tunnel preview.
  await page.route("**/api/v1/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = request.headers();
    let data;
    if (headers["content-type"]?.includes("multipart/form-data")) {
      const form = await new Response(request.postDataBuffer(), { headers: { "Content-Type": headers["content-type"] } }).formData();
      data = Object.fromEntries(form);
    } else data = request.postDataJSON();
    calls.push({ path: url.pathname + url.search, origin: url.origin, auth: headers.authorization, pin: headers["x-connection-id"], data });
    if (url.pathname.endsWith("/speech")) return route.fulfill({ contentType: "audio/wav", body: Buffer.from("fixture audio") });
    return route.fulfill({ json: { data: [], text: "fixture text", results: [] } });
  });
  return { calls, egress, errors };
}

async function expectPrivate(scope) {
  const exposed = await scope.evaluate(element => [element.innerHTML,
    ...Array.from(element.querySelectorAll("input, textarea, option, select"), field => field.value)].join("\n"));
  expect(exposed).not.toContain(active);
  expect(exposed).not.toContain(inactive);
}

for (const [kind, provider, path] of [
  ["image", "openai", "/api/v1/images/generations"],
  ["embedding", "openai", "/api/v1/embeddings"],
  ["stt", "groq", "/api/v1/audio/transcriptions"],
  ["tts", "ollama-local", "/api/v1/audio/speech?response_format=wav"],
]) {
  test(`${kind}: tunnel preview and clipboard use YOUR_KEY; only Run authorizes locally`, async ({ page, context }) => {
    const { calls, egress, errors } = await setup(page, context);
    await page.goto(`/dashboard/media-providers/${kind}/${provider}`);
    const card = page.locator("#provider-reference").getByRole("heading", { name: "Example", exact: true }).locator("..");
    const command = card.locator("pre").filter({ hasText: "Authorization: Bearer" });
    await expect(command).toContainText("Authorization: Bearer YOUR_KEY");
    await expectPrivate(card);
    await card.getByRole("button", { name: /Tunnel$/ }).click();
    await expect(command).toContainText(tunnel);
    const text = "A user's $(printf fixture) & `value`";
    if (kind === "image") {
      await card.getByRole("combobox", { name: "Connection" }).selectOption(connectionId);
      await card.getByPlaceholder("A cute cat wearing a hat").fill(text);
    } else if (kind === "embedding") {
      await card.getByText("Input", { exact: true }).locator("..").getByRole("textbox").fill(text);
      await card.getByRole("spinbutton").fill("64");
    } else if (kind === "stt") {
      await card.getByRole("combobox", { name: "Model" }).selectOption("whisper-large-v3");
      await card.locator('input[type="file"]').setInputFiles({ name: "file's;type=x,voice.wav", mimeType: "audio/wav", buffer: Buffer.from("sample") });
      await card.getByPlaceholder("optional context to improve accuracy").fill("@" + text);
      await card.getByPlaceholder("0 - 1 (default 0)").fill("0");
      await expect(command).toContainText("--form-string 'prompt=@");
    }
    await expectPrivate(card);
    const preview = await command.textContent();
    await card.getByRole("button", { name: "Copy", exact: true }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(preview);
    expect(calls).toEqual([]);
    const run = card.getByRole("button", { name: "Run", exact: true });
    await run.click();
    await expect.poll(() => calls.length).toBe(1);
    await expect(run).toBeEnabled();
    expect(calls[0]).toMatchObject({ origin: new URL(page.url()).origin, auth: `Bearer ${active}`, path });
    if (kind === "image") expect(calls[0]).toMatchObject({ pin: connectionId, data: { prompt: text } });
    if (kind === "embedding") expect(calls[0].data).toMatchObject({ input: text, dimensions: 64 });
    if (kind === "stt") {
      expect(calls[0].data).toMatchObject({ model: "groq/whisper-large-v3", prompt: "@" + text, temperature: "0" });
      expect(calls[0].data.file.name).toBe("file's;type=x,voice.wav");
    }
    await expectPrivate(card);
    expect(egress).toEqual([]);
    expect(errors).toEqual([]);
  });
}

test("Gemini video explicitly submits typed options once and keeps inline bytes out of the UI and copied receipt", async ({ page, context }) => {
  const { calls, egress, errors } = await setup(page, context);
  const fixture = Buffer.from("synthetic MP4 response bytes for the downloader only");
  const url = "data:video/mp4;base64," + fixture.toString("base64");
  const model = "gemini/gemini-omni-1.2-flash";
  await page.route("**/api/v1/videos/generations", async route => {
    const request = route.request();
    calls.push({ auth: request.headers().authorization, data: request.postDataJSON() });
    await route.fulfill({ json: { model, status: "completed", store: false, data: [{ url }] } });
  });
  await page.goto("/dashboard/media-providers/video/gemini");
  const card = page.locator("#provider-reference").getByRole("heading", { name: "Example", exact: true }).locator("..");
  await card.getByRole("combobox", { name: "Duration (seconds)" }).selectOption("4");
  await card.getByRole("combobox", { name: "Resolution" }).selectOption("720p");
  await card.getByRole("combobox", { name: "Aspect ratio" }).selectOption("9:16");
  await expect(card).toContainText("one paid generation");
  await expectPrivate(card);
  expect(calls).toEqual([]);
  await card.getByRole("button", { name: "Run", exact: true }).click();
  const save = card.getByRole("button", { name: "Download MP4" });
  await expect(save).toBeVisible();
  expect(calls).toEqual([{ auth: `Bearer ${active}`, data: { model, prompt: "A serene lake at sunset", duration: 4, resolution: "720p", aspect_ratio: "9:16" } }]);
  await expect(card).not.toContainText(fixture.toString("base64"));
  await card.getByRole("button", { name: "Copy", exact: true }).last().click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain("<inline MP4>");
  const waiting = page.waitForEvent("download");
  await save.click();
  const download = await waiting;
  expect(download.suggestedFilename()).toBe("video.mp4");
  const parts = [];
  for await (const part of await download.createReadStream()) parts.push(part);
  expect(Buffer.concat(parts)).toEqual(fixture);
  await expectPrivate(card);
  expect(egress).toEqual([]);
  expect(errors).toEqual([]);
});

test("media combo never prints the key and still authorizes the explicit test", async ({ page, context }) => {
  const { calls, egress, errors } = await setup(page, context);
  await page.goto("/dashboard/media-providers/combo/media-privacy");
  const card = page.getByRole("heading", { name: "Test Example", exact: true }).locator("../..");
  await expect(card.locator("pre")).toContainText("Authorization: Bearer YOUR_KEY");
  await expectPrivate(card);
  expect(calls).toEqual([]);
  await card.getByRole("button", { name: "Run", exact: true }).click();
  await expect.poll(() => calls.length).toBe(1);
  expect(calls[0]).toMatchObject({ path: "/api/v1/search", auth: `Bearer ${active}`, data: { model: "media-privacy" } });
  await expectPrivate(card);
  expect(egress).toEqual([]);
  expect(errors).toEqual([]);
});
