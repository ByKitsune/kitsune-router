import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";
import { controlActivity } from "./usage-activity-fixture.mjs";

const timestamp = "2026-12-25T12:00:00.000Z";
const pending = { byModel: { "m (custom-node)": 2 }, byAccount: { acct: { "m (custom-node)": 2 } } };
const recent = model => ({ model, provider: "custom-node", timestamp, promptTokens: 10, cachedTokens: 0, completionTokens: 1 });
function stats(requests, keyId = "one") {
  const row = {
    requests, promptTokens: requests * 10, completionTokens: requests, cachedTokens: 0,
    provider: "Friendly", rawModel: "m", cost: requests / 10,
  };
  return {
    totalRequests: requests, totalPromptTokens: row.promptTokens, totalCompletionTokens: requests,
    totalCachedTokens: 0, totalCost: row.cost, byModel: { "m (custom-node)": row },
    byAccount: { opaque: { ...row, accountName: "Serving", connectionId: "acct", rawProvider: "custom-node" } },
    byApiKey: { opaque: { ...row, keyName: "Team", keyId } },
    recentRequests: [{ ...recent(`recent-${keyId}`), keyId, keyName: "Team" }],
  };
}
const chart = (requests, label = "Dec 25") => [{ label, requests, tokens: requests * 11, cost: requests / 10 }];
const query = route => new URL(route.request().url()).searchParams;
const table = page => page.getByRole("table", { name: "Usage breakdown table" });
const total = page => page.locator(".usage-metric").first().locator(".tabular-nums");

test.beforeEach(async ({ page }) => {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.ok()).toBe(true);
});

test("period, grouping and sort survive a slow chart, an intervening commit and reload", async ({ page }) => {
  await controlActivity(page);
  const held = Promise.withResolvers();
  const release = Promise.withResolvers();
  let requests = 7;
  await page.route("**/api/usage/stats?*", route => route.fulfill({ json: stats(query(route).get("period") === "7d" ? requests : 1) }));
  await page.route("**/api/usage/chart?*", async route => {
    const seven = query(route).get("period") === "7d";
    const count = seven ? requests : 1;
    if (count === 7) { held.resolve(); await release.promise; }
    return route.fulfill({ json: chart(count) });
  });
  await page.goto("/dashboard/usage?period=today");
  const breakdown = table(page);
  const group = page.getByRole("combobox", { name: "Group usage by" });
  await group.selectOption("apiKey");
  await page.getByRole("button", { name: "Costs", exact: true }).locator("..").getByRole("button", { name: "Tokens" }).click();
  await breakdown.getByRole("button", { name: /Team.*one/ }).press("Enter");
  const summary = breakdown.locator(".group-summary td").last();
  const detail = breakdown.locator(".group-detail td").last();
  await expect(summary).toHaveText("11");
  await page.getByRole("group", { name: "Usage period" }).getByRole("button", { name: "7D" }).click();
  await held.promise;
  await expect(summary).toHaveText("77");
  const header = breakdown.getByRole("columnheader", { name: "Requests", exact: true });
  await header.getByRole("button").press("Enter");
  await expect(header).toHaveAttribute("aria-sort", "ascending");
  await expect(detail).toHaveText("77");
  await expect(page.locator(".usage-chart")).toHaveAttribute("aria-busy", "true");
  requests = 8;
  await page.evaluate(() => {
    window.usageSource.open();
    window.usageSource.dispatchEvent(new Event("usage-updated"));
  });
  await expect(summary).toHaveText("88");
  await expect(detail).toHaveText("88");
  await expect(page.getByText("Updating selected period…")).toHaveCount(0);
  release.resolve();
  await expect(page.locator(".usage-chart")).toContainText("88");
  await page.reload();
  await expect(group).toHaveValue("apiKey");
  await expect(header).toHaveAttribute("aria-sort", "ascending");
  await expect(summary).toHaveText("88");
  await expect(detail).toHaveText("88");
  await expect(total(page)).toHaveText("8");
});

