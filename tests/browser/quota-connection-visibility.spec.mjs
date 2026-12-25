import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

const accounts = [
  { id: "quota-primary", provider: "github", name: "Primary", email: "private@example.invalid", isActive: true },
  { id: "quota-secondary", provider: "github", name: "Secondary", isActive: true },
  { id: "quota-reserve", provider: "codex", name: "Reserve", isActive: false },
].map((account) => ({ ...account, authType: "oauth" }));

async function openTracker(page, connections = accounts, quotaDetails, path = "/dashboard/quota") {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  const reads = [];
  const mutations = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() !== "GET" && /^\/api\/(providers|settings|usage)(\/|$)/.test(path)) {
      mutations.push(`${request.method()} ${path}`);
    }
  });
  await page.route("**/api/providers/client?*", (route) => {
    const params = new URL(route.request().url()).searchParams;
    const pageSize = Number(params.get("pageSize"));
    const provider = params.get("provider");
    const status = params.get("accountStatus");
    const byProvider = connections.filter((account) => !provider || provider === account.provider);
    const filtered = byProvider.filter((account) => !status || status === "all" || (status === "active") === account.isActive);
    const totalPages = Math.max(1, Math.ceil(filtered.length / pageSize));
    const pageNumber = Math.min(totalPages, Number(params.get("page")));
    return route.fulfill({ json: {
      connections: filtered.slice((pageNumber - 1) * pageSize, pageNumber * pageSize),
      providerOptions: [...new Set(connections.map((account) => account.provider))],
      totals: { eligibleConnections: connections.length, providerFilteredConnections: byProvider.length },
      pagination: { page: pageNumber, pageSize, total: filtered.length, totalPages },
    } });
  });
  await page.route(/\/api\/usage\/quota-[^/?]+(?:\?.*)?$/, (route) => {
    const url = new URL(route.request().url());
    reads.push(url.pathname.split("/").pop());
    return route.fulfill({ json: {
      quotas: { requests: { total: 100, used: 17 } },
      account: "quota-payload@example.invalid",
      ...quotaDetails?.(url),
    } });
  });
  await page.goto(path);
  return {
    reads, mutations,
    hide: (name) => page.getByRole("button", { name: new RegExp(`Hide connection.*${name}`) }),
    show: (name) => page.getByRole("button", { name: new RegExp(`Show connection.*${name}`) }),
    toggle: page.getByRole("button", { name: /Hidden connections/ }),
    restore: page.getByRole("button", { name: "Show all connections", exact: true }),
    allHidden: page.getByText("All connections on this page are hidden.", { exact: true }),
    status: page.getByRole("combobox", { name: "Filter accounts by status" }),
    quotas: page.getByText("83%", { exact: true }),
  };
}

test("hiding a connection survives reload and skips its quota on manual and automatic refresh", async ({ page }) => {
  await page.clock.install();
  const ui = await openTracker(page, accounts.slice(0, 2));
  await expect(ui.quotas).toHaveCount(2);
  await ui.hide("Primary").press("Enter");
  await expect(ui.toggle).toBeFocused();
  await expect(ui.toggle).toContainText("(1)");
  await expect(ui.hide("Primary")).toHaveCount(0);
  await expect(ui.hide("Secondary")).toBeVisible();
  const stored = await page.evaluate(() => ({
    ids: JSON.parse(localStorage.getItem("quotaHiddenConnectionIds")),
    values: Object.values(localStorage).join(" "),
  }));
  expect(stored.ids).toEqual(["quota-primary"]);
  expect(stored.values).not.toContain("@example.invalid");

  ui.reads.length = 0;
  await page.reload();
  await expect(ui.quotas).toHaveCount(1);
  await expect(ui.hide("Secondary")).toBeVisible();
  expect(ui.reads).toEqual(["quota-secondary"]);
  await page.getByTitle("Refresh all", { exact: true }).click();
  await expect.poll(() => ui.reads.length).toBe(2);
  await expect(page.getByTitle("Refresh all", { exact: true })).toBeEnabled();
  await page.clock.fastForward(301_000);
  await expect.poll(() => ui.reads.length).toBe(3);
  expect(ui.reads).toEqual(["quota-secondary", "quota-secondary", "quota-secondary"]);
  await ui.toggle.click();
  await ui.show("Primary").press("Enter");
  await expect(ui.quotas).toHaveCount(2);
  await expect(ui.status).toBeFocused();
  expect(ui.reads.slice(3)).toEqual(["quota-primary"]);
  expect(ui.mutations).toEqual([]);
});

