import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

const requestId = "sample:7.a-b_9";
const requestLine = `[WARN] [request_id=${requestId}] [attempt=2] [12:31:00] [COMBO] Trying [a.*`;
const detail = (id, model) => ({
  id: `stored-${model}`, requestId: id, model, provider: "synthetic", status: "error",
  timestamp: "2026-12-18T00:00:00Z", attempt: 2, comboPath: ["primary", "code"], httpStatus: 403, upstreamRequestId: "provider-7",
  latency: { ttft: 10, total: 120, requestPrepareMs: 0, upstreamHeadersMs: 50 },
  tokens: { input_tokens: 3, output_tokens: 0 }, response: { redacted: true },
});
const history = (details, page = 1, totalItems = details.length) => ({
  details, pagination: { page, pageSize: 20, totalItems, totalPages: Math.ceil(totalItems / 20) },
});
const consoleOutput = page => page.getByRole("region", { name: "Console output" });

// Control only the console transport. Other dashboard subscriptions, routing,
// cookies and lifecycle are the real app's, including after client navigation.
async function installConsole(page, logs) {
  await page.addInitScript(initial => {
    const Native = window.EventSource;
    window.EventSource = class {
      static CLOSED = 2;
      constructor(url, options) {
        if (new URL(url, location.href).pathname !== "/api/translator/console-logs/stream") return new Native(url, options);
        window.testConsoleStream = this;
        this.readyState = 0;
        queueMicrotask(() => {
          if (this.readyState === 2) return;
          this.readyState = 1;
          this.onopen?.();
          this.send({ type: "init", logs: initial });
        });
      }
      close() { this.readyState = 2; }
      send(message) { this.onmessage?.({ data: JSON.stringify(message) }); }
      disconnect(state) { this.readyState = state; this.onerror?.(); }
    };
  }, logs);
}

test.beforeEach(async ({ page }) => {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
});