test("configured-key reports isolate names, late results, recent activity and unknown bookmarks", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await controlActivity(page);
  const slow = Promise.withResolvers();
  const release = Promise.withResolvers();
  const delivered = Promise.withResolvers();
  const ids = [];
  await page.route("**/api/usage/keys?*", route => route.fulfill({ json: {
    period: query(route).get("period"), keys: [
      { keyId: "one", keyName: "Team", requests: 9, totalTokens: 99, cost: 0.9 },
      { keyId: "two", keyName: "Team", requests: 3, totalTokens: 33, cost: null },
      { keyId: "idle", keyName: "Idle", requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, cost: 0, lastUsed: null },
    ],
  } }));
  await page.route("**/api/usage/stats?*", async route => {
    const id = query(route).get("keyId");
    ids.push(id);
    if (id === "one") {
      slow.resolve();
      await release.promise;
      try { await route.fulfill({ json: stats(9, id) }); } finally { delivered.resolve(); }
      return;
    }
    return route.fulfill({ json: id === "two" ? stats(3, id) : stats(12, "global") });
  });
  await page.route("**/api/usage/chart?*", route => route.fulfill({ json: chart(query(route).get("keyId") === "two" ? 3 : 12) }));
  await page.goto("/dashboard/usage?period=7d");
  await expect(total(page)).toHaveText("12");
  await page.evaluate(() => { window.usageSource.open(); window.usageSource.send({ recentRequests: [{ model: "global-live" }] }); });
  await expect(page.getByText("global-live")).toBeVisible();
  const keys = page.getByRole("region", { name: "API Keys", exact: true });
  await keys.getByRole("button", { name: "Select API key" }).press("Enter");
  const reference = keys.getByRole("link", { name: "Per-key usage API reference" });
  await expect(reference).toHaveAttribute("href", "https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md#per-key-usage-reports");
  await expect(reference).toHaveAttribute("rel", /\bnoreferrer\b/);
  await expect(keys.getByRole("row", { name: /Idle/ })).toContainText("$0.00");
  await expect(keys.getByRole("row", { name: /Team.*two/ })).toContainText("Not specified");
  await keys.getByRole("button", { name: /Team.*one/ }).click();
  await slow.promise;
  await expect(page.getByText("global-live")).toHaveCount(0);
  await expect(total(page)).toHaveCount(0);
  await keys.getByRole("button", { name: /Team.*two/ }).click();
  await expect(total(page)).toHaveText("3");
  await expect(page.locator(".usage-chart")).toContainText("33");
  await expect(page.getByText("recent-two")).toBeVisible();
  await page.waitForFunction(() => window.usageSource.keyId === "two");
  await page.evaluate(() => {
    window.usageSource.open();
    window.usageSource.send({ recentRequests: [{ model: "two-live", keyId: "two" }] });
    window.usageSource.send({ recentRequests: [{ model: "wrong-key", keyId: "one" }] });
  });
  await expect(page.getByText("two-live")).toBeVisible();
  await expect(page.getByText("wrong-key")).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Usage at current rates" })).toHaveCount(0);
  await expect(page.getByRole("region", { name: "Routing map" })).toHaveCount(0);
  release.resolve();
  await delivered.promise;
  await expect(total(page)).toHaveText("3");
  await page.reload();
  await expect(total(page)).toHaveText("3");
  await expect(keys).toContainText("two");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  ids.length = 0;
  await page.goto("/dashboard/usage?keyId=removed&period=7d");
  await expect(keys.getByRole("alert")).toHaveText("Usage unavailable for this key.");
  await expect(total(page)).toHaveCount(0);
  expect(ids).toEqual([]);
  await keys.getByRole("button", { name: "Clear Filters" }).click();
  await expect(total(page)).toHaveText("12");
});