test("all-hidden pages remain recoverable without clearing status filters or changing account settings", async ({ page }) => {
  const ui = await openTracker(page);
  await expect(ui.quotas).toHaveCount(3);
  await ui.status.selectOption("active");
  await expect(ui.hide("Reserve")).toHaveCount(0);
  await expect(ui.quotas).toHaveCount(2);
  await ui.hide("Primary").click();
  await ui.hide("Secondary").click();
  await expect(ui.allHidden).toBeVisible();
  await expect(ui.toggle).toContainText("(2)");
  await expect(ui.status).toHaveValue("active");
  await expect(page.getByRole("button", { name: /Turn off Empty/ })).toBeDisabled();
  await ui.status.selectOption("inactive");
  await expect(ui.hide("Reserve")).toBeVisible();
  await ui.hide("Reserve").click();
  await expect(ui.allHidden).toBeVisible();
  ui.reads.length = 0;
  await page.reload();
  await expect(ui.allHidden).toBeVisible();
  await expect(ui.toggle).toContainText("(3)");
  expect(ui.reads).toEqual([]);
  await ui.status.selectOption("active");
  await expect(page.locator(".quota-pagination")).toContainText("of 2");
  await ui.toggle.click();
  await ui.show("Reserve").click();
  await expect(ui.toggle).toContainText("(2)");
  await expect(ui.allHidden).toBeVisible();
  expect(ui.reads).toEqual([]);
  await ui.restore.click();
  await expect(ui.quotas).toHaveCount(2);
  await expect(ui.status).toHaveValue("active");
  await expect(ui.hide("Reserve")).toHaveCount(0);
  expect([...ui.reads].sort()).toEqual(["quota-primary", "quota-secondary"]);
  expect(await page.evaluate(() => localStorage.getItem("quotaHiddenConnectionIds"))).toBeNull();
  expect(ui.mutations).toEqual([]);
});

test("a fully hidden server page keeps its pagination and restores only current, non-deleted IDs", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("quotaHiddenConnectionIds", JSON.stringify(["quota-primary", "quota-deleted"])));
  const ui = await openTracker(page, accounts.slice(0, 2));
  await expect(ui.quotas).toHaveCount(1);
  await expect(ui.toggle).toContainText("(1)");
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("quotaHiddenConnectionIds")))).toEqual(["quota-primary"]);
  const size = page.getByRole("spinbutton", { name: "Custom accounts per page" });
  await size.fill("1");
  await size.press("Enter");
  await expect(ui.allHidden).toBeVisible();
  await page.getByRole("button", { name: "Next accounts page" }).click();
  await expect(ui.hide("Secondary")).toBeVisible();
  await ui.toggle.click();
  await ui.show("Primary").click();
  await expect(ui.toggle).toHaveCount(0);
  await expect(page.locator(".quota-pagination")).toContainText("Page 2 / 2");
  expect(ui.reads).not.toContain("quota-primary");
  await page.getByRole("button", { name: "Previous accounts page" }).click();
  await expect(ui.hide("Primary")).toBeVisible();
  await expect(ui.quotas).toHaveCount(1);
  expect(ui.reads).toContain("quota-primary");
});

test("phone users can hide and restore in memory when browser storage is blocked", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    for (const method of ["getItem", "setItem", "removeItem"]) {
      const original = Storage.prototype[method];
      Storage.prototype[method] = function (key, ...args) {
        if (key.startsWith("quota")) throw new DOMException("Storage unavailable", "SecurityError");
        return original.call(this, key, ...args);
      };
    }
  });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const ui = await openTracker(page, accounts.slice(0, 2));
  await expect(ui.quotas).toHaveCount(2);
  await ui.hide("Primary").click();
  await expect(page.getByText(/Browser storage is unavailable/)).toBeVisible();
  await ui.toggle.click();
  await expect(ui.show("Primary")).toBeVisible();
  expect(await page.locator(".quota-toolbar").evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await ui.show("Primary").click();
  await expect(ui.quotas).toHaveCount(2);
  await expect(ui.toggle).toHaveCount(0);
  expect(ui.mutations).toEqual([]);
  expect(errors).toEqual([]);
});