test("console filters combine literally and request links round-trip through recorded attempts on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await installConsole(page, [
    requestLine, `[ERROR] [request_id=${requestId}] [CHAT] Rejected [a.*`,
    `[WARN] [request_id=${requestId}0] [COMBO] Other [a.*`,
    `[WARN] [COMBO] Not a correlation field [request_id=${requestId}] [a.*`,
    `[WARN] [request_id=${requestId}] [COMBO] Trying [abc`,
    "[INFO] [TOKEN_REFRESH] Unrelated activity",
    "[LOG] [12:31:00] [ERROR] Logged, not an error",
    "[DEBUG] [12:31:01] [WARN] Debug, not a warning",
  ]);
  await page.route("**/api/usage/request-details?*", route => {
    const params = new URL(route.request().url()).searchParams;
    const rows = params.get("requestId") === requestId ? [detail(requestId, "chosen-model")] : [];
    return route.fulfill({ json: history(rows) });
  });
  await page.goto("/dashboard/console-log");
  const output = consoleOutput(page);
  await expect(output).toContainText("Unrelated activity");
  const messageColor = text => output.getByText(text, { exact: true }).evaluate(element => getComputedStyle(element).color);
  const colors = await Promise.all(["Trying [a.*", "Rejected [a.*", "Unrelated activity"].map(messageColor));
  expect(new Set(colors).size).toBe(3);
  expect(await messageColor("Logged, not an error")).toBe(colors[2]);
  expect(colors).not.toContain(await messageColor("Debug, not a warning"));
  await page.getByRole("combobox", { name: "Log level" }).selectOption("WARN");
  await page.getByRole("combobox", { name: "Log category" }).selectOption("COMBO");
  await page.getByRole("searchbox", { name: "Search console" }).fill("[A.*");
  await page.getByRole("searchbox", { name: "Request ID" }).fill(requestId);
  await expect(output).toContainText("Trying [a.*");
  await expect(output).not.toContainText(/Other|correlation field|Rejected|Trying \[abc/);
  await expect(output.getByRole("link")).toHaveCount(1);
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download visible lines" }).click();
  const download = await downloading;
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  expect(Buffer.concat(chunks).toString("utf8")).toBe(requestLine);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await output.getByRole("link", { name: requestId, exact: true }).click();
  await expect(page).toHaveURL(/usage\?tab=details&requestId=sample%3A7\.a-b_9$/);
  await expect(page.getByRole("searchbox", { name: "Request ID" })).toHaveValue(requestId);
  const row = page.getByRole("row").filter({ hasText: "chosen-model" });
  await expect(row).toContainText("Attempt: 2");
  await expect(row.getByRole("cell").nth(7)).toHaveText("TTFT: 10msTotal: 120ms");
  await row.getByRole("button", { name: "Detail", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Request Details", exact: true });
  await expect(dialog).toContainText("primary → code");
  await expect(dialog).toContainText("Upstream request ID: provider-7");
  await expect(dialog).toContainText("HTTP status: 403");
  await expect(dialog).toContainText("Request preparation: 0ms");
  await expect(dialog).toContainText("Upstream headers: 50ms");
  await dialog.getByRole("link", { name: "View in console" }).click();
  await expect(page).toHaveURL(/console-log\?requestId=sample%3A7\.a-b_9$/);
  await expect(page.getByRole("searchbox", { name: "Request ID" })).toHaveValue(requestId);
  await expect(output).toContainText("Rejected");
  await expect(output).not.toContainText(/Other|correlation field|Unrelated activity/);
  await page.getByRole("button", { name: "Clear Filters" }).click();
  await expect(page).toHaveURL(/console-log$/);
  await expect(output).toContainText("Unrelated activity");
});

test("a reader keeps their place on eviction; pause, remote clear, failed DELETE and disconnect stay distinct", async ({ page }) => {
  await installConsole(page, Array.from({ length: 200 }, (_, i) => `[INFO] [CHAT] entry ${i}`));
  const release = Promise.withResolvers();
  let fail = true;
  await page.route("**/api/translator/console-logs", async route => {
    if (fail) return route.fulfill({ status: 503, json: { success: false } });
    await release.promise;
    return route.fulfill({ json: { success: true } });
  });
  await page.goto("/dashboard/console-log");
  const output = consoleOutput(page);
  const midpoint = output.getByText("entry 100", { exact: true });
  await expect(midpoint).toBeVisible();
  await midpoint.evaluate(async line => {
    line.scrollIntoView({ block: "center" });
    await new Promise(requestAnimationFrame);
  });
  await expect(midpoint).toBeInViewport();
  const top = () => midpoint.evaluate(line => line.getBoundingClientRect().top);
  const before = await top();
  await page.evaluate(() => window.testConsoleStream.send({ type: "line", line: "[DEBUG] after eviction" }));
  await expect(output).toContainText("after eviction");
  expect(Math.abs(await top() - before)).toBeLessThan(2);
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await page.evaluate(() => window.testConsoleStream.send({ type: "lines", lines: ["[LOG] buffered"] }));
  const clear = page.getByRole("button", { name: "Clear buffer" });
  await clear.click();
  await expect(page.getByText("Could not confirm that the console buffer was cleared.")).toBeVisible();
  await expect(output).toContainText("entry 100");
  await expect(output).not.toContainText("buffered");
  fail = false;
  await clear.click();
  await expect(clear).toBeDisabled();
  await page.evaluate(() => {
    window.testConsoleStream.send({ type: "clear" });
    window.testConsoleStream.send({ type: "line", line: "[INFO] after clear" });
  });
  await expect(output).toContainText("No console logs yet.");
  release.resolve();
  await expect(clear).toBeEnabled();
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(output).toContainText("after clear");
  await expect(output).not.toContainText(/entry 100|buffered/);
  await page.evaluate(() => window.testConsoleStream.disconnect(0));
  await expect(page.getByText("Live updates disconnected. Reconnecting automatically.")).toBeVisible();
  await page.evaluate(() => window.testConsoleStream.disconnect(2));
  await expect(output).toContainText("after clear");
  await page.getByRole("button", { name: "Reconnect", exact: true }).click();
  await expect(output).toContainText("entry 100");
  await expect(output).not.toContainText("after clear");
});

test("a phone reader can filter, resize and resume across a replay without losing the anchored row", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const rows = Array.from({ length: 200 }, (_, i) => `[INFO] [CHAT] row-${i} ${"long text ".repeat(i % 4)}`.trimEnd());
  await installConsole(page, rows);
  await page.goto("/dashboard/console-log");
  const output = consoleOutput(page);
  const anchor = output.getByText("row-100", { exact: true });
  await expect(anchor).toBeVisible();
  const offset = () => anchor.evaluate(line => line.parentElement.getBoundingClientRect().top - line.closest('[role="region"]').getBoundingClientRect().top);
  await anchor.evaluate(async line => {
    const panel = line.closest('[role="region"]');
    panel.scrollTop = line.parentElement.offsetTop + 3;
    await new Promise(requestAnimationFrame);
  });
  const before = await offset();
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await page.evaluate(logs => {
    window.testConsoleStream.disconnect(0);
    window.testConsoleStream.readyState = 1;
    window.testConsoleStream.onopen();
    window.testConsoleStream.send({ type: "init", logs });
  }, [...rows.slice(40), "[ERROR] after replay"]);
  await expect(output).not.toContainText("after replay");
  const search = page.getByRole("searchbox", { name: "Search console" });
  await search.fill("missing");
  await expect(output).toContainText("No lines match these filters.");
  await search.clear();
  await expect.poll(offset).toBeCloseTo(before, 0);
  await page.getByRole("button", { name: "Resume", exact: true }).click();
  await expect(output).toContainText("after replay");
  await expect.poll(offset).toBeCloseTo(before, 0);
  await page.setViewportSize({ width: 800, height: 560 });
  await expect.poll(offset).toBeCloseTo(before, 0);
  await page.getByRole("checkbox", { name: "Wrap lines" }).uncheck();
  await expect.poll(offset).toBeCloseTo(before, 0);
  await output.press("Home");
  await page.evaluate(() => window.testConsoleStream.send({
    type: "lines", lines: Array.from({ length: 100 }, (_, i) => `[INFO] newer-${i}`),
  }));
  await expect(output).toContainText("newer-99");
  await expect(output).not.toContainText("row-100");
  expect(await output.evaluate(panel => panel.scrollTop)).toBe(0);
  await output.press("End");
  await page.evaluate(() => window.testConsoleStream.send({ type: "line", line: "[WARN] following" }));
  await expect(output).toContainText("following");
  const distance = () => output.evaluate(panel => panel.scrollHeight - panel.clientHeight - panel.scrollTop);
  await expect.poll(distance).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole("checkbox", { name: "Wrap lines" }).check();
  await expect.poll(distance).toBeLessThanOrEqual(1);
});