test("custom days stay bounded across calendar windows, key reports and a return to Today", async ({ page }) => {
  await controlActivity(page);
  await page.setViewportSize({ width: 390, height: 844 });
  const startDate = "2026-03-07";
  const endDate = "2026-03-09";
  const range = { startDate, endDate };
  const calls = [];
  await page.route("**/api/usage/stats?*", route => {
    const params = query(route);
    calls.push(["stats", Object.fromEntries(params)]);
    return route.fulfill({ json: stats(params.has("startDate") ? 17 : 1) });
  });
  await page.route("**/api/usage/chart?*", route => {
    const params = query(route);
    calls.push(["chart", Object.fromEntries(params)]);
    return route.fulfill({ json: chart(params.has("startDate") ? 17 : 1) });
  });
  await page.route("**/api/usage/keys?*", route => {
    const params = query(route);
    calls.push(["keys", Object.fromEntries(params)]);
    const scope = params.has("period") ? { period: params.get("period") } : { period: "custom", ...range };
    return route.fulfill({ json: { ...scope, keys: [{ keyId: "one", keyName: "Team", requests: scope.period === "custom" ? 17 : 1 }] } });
  });
  await page.goto("/dashboard/usage?period=7d");
  await expect(total(page)).toHaveText("1");
  const period = page.getByRole("group", { name: "Usage period" });
  await period.getByRole("button", { name: "Custom" }).click();
  const form = page.getByRole("form", { name: "Custom" });
  await form.getByLabel("Start Date").fill(startDate);
  await form.getByLabel("End Date").fill("2026-06-01");
  await form.getByRole("button", { name: "Apply" }).click();
  expect(await form.getByLabel("End Date").evaluate(input => input.validity.rangeOverflow)).toBe(true);
  await expect(total(page)).toHaveText("1");
  await form.getByLabel("End Date").fill(endDate);
  await form.getByRole("button", { name: "Apply" }).click();
  await expect(total(page)).toHaveText("17");
  await expect(page.getByRole("region", { name: "Usage at current rates" })).toHaveCount(0);
  await expect(page.locator(".usage-chart")).toHaveAttribute("aria-busy", "false");
  await expect(page.locator(".usage-chart")).not.toContainText("Partial day");
  expect(await page.evaluate(() => window.usageSource.readyState)).toBe(2);
  await page.getByRole("button", { name: "Select API key" }).click();
  await page.getByRole("button", { name: /Team.*one/ }).click();
  await expect(page).toHaveURL(/keyId=one/);
  await expect(total(page)).toHaveText("17");
  await expect(page.locator(".usage-chart")).toHaveAttribute("aria-busy", "false");
  for (const method of ["stats", "chart", "keys"]) expect(calls).toContainEqual([method, range]);
  for (const method of ["stats", "chart"]) expect(calls).toContainEqual([method, { ...range, keyId: "one" }]);
  await page.reload();
  await expect(form.getByLabel("Start Date")).toHaveValue(startDate);
  await expect(form.getByLabel("End Date")).toHaveValue(endDate);
  await expect(total(page)).toHaveText("17");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await period.getByRole("button", { name: "Today" }).click();
  await expect(total(page)).toHaveText("1");
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({ period: "today", keyId: "one" });
  await page.goto("/dashboard/usage?startDate=2026-02-31&endDate=2026-03-01");
  await expect(form.getByRole("alert")).toContainText("60 calendar days");
  await expect(total(page)).toHaveCount(0);
});