test("a bookmarked provider filters the first read and changes in place without losing the query or hash", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("quotaAutoRefresh", "false"));
  const ui = await openTracker(page, accounts, null, "/dashboard/quota?view=compact&provider=codex#accounts");
  const filter = page.getByRole("combobox", { name: "Filter quota providers" });
  await expect(filter).toHaveValue("codex");
  await expect(ui.quotas).toHaveCount(1);
  expect(ui.reads).toEqual(["quota-reserve"]);
  await expect(page.getByTitle("Enable auto-refresh")).toHaveAttribute("aria-pressed", "false");
  const historyLength = await page.evaluate(() => history.length);
  await filter.selectOption("github");
  await expect(page).toHaveURL(/\/dashboard\/quota\?view=compact&provider=github#accounts$/);
  await expect(ui.quotas).toHaveCount(2);
  await expect(ui.hide("Reserve")).toHaveCount(0);
  await page.reload();
  await expect(filter).toHaveValue("github");
  await expect(ui.quotas).toHaveCount(2);
  await filter.selectOption("all");
  await expect(page).toHaveURL(/\/dashboard\/quota\?view=compact#accounts$/);
  await expect(ui.quotas).toHaveCount(3);
  expect(await page.evaluate(() => history.length)).toBe(historyLength);
  expect(ui.mutations).toEqual([]);
});

test("an access hold prevents automatic quota reads, activation, credit lookup and ping", async ({ page }) => {
  const protectedRows = ["restricted", "needs_reauth"].map((testStatus, i) => ({
    ...accounts[2], id: `quota-hold-${i}`, name: `Hold ${i}`, testStatus, lastError: "private-account-note",
  }));
  const ui = await openTracker(page, [...protectedRows, accounts[0]]);
  await expect(ui.quotas).toHaveCount(1);
  for (const row of protectedRows) {
    const card = page.locator(".quota-account-card").filter({ hasText: row.name });
    await expect(card.getByRole("alert")).toContainText(row.testStatus === "restricted" ? "Access restricted." : "Reconnect");
    await expect(card.getByRole("switch", { name: "Enable connection" })).toBeDisabled();
    for (const name of ["Refresh quota", "View Codex reset credit expiry", "Toggle auto-ping"]) {
      await expect(card.getByRole("button", { name, exact: true })).toBeDisabled();
    }
    await expect(card).not.toContainText("private-account-note");
  }
  expect(ui.reads).toEqual(["quota-primary"]);
  expect(ui.mutations).toEqual([]);
});

test("on phones a billing note leaves the Zed plan, measured quota and expiry visible", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const connections = [
    { id: "quota-unreported", name: "No reading", provider: "ollama", authType: "apikey", isActive: false },
    { id: "quota-zed", name: "Zed account", provider: "zed", authType: "oauth", isActive: true },
  ];
  const notice = "Ollama Cloud connected. No usage limits reported.";
  await openTracker(page, connections, url => url.pathname.endsWith("unreported")
    ? { quotas: {}, message: notice, activity: { range: "7d", requests: 11, usageUsd: 0.0012, models: [
      { model: "model:example", requests: 11, usageUsd: 0.0012 },
    ] } }
    : {
      plan: "Zed Pro",
      message: "This Zed account has overdue invoices. Usage may be blocked until billing is resolved.",
      quotas: { "Edit Predictions": { used: 7, total: 40, resetAt: "2099-01-01T00:00:00Z" } },
    });
  await expect(page.getByText(notice, { exact: true })).toHaveCount(1);
  await expect(page.getByRole("button", { name: /Turn on Available/ })).toBeDisabled();
  await expect(page.getByText("Zed Pro", { exact: true })).toBeVisible();
  await expect(page.getByText(/overdue invoices/)).toHaveCount(1);
  await expect(page.getByText("7 / 40", { exact: true })).toBeVisible();
  await expect(page.getByText("82.5%", { exact: true })).toBeVisible();
  await expect(page.getByText(/Resets in/)).toBeVisible();
  const meter = page.getByRole("meter", { name: "Edit Predictions remaining" });
  expect((await meter.boundingBox()).width).toBeGreaterThan(200);
  await page.getByText("Usage (7d)", { exact: true }).click();
  await expect(page.getByRole("row", { name: /model:example/ })).toContainText("$0.0012");
  expect(await page.locator(".quota-account-card").evaluateAll(cards => cards.every(card => card.scrollWidth <= card.clientWidth))).toBe(true);
});

