import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

const requestBody = { model: "openai/gpt-4o", stream: false, max_tokens: 23, temperature: 0, messages: [{ role: "user", content: "Synthetic question" }] };
const providerBody = { id: "chatcmpl-synthetic", model: "gpt-4o", choices: [{ index: 0, message: { role: "assistant", content: "Synthetic answer" }, finish_reason: "stop" }], usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 } };
const button = (page, name) => page.getByRole("button", { name, exact: true });
const stage = (page, id) => page.locator(`#translator-stage-${id}`);
const problem = page => page.locator(".operations-page").getByRole("alert");

async function load(page, id, value) {
  const buffer = Buffer.isBuffer(value) ? value : Buffer.from(typeof value === "string" ? value : JSON.stringify(value));
  await stage(page, id).locator("input[type=file]").setInputFiles({ name: "legacy.json", mimeType: "application/json", buffer });
}

async function download(page, filename) {
  const waiting = page.waitForEvent("download");
  await button(page, "Download").click();
  const file = await waiting;
  expect(file.suggestedFilename()).toBe(filename);
  const chunks = [];
  for await (const chunk of await file.createReadStream()) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

test.beforeEach(async ({ page }) => {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  // Only previews may reach the server. A test must never dispatch inference,
  // even if the page changes its Send implementation.
  await page.route("**/api/translator/send", route => route.abort());
});

test("an operator can inspect and download all seven stages without saving a prompt or sending it upstream", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const requests = [];
  page.on("request", request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/translator/")) requests.push({ path, body: request.postData() });
  });
  await page.goto("/dashboard/translator");
  await expect(stage(page, 1).locator(".monaco-editor")).toBeVisible();
  const client = { endpoint: "https://private-user:private-password@host.invalid/v1/messages?key=private-query",
    headers: { authorization: "Bearer private-user-token" }, body: requestBody };
  await load(page, 1, client);
  expect(JSON.parse(await download(page, "1_req_client.json"))).toEqual(client);
  expect(requests).toEqual([]);
  await button(page, "Extract source").click();
  await expect(stage(page, 2)).toBeVisible();
  expect(JSON.parse(await download(page, "2_req_source.json"))).toEqual({ endpoint: "/v1/messages", body: requestBody });
  await button(page, "To OpenAI").click();
  await expect(stage(page, 3)).toBeVisible();
  const intermediate = JSON.parse(await download(page, "3_req_openai.json"));
  expect(intermediate).toMatchObject({ provider: "openai", model: "gpt-4o", body: { messages: requestBody.messages, stream: false, temperature: 0 } });
  await button(page, "Build target").click();
  await expect(stage(page, 4)).toBeVisible();
  const target = JSON.parse(await download(page, "4_req_target.json"));
  expect(target.body).toEqual(intermediate.body);
  expect(target.headers).toEqual({ "Content-Type": "application/json", Accept: "application/json" });
  await expect(button(page, "Send")).toHaveAccessibleDescription(/active provider and may incur charges/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

  await page.getByRole("button", { name: /Provider Response/ }).click();
  await load(page, 5, providerBody);
  expect(JSON.parse(await download(page, "5_res_provider.txt"))).toEqual(providerBody);
  await button(page, "To OpenAI").click();
  await expect(stage(page, 6)).toBeVisible();
  expect(JSON.parse(await download(page, "6_res_openai.txt"))).toEqual(providerBody);
  await button(page, "To client").click();
  await expect(stage(page, 7)).toBeVisible();
  const answer = JSON.parse(await download(page, "7_res_client.txt"));
  expect(answer).toMatchObject({ type: "message", stop_reason: "end_turn", content: [{ type: "text", text: "Synthetic answer" }], usage: { input_tokens: 5, output_tokens: 2 } });
  expect(requests.map(item => item.path)).toEqual(Array(5).fill("/api/translator/translate"));
  expect(requests.map(item => JSON.parse(item.body).step)).toEqual([1, 2, 3, 5, 6]);
  expect(JSON.parse(requests[2].body).body.sourceFormat).toBe("claude");
  expect(JSON.stringify(requests)).not.toContain("private-");
});