test("request history cancels obsolete reads, resets paging and distinguishes errors, empty filters and disabled recording", async ({ page }) => {
  const release = Promise.withResolvers();
  const late = Promise.withResolvers();
  let fail = true;
  await page.route("**/api/settings", route => route.fulfill({ json: { observabilityEnabled: false, observabilitySource: "ENABLE_REQUEST_LOGS" } }));
  await page.route("**/api/usage/request-details?*", async route => {
    const params = new URL(route.request().url()).searchParams;
    const id = params.get("requestId");
    const page = Number(params.get("page"));
    if (id === "old") {
      await release.promise;
      try { await route.fulfill({ json: history([detail("old", "obsolete")]) }); }
      finally { late.resolve(); }
      return;
    }
    if (id === "fresh" && page === 1) {
      if (fail) return route.fulfill({ status: 500, json: { error: "private server response" } });
      return route.fulfill({ json: history([detail("fresh", "fresh-model")]) });
    }
    if (params.get("nonZero") === "1") {
      const data = history([]);
      data.pagination.beforeTokens = 21;
      return route.fulfill({ json: data });
    }
    if (params.get("model") === "other") return route.fulfill({ json: history([]) });
    return route.fulfill({ json: history([detail("page-id", `page-${page}`)], page, 21) });
  });
  await page.goto("/dashboard/usage?tab=details");
  const panel = page.locator(".usage-history-panel");
  await expect(panel).toContainText("ENABLE_REQUEST_LOGS");
  await panel.getByRole("button", { name: "2", exact: true }).click();
  await expect(panel).toContainText("page-2");
  const field = page.getByRole("searchbox", { name: "Request ID" });
  const started = page.waitForRequest(request => request.url().includes("requestId=old"));
  await field.fill("old");
  await started;
  await field.fill("fresh");
  await expect(panel.getByRole("alert")).toHaveText("Could not load request history. Refresh to try again.");
  await expect(panel).not.toContainText(/private server response|page-2|No requests match/);
  fail = false;
  await panel.getByRole("button", { name: "Refresh", exact: true }).click();
  await expect(panel).toContainText("fresh-model");
  release.resolve();
  await late.promise;
  await expect(panel).not.toContainText("obsolete");
  await field.fill("invalid/value");
  await expect(page.getByText("Enter a valid request ID.")).toBeVisible();
  await expect(panel).not.toContainText("fresh-model");
  await page.getByRole("button", { name: "Clear Filters" }).click();
  await expect(panel).toContainText("page-1");
  await panel.getByRole("button", { name: "2", exact: true }).click();
  await expect(panel).toContainText("page-2");
  await page.getByRole("checkbox", { name: "Only non-zero usage" }).check();
  await expect(panel).toContainText("No requests match these filters.");
  await expect(panel.getByRole("button", { name: "First page" })).toHaveCount(0);
  await expect(panel).toContainText("Showing 0 non-zero / 21 recorded");
  await page.getByRole("checkbox", { name: "Only non-zero usage" }).uncheck();
  await expect(panel).toContainText("page-1");
  await page.route("**/api/usage/request-details/models?*", route => route.fulfill({ json: { models: ["other", "recorded"] } }));
  const modelInput = page.getByLabel("Model", { exact: true });
  await modelInput.focus();
  await expect(page.locator("#recorded-models option[value='other']")).toHaveCount(1);
  await modelInput.fill("other");
  await expect(panel).toContainText("No requests match these filters.");
});