test("provider ordering is browser-local and paused accounts are not bulk targets", async ({ page }) => {
  const ui = await openTracker(page, [
    { ...accounts[0], pausedUntil: "2099-01-01T00:00:00Z" }, accounts[2],
  ], () => ({ quotas: { session: { used: 100, total: 100, remaining: 0 } } }));
  await expect(page.getByText("Paused until")).toBeVisible();
  await expect(page.getByRole("button", { name: /Turn off Empty/ })).toBeDisabled();
  await page.getByText("Providers on this page").click();
  await expect(page.getByText("1 paused")).toBeVisible();
  const cards = page.locator(".quota-account-card");
  await expect(cards.first()).toContainText("Primary");
  await page.getByRole("button", { name: /Move .*Codex up/ }).click();
  await expect(cards.first()).toContainText("Reserve");
  await page.reload();
  await expect(cards.first()).toContainText("Reserve");
  expect(ui.mutations).toEqual([]);
});

test("rejected auto-ping edits do not show an opt-in or erase a sibling setting", async ({ page }) => {
  const original = { claudeAutoPing: { connections: { other: true } } };
  let patch;
  await page.route("**/api/settings", route => {
    if (route.request().method() !== "PATCH") return route.fulfill({ json: original });
    patch = route.request().postDataJSON();
    return route.fulfill({ status: 403, json: { error: "private-settings-detail" } });
  });
  await openTracker(page, [{ ...accounts[0], provider: "claude" }]);
  const toggle = page.getByRole("button", { name: "Toggle auto-ping" });
  await expect(toggle).toBeEnabled();
  await toggle.focus();
  await expect(page.getByRole("tooltip")).toContainText("does not guarantee a new session");
  await toggle.press("Enter");
  await expect(page.getByText(/Could not confirm the change/)).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByText("private-settings-detail")).toHaveCount(0);
  expect(patch).toEqual({ claudeAutoPing: { connections: { other: true, "quota-primary": true } } });
  await page.getByRole("button", { name: "Reload quota settings" }).click();
  await expect(toggle).toBeEnabled();
  await expect(toggle).toHaveAttribute("aria-pressed", "false");
});

test("a saved row preference belongs to one account, never its provider siblings", async ({ page }) => {
  let settings = { quotaVisibility: {}, claudeAutoPing: { connections: {} } };
  await page.route("**/api/settings", route => {
    if (route.request().method() === "PATCH") settings = { ...settings, ...route.request().postDataJSON() };
    return route.fulfill({ json: settings });
  });
  const ui = await openTracker(page, accounts.slice(0, 2));
  await expect(ui.quotas).toHaveCount(2);
  const card = name => page.locator(".quota-account-card").filter({ has: page.getByText(name, { exact: true }) });
  await card("Primary").getByRole("button", { name: "Hide quota requests" }).click();
  await expect(card("Secondary").getByText("83%", { exact: true })).toBeVisible();
  await expect(card("Primary").getByTitle("Show this quota row")).toBeVisible();
  await page.reload();
  await expect(card("Primary").getByTitle("Show this quota row")).toBeVisible();
  await expect(ui.quotas).toHaveCount(1);
  await card("Primary").getByTitle("Show this quota row").click();
  await expect(ui.quotas).toHaveCount(2);
  expect(ui.mutations).toEqual(["PATCH /api/settings", "PATCH /api/settings"]);
});

