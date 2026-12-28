import { test, expect } from "@playwright/test";
import { UI_TEST_ORIGIN, UI_TEST_PASSWORD } from "./test-settings.mjs";

const conn = { id: "windows-codex", provider: "codex", name: "Daily", authType: "oauth", isActive: true };
const usage = `/api/usage/${conn.id}`;
const creditUrl = `${usage}/codex-reset-credits`;
const stale = { status: 409, json: { code: "no_credit", reset: false, windows_reset: 0 } };

async function tracker(page, quota, creditRequest, settings = {}) {
  await page.setViewportSize({ width: 390, height: 844 });
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  await page.route("**/api/providers/client?*", route => route.fulfill({ json: {
    connections: [conn], providerOptions: [conn.provider], totals: { eligibleConnections: 1, providerFilteredConnections: 1 },
    pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
  } }));
  await page.route("**/api/settings", route => route.fulfill({ json: settings }));
  const creditMethods = [];
  await page.route(url => url.pathname === usage || url.pathname === creditUrl, async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname === creditUrl) {
      creditMethods.push(request.method());
      return route.fulfill(await creditRequest(request.method()));
    }
    expect(url.pathname).toBe(usage);
    expect(request.method()).toBe("GET");
    return route.fulfill({ json: quota(url.searchParams.has("force")) });
  });
  await page.goto("/dashboard/quota");
  return { creditMethods, reset: page.getByRole("button", { name: /Use one Codex reset credit/ }) };
}

test("a stale selection keeps keyboard focus in the review, then one Escape restores its original trigger", async ({ page }) => {
  let release;
  const pending = new Promise(resolve => { release = resolve; });
  const ui = await tracker(page, force => ({
    quotas: { weekly: { used: 72, total: 100, windowSeconds: 604800 } },
    resetCredits: { availableCount: force ? 1 : 2 },
  }), method => method === "POST" ? stale : pending);
  const refreshed = page.waitForResponse(response => response.url().endsWith(`${usage}?force=1`));
  await ui.reset.press("Enter");
  const confirmation = page.getByRole("dialog", { name: "Reset Codex limit?" });
  await confirmation.getByRole("button", { name: "Reset limit", exact: true }).press("Enter");
  const review = page.getByRole("dialog", { name: "Codex Reset Credit Expiry" });
  const notice = review.getByRole("alert");
  try {
    await expect(notice).toBeFocused();
    await expect(review.getByRole("status")).toContainText("Loading reset credits");
    await refreshed;
  } finally {
    release({ json: { availableCount: 1, credits: [{ id: "remaining", status: "available", expiresAt: "2099-01-01T00:00:00Z" }] } });
  }
  await expect(review.getByRole("listitem")).toContainText("available");
  await expect(notice).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(review).not.toBeVisible();
  await expect(ui.reset).toHaveAccessibleName(/1 available/);
  await expect(ui.reset).toBeFocused();
  expect(ui.creditMethods).toEqual(["POST", "GET"]);
});

test("a weekly-only plan uses the selected language, keeps a real zero meter, and cannot opt into a five-hour ping", async ({ page }) => {
  await page.context().addCookies([{ name: "locale", value: "es", url: UI_TEST_ORIGIN }]);
  const ui = await tracker(page, () => ({ quotas: {
    weekly: { used: 100, total: 100, windowSeconds: 604800, resetAt: "2099-01-01T00:00:00Z" },
    spark_session: { used: 4, total: 100, windowSeconds: 18000, resetAt: "2001-01-01T00:00:00Z" },
  } }), () => ({ status: 400 }));
  const card = page.locator(".quota-account-card");
  await expect(card.getByText("Semanal", { exact: true })).toBeVisible();
  const meter = card.getByRole("meter");
  await expect(meter).toHaveCount(1);
  await expect(meter).toHaveAccessibleName(/Semanal/);
  await expect(meter).toHaveAttribute("aria-valuenow", "0");
  expect((await meter.boundingBox()).width).toBeGreaterThan(200);
  const ping = card.getByRole("button", { name: "Activar o desactivar el ping automático", exact: true });
  await expect(ping).toHaveAttribute("aria-pressed", "false");
  await expect(ping).toBeDisabled();
  expect(await card.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(ui.creditMethods).toEqual([]);
});

test("confirming a credit count that aged out while the dialog was open cannot spend a reset", async ({ page }) => {
  await page.clock.install();
  await page.addInitScript(() => localStorage.setItem("quotaAutoRefresh", "false"));
  const ui = await tracker(page, () => ({ quotas: { session: { used: 100, total: 100 } }, resetCredits: { availableCount: 1 } }), () => stale);
  await ui.reset.click();
  const dialog = page.getByRole("dialog", { name: "Reset Codex limit?" });
  await expect(dialog).toBeVisible();
  await page.clock.fastForward(301_000);
  await dialog.getByRole("button", { name: "Reset limit", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.locator(".quota-account-card").getByRole("alert")).toContainText("The Codex connection changed.");
  await expect(ui.reset).toBeDisabled();
  expect(ui.creditMethods).toEqual([]);
});