test("a closed stream clears pending work, allows buffered refresh and can be reconnected", async ({ page }) => {
  await controlActivity(page);
  let tail = "initial";
  await page.route("**/api/providers", route => route.fulfill({ json: {
    connections: [{ provider: "openai", isActive: true }, { provider: "gemini", isActive: true }],
  } }));
  await page.route("**/api/usage/stats?*", route => route.fulfill({ json: {
    ...stats(1), pending, recentRequests: [recent(tail)],
  } }));
  await page.route("**/api/usage/chart?*", route => route.fulfill({ json: chart(1) }));
  await page.goto("/dashboard/usage");
  await page.getByRole("combobox", { name: "Group usage by" }).selectOption("account");
  await page.evaluate(data => { window.usageSource.open(); window.usageSource.send(data); }, {
    pending, recentRequests: [recent("first-live")],
    activeRequests: [{ model: "pending", provider: "openai", count: 1 }], errorProvider: "gemini",
  });
  const map = page.getByRole("region", { name: "Routing map", exact: true });
  await map.scrollIntoViewIfNeeded();
  const state = id => map.locator(`.react-flow__node[data-id="provider-${id}"] .topology-provider`);
  await expect(state("openai")).toHaveAttribute("data-state", "active");
  await expect(state("gemini")).toHaveAttribute("data-state", "error");
  await expect(table(page)).toContainText("Active: 2");
  await expect(page.getByText("first-live")).toBeVisible();
  await expect(page.getByText("Cached: 0 · 0%", { exact: true })).toBeVisible();
  await page.evaluate(() => window.usageSource.disconnect(2));
  await expect(state("openai")).toHaveAttribute("data-state", "connected");
  await expect(state("gemini")).toHaveAttribute("data-state", "connected");
  await expect(table(page)).not.toContainText("Active:");
  await expect(page.getByText("Reconnecting automatically.", { exact: false })).toHaveCount(0);
  tail = "buffered";
  await page.getByRole("button", { name: "Refresh now", exact: true }).click();
  await expect(page.getByText("buffered", { exact: true })).toBeVisible();
  await expect(page.getByText("first-live")).toHaveCount(0);
  await expect(table(page)).not.toContainText("Active:");
  await page.getByRole("button", { name: "Reconnect", exact: true }).click();
  await page.waitForFunction(() => window.usageSource.readyState === 0);
  await page.evaluate(data => { window.usageSource.open(); window.usageSource.send(data); }, {
    pending: { byModel: {}, byAccount: {} }, recentRequests: [recent("back-online")],
  });
  await expect(page.getByText("back-online")).toBeVisible();
  await expect(table(page)).not.toContainText("Active:");
});