async function openCodexTracker(page, names, reply) {
  const requests = [];
  const forced = [];
  const connections = names.map((name, index) => ({
    name, id: `quota-codex-${index}`, provider: "codex", authType: "oauth", isActive: true,
  }));
  // Intercept every listing and redemption. Nothing here may consume a real credit.
  await page.route("**/api/usage/*/codex-reset-credits", (route) => {
    const request = route.request();
    const id = new URL(request.url()).pathname.split("/").at(-2);
    const index = connections.findIndex((account) => account.id === id);
    requests.push({ index, method: request.method(), body: request.postData() || "" });
    return reply(route, request.method(), index);
  });
  await openTracker(page, connections, (url) => {
    const refresh = url.searchParams.get("force") === "1";
    if (refresh) forced.push(url.pathname);
    return { resetCredits: { availableCount: refresh ? 1 : 2 } };
  });
  const card = (name) => page.locator(".quota-account-card").filter({ has: page.getByText(name, { exact: true }) });
  const confirmation = page.getByRole("dialog", { name: "Reset Codex limit?" });
  return {
    card, requests, forced, confirmation,
    reset: (name) => card(name).getByRole("button", { name: /Use one Codex reset credit/ }),
    expiry: (name) => card(name).getByRole("button", { name: "View Codex reset credit expiry" }),
    confirm: confirmation.getByRole("button", { name: "Reset limit", exact: true }),
    details: page.getByRole("dialog", { name: "Codex Reset Credit Expiry" }),
  };
}

const creditList = {
  availableCount: 1,
  credits: [
    { id: "later", status: "available", grantedAt: null, expiresAt: "2099-06-01T00:00:00.000Z" },
    { id: "used", status: "redeemed", grantedAt: null, expiresAt: "2098-06-01T00:00:00.000Z" },
  ],
};

test("Codex confirmation explains the spend and coalesces rapid clicks into one bodyless POST", async ({ page }) => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const ui = await openCodexTracker(page, ["Daily", "Other"], async (route) => {
    await pending;
    return route.fulfill({ json: {
      reset: true, code: "reset", windows_reset: 1, redeemRequestId: "731b44c1-56a7-456b-bcbc-ccc80efdce4d",
    } });
  });
  await ui.reset("Daily").click();
  await expect(ui.confirmation).toContainText("Daily");
  await expect(ui.confirmation).toContainText("Use the eligible Codex reset credit that expires first. This cannot be undone.");
  await ui.confirm.dblclick();
  await expect(ui.confirm).toBeDisabled();
  await expect.poll(() => ui.requests.length).toBe(1);
  release();
  await expect(ui.card("Daily").getByRole("status")).toHaveText("Codex reset confirmed.");
  await expect(ui.reset("Daily")).toHaveAccessibleName(/1 available/);
  await expect(ui.reset("Other")).toHaveAccessibleName(/2 available/);
  expect(ui.requests).toEqual([{ index: 0, method: "POST", body: "" }]);
  expect(ui.forced).toEqual(["/api/usage/quota-codex-0"]);
});

test("a restricted credit listing gives account guidance, not a request-origin error", async ({ page }) => {
  const ui = await openCodexTracker(page, ["Restricted account"], route => route.fulfill({
    status: 403, json: { code: "upstream_account_restricted", message: "private-account-identifier" },
  }));
  await ui.expiry("Restricted account").click();
  await expect(ui.details.getByRole("alert")).toHaveText("Access restricted. Check account access with the provider.");
  await expect(ui.details).not.toContainText("private-account-identifier");
  expect(ui.requests).toEqual([{ index: 0, method: "GET", body: "" }]);
  expect(ui.forced).toEqual([]);
});

test("a stale selection refreshes the listing and quota on mobile without spending a replacement", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const ui = await openCodexTracker(page, ["Daily"], (route, method) => method === "POST"
    ? route.fulfill({ status: 409, json: { code: "no_credit", reset: false, windows_reset: 0 } })
    : route.fulfill({ json: creditList }));
  await ui.reset("Daily").press("Enter");
  await ui.confirm.press("Enter");
  await expect(ui.details.getByRole("alert")).toContainText("The selected Codex reset credit is unavailable.");
  await expect(ui.details).toContainText("Available credits: 1");
  await expect(ui.details.getByRole("listitem").first()).toContainText("redeemed");
  expect(await ui.details.evaluate((dialog) => dialog.scrollWidth <= dialog.clientWidth)).toBe(true);
  await page.keyboard.press("Escape");
  await expect(ui.details).not.toBeVisible();
  await expect(ui.card("Daily").getByRole("alert")).toContainText("Review the latest credits");
  await expect(ui.reset("Daily")).toHaveAccessibleName(/1 available/);
  expect(ui.forced).toEqual(["/api/usage/quota-codex-0"]);
  expect(ui.requests).toEqual([
    { index: 0, method: "POST", body: "" }, { index: 0, method: "GET", body: "" },
  ]);
});