test("editing cancels delayed detection; malformed input, refusals and oversized files leave a usable editor", async ({ page }) => {
  let receive, release;
  const pending = new Promise(resolve => { receive = resolve; });
  const resume = new Promise(resolve => { release = resolve; });
  let calls = 0;
  await page.route("**/api/translator/translate", async route => {
    calls++;
    if (calls !== 1) return route.continue();
    const response = await route.fetch();
    receive();
    await resume;
    await route.fulfill({ response });
  });
  await page.goto("/dashboard/translator");
  const editor = stage(page, 1).locator(".monaco-editor");
  await expect(editor).toBeVisible();
  await load(page, 1, requestBody);
  await button(page, "Extract source").click();
  await pending;
  await editor.click();
  await page.keyboard.press("Control+a");
  await page.keyboard.insertText('{"model":"private-detail"');
  await expect(button(page, "Extract source")).toBeEnabled();
  release();
  await button(page, "Extract source").click();
  await expect(problem(page)).toContainText("valid JSON");
  expect(calls).toBe(1);
  await load(page, 1, { model: "wrong-provider/unknown", messages: requestBody.messages });
  await button(page, "Extract source").click();
  await expect(problem(page)).toContainText("Check the request format");
  await expect(button(page, "Extract source")).toBeEnabled();
  await expect(page.getByText("openai/gpt-4o", { exact: true })).toHaveCount(0);
  await load(page, 1, requestBody);
  await button(page, "Extract source").click();
  await expect(stage(page, 2)).toBeVisible();
  await load(page, 2, Buffer.alloc(4 * 1024 * 1024 + 1, 32));
  await expect(problem(page)).toContainText("4 MiB");
  expect(JSON.parse(await download(page, "2_req_source.json"))).toEqual(requestBody);
  await load(page, 2, "{}");
  await expect(page.getByText("openai/gpt-4o", { exact: true })).toHaveCount(0);
  expect(calls).toBe(3);
});

test("Send owns one bounded stream; Stop releases it, invalid UTF-8 never publishes a partial response", async ({ page }) => {
  await page.addInitScript(() => {
    const nativeFetch = window.fetch.bind(window);
    const fixture = window.translatorFixture = { sent: [], cancelled: 0 };
    window.fetch = (url, init) => {
      if (url !== "/api/translator/send") return nativeFetch(url, init);
      fixture.sent.push(JSON.parse(init.body));
      const attempt = fixture.sent.length;
      return Promise.resolve(new Response(new ReadableStream({
        start(controller) {
          if (attempt === 1) controller.enqueue(new TextEncoder().encode("data: waiting"));
          if (attempt === 2) { controller.enqueue(Uint8Array.of(0xe2, 0x82)); controller.close(); }
          if (attempt === 3) controller.enqueue(new Uint8Array(4 * 1024 * 1024 + 1));
          if (attempt === 4) {
            const bytes = new TextEncoder().encode('{"reply":"漢"}');
            controller.enqueue(bytes.slice(0, 11));
            controller.enqueue(bytes.slice(11));
            controller.close();
          }
        },
        cancel() { fixture.cancelled++; },
      })));
    };
  });
  await page.goto("/dashboard/translator");
  await page.getByRole("button", { name: /Target Request/ }).click();
  const target = { provider: "gemini", model: "fixture", stream: false, body: { contents: [{ role: "user", parts: [{ text: "Synthetic prompt" }] }] } };
  await load(page, 4, { ...target, url: "https://host.invalid/private", headers: { authorization: "Bearer private-input" } });
  const send = button(page, "Send");
  await send.dblclick();
  await expect(send).toBeDisabled();
  await button(page, "Stop").click();
  await expect(send).toBeEnabled();
  expect(await page.evaluate(() => window.translatorFixture)).toEqual({ sent: [target], cancelled: 1 });
  await send.click();
  await expect(problem(page)).toContainText("could not be read completely");
  await expect(stage(page, 5)).toBeHidden();
  await send.click();
  await expect(problem(page)).toContainText("4 MiB");
  await expect(send).toBeEnabled();
  expect(await page.evaluate(() => window.translatorFixture.cancelled)).toBe(2);
  await send.click();
  await expect(stage(page, 5)).toBeVisible();
  expect(await download(page, "5_res_provider.txt")).toBe('{"reply":"漢"}');
  expect(await page.evaluate(() => window.translatorFixture.sent.length)).toBe(4);
});