test("details reject unfiltered rows, recover using the exact account and status and reset provider-dependent filters", async ({ page }) => {
  const row = { id: "storage", requestId: "trace", status: "error", provider: "custom", connectionId: "acct-7", model: "chosen", timestamp,
    tokens: { total_tokens: 20, reasoning_tokens: 5, cost: 0 }, upstreamRequestId: "upstream-1", httpStatus: 403 };
  let ignored = true;
  await page.route("**/api/usage/providers", route => route.fulfill({ json: { providers: [
    { id: "custom", name: "Friendly" }, { id: "other", name: "Other" },
  ] } }));
  await page.route("**/api/usage/request-details?*", route => {
    const params = query(route);
    const pageNumber = Number(params.get("page"));
    const filtered = params.get("status") === "error" && !ignored && params.get("provider") !== "other";
    const details = params.get("provider") === "other" ? [] : params.has("status") && ignored ? [{ ...row, status: "success" }]
      : filtered && pageNumber === 1 ? Array.from({ length: 20 }, (_, i) => ({ ...row, id: `test-${i}` })) : [row];
    const complete = total => ({ total, knownTokens: total, unknownRequests: 0 });
    const totals = filtered && params.get("totals") === "1" ? {
      requests: 21, tokens: {
        input: { total: null, knownTokens: 55, unknownRequests: 5 }, cached: complete(0),
        creation: { total: null, knownTokens: 0, unknownRequests: 21 }, output: complete(7), total: complete(420),
      },
      latency: { ttft: { samples: 10, meanMs: 0 }, total: { samples: 21, meanMs: 15 } },
    } : undefined;
    return route.fulfill({ json: { details, totals, pagination: { page: pageNumber, pageSize: 20, totalItems: filtered ? 21 : details.length } } });
  });
  await page.goto("/dashboard/usage?tab=details");
  const history = page.locator(".usage-history-panel");
  const model = page.getByLabel("Model", { exact: true });
  await history.getByRole("button", { name: /Account ID acct-7/ }).click();
  await expect(page.getByLabel("Account ID", { exact: true })).toHaveValue("acct-7");
  await model.fill("chosen");
  await page.getByLabel("Status", { exact: true }).fill("error");
  await expect(history.getByRole("alert")).toContainText("Could not load request history.");
  await expect(history).not.toContainText("success");
  ignored = false;
  const read = page.waitForRequest(url => url.url().includes("/api/usage/request-details?"));
  await history.getByRole("button", { name: "Refresh" }).click();
  expect(Object.fromEntries(new URL((await read).url()).searchParams)).toMatchObject({ page: "1", model: "chosen", status: "error", connectionId: "acct-7" });
  await expect(history).toContainText("Partial usage · 20 total");
  const footer = history.getByRole("row", { name: /All pages/ });
  await expect(footer).toContainText("Total requests: 21");
  await expect(footer).toContainText("420");
  await expect(footer).toContainText("known subtotal");
  await expect(footer).toContainText("Not specified");
  await expect(footer).toContainText("TTFT: 0ms (10/21)");
  await history.getByRole("button", { name: "2", exact: true }).click();
  await expect(history.getByRole("button", { name: "Detail", exact: true })).toHaveCount(1);
  await expect(footer).toContainText("420");
  await history.getByRole("button", { name: "Detail", exact: true }).click();
  const drawer = page.getByRole("dialog", { name: "Request Details" });
  for (const text of ["Friendly", "custom", "acct-7", "upstream-1", "HTTP status: 403", "Reasoning", "Provider-reported cost"]) {
    await expect(drawer).toContainText(text);
  }
  await page.keyboard.press("Escape");
  await page.getByRole("combobox", { name: "Provider", exact: true }).selectOption("other");
  await expect(page.getByLabel("Account ID", { exact: true })).toHaveValue("");
  await expect(model).toHaveValue("");
  await expect(history).toContainText("No requests match these filters.");
  await expect(footer).toHaveCount(0);
});

test("pausing request logs cancels late publication; manual retry distinguishes failure, empty and measured zero", async ({ page }) => {
  const held = Promise.withResolvers();
  const release = Promise.withResolvers();
  const delivered = Promise.withResolvers();
  const line = model => `01-01-2026 00:00:01 | ${model} | TEST | serving | - | 0 | ok`;
  let read = 0;
  await page.route("**/api/usage/request-logs", async route => {
    if (++read === 1) {
      held.resolve();
      await release.promise;
      try { await route.fulfill({ json: [line("obsolete")] }); } finally { delivered.resolve(); }
      return;
    }
    if (read === 2) return route.fulfill({ status: 503, json: { error: "private diagnostic" } });
    return route.fulfill({ json: read === 3 ? [] : [line("current")] });
  });
  await page.goto("/dashboard/usage?tab=logs");
  await held.promise;
  const auto = page.getByRole("switch", { name: "Auto Refresh (3s)" });
  const refresh = page.getByRole("button", { name: "Refresh", exact: true });
  const logs = page.getByRole("region", { name: "Request Logs" });
  await auto.press("Space");
  await expect(auto).toHaveAttribute("aria-checked", "false");
  await refresh.click();
  await expect(page.getByRole("alert").filter({ hasText: "Could not load request history." })).toBeVisible();
  await expect(logs).not.toContainText(/private diagnostic|No logs/);
  await refresh.click();
  await expect(logs).toContainText("No logs recorded yet.");
  await refresh.click();
  const row = logs.getByRole("row").filter({ hasText: "current" });
  await expect(row.getByRole("cell").nth(4)).toHaveText("-");
  await expect(row.getByRole("cell").nth(5)).toHaveText("0");
  release.resolve();
  await delivered.promise;
  await expect(row).toBeVisible();
  await expect(logs).not.toContainText("obsolete");
});