test("failed or ambiguous Codex receipts never show success, leak diagnostics or retry automatically", async ({ page }) => {
  const cases = [
    ["Incomplete", 200, { reset: true, code: "reset" }, "Could not confirm the Codex reset."],
    ["Transport", 502, { error: "private-reset-diagnostic" }, "Could not confirm the Codex reset."],
    ["Busy", 409, { code: "reset_in_progress" }, "A Codex reset is already in progress"],
    ["Changed", 409, { code: "connection_changed" }, "The Codex connection changed."],
    ["Expired", 401, { code: "codex_auth_required" }, "Re-authorize the Codex connection."],
    ["Held", 403, { code: "upstream_account_restricted", error: "private-reset-diagnostic" }, "Access restricted."],
    ["Denied", 403, { error: "private-reset-diagnostic" }, "Request denied."],
  ];
  const ui = await openCodexTracker(page, cases.map(([name]) => name), (route, _method, index) => {
    const [, status, json] = cases[index];
    return route.fulfill({ status, json });
  });
  for (const [name, , , message] of cases) {
    await ui.reset(name).click();
    await ui.confirm.click();
    await expect(ui.card(name).getByRole("alert")).toContainText(message);
  }
  await expect(page.getByText(/Codex reset confirmed|private-reset-diagnostic/)).toHaveCount(0);
  expect(ui.requests).toEqual(cases.map((_, index) => ({ index, method: "POST", body: "" })));
  expect(ui.forced).toEqual([]);
});

test("dismissing a pending reset cannot open a stale review over another account's expiry dialog", async ({ page }) => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const ui = await openCodexTracker(page, ["Daily", "Other"], async (route, method) => {
    if (method === "GET") return route.fulfill({ json: creditList });
    await pending;
    return route.fulfill({ status: 409, json: { code: "no_credit", reset: false, windows_reset: 0 } });
  });
  await ui.reset("Daily").click();
  await ui.confirm.click();
  await expect(ui.confirm).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(ui.confirmation).not.toBeVisible();
  await ui.expiry("Other").click();
  await expect(ui.details).toContainText("Available credits: 1");
  release();
  await expect.poll(() => ui.forced).toEqual(["/api/usage/quota-codex-0"]);
  await expect(ui.details.getByText("Other", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(ui.card("Daily").getByRole("alert")).toContainText("The selected Codex reset credit is unavailable.");
  expect(ui.requests).toEqual([
    { index: 0, method: "POST", body: "" }, { index: 1, method: "GET", body: "" },
  ]);
});

test("closing expiry cancels the previous account read and a late failure cannot replace the new account", async ({ page }) => {
  let release;
  const pending = new Promise((resolve) => { release = resolve; });
  const ui = await openCodexTracker(page, ["Old account", "New account"], async (route, _method, index) => {
    if (index === 1) return route.fulfill({ json: creditList });
    await pending;
    return route.fulfill({ status: 502, json: { error: "old account failed" } });
  });
  const oldRequest = (request) => request.url().endsWith("/quota-codex-0/codex-reset-credits");
  const started = page.waitForRequest(oldRequest);
  const cancelled = page.waitForEvent("requestfailed", oldRequest);
  await ui.expiry("Old account").click();
  await started;
  await expect(ui.details.getByRole("status")).toContainText("Loading reset credits");
  await page.keyboard.press("Escape");
  await expect(ui.expiry("Old account")).toBeFocused();
  await ui.expiry("New account").click();
  await expect(ui.details).toContainText("Available credits: 1");
  release();
  expect((await cancelled).failure().errorText).toMatch(/ABORTED|cancel/i);
  await expect(ui.details.getByText("New account", { exact: true })).toBeVisible();
  await expect(ui.details.getByRole("alert")).toHaveCount(0);
  await ui.details.getByRole("button", { name: "Close", exact: true }).click();
  await expect(ui.expiry("New account")).toBeFocused();
  expect(ui.requests.map(({ method }) => method)).toEqual(["GET", "GET"]);
});
