import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";

const rail = page => page.getByRole("navigation", { name: "Dashboard navigation", exact: true });
const dock = page => page.getByRole("navigation", { name: "Mobile quick navigation" });
const menuButton = page => page.getByRole("button", { name: "Account and application menu" });

async function expectStationaryFrame(page) {
  expect(await page.evaluate(() => ({
    document: window.scrollY,
    shell: document.querySelector(".dashboard-shell").scrollTop,
    stage: document.querySelector(".dashboard-stage").scrollTop,
    header: document.querySelector(".dashboard-context-header").getBoundingClientRect().top,
  }))).toEqual({ document: 0, shell: 0, stage: 0, header: 0 });
}

test.beforeEach(async ({ page }) => {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  await page.route("**/api/version", route => route.fulfill({ json: { hasUpdate: false } }));
});

test("anchors and off-screen keyboard targets scroll their own regions, never the dashboard frame", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 777 });
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/dashboard/profile");
  const main = page.locator("#dashboard-content");
  await page.getByRole("link", { name: "Skip to content" }).press("Enter");
  await expect(main).toBeFocused();
  await expect(main).toHaveCSS("outline-style", "solid");
  await page.getByRole("navigation", { name: "Settings sections" }).getByRole("link", { name: "Observability" }).click();
  await expect(page.locator("#settings-observability")).toBeInViewport();
  expect(await main.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await expect(main.locator("[data-dashboard-page]")).toHaveCSS("transform", "none");
  await expectStationaryFrame(page);

  // At this height the footer and all the main links cannot fit simultaneously.
  await page.setViewportSize({ width: 1280, height: 240 });
  for (const name of ["Documentation", "Usage"]) {
    const link = rail(page).getByRole("link", { name, exact: true });
    await link.evaluate(element => element.scrollIntoView({ block: "start" }));
    await link.focus();
    await expect(link).toBeFocused();
    await expect(link).toBeInViewport({ ratio: 0.95 });
    await expectStationaryFrame(page);
  }
});

test("landscape menus and Chat controls stay reachable above the phone dock", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 320 });
  await page.goto("/dashboard/usage");
  await expect(page.getByRole("group", { name: "Usage period" })).toBeVisible();
  const aboveDock = async target => {
    await expect(target).toBeInViewport({ ratio: 0.95 });
    const bounds = await target.boundingBox();
    expect(bounds.y + bounds.height).toBeLessThanOrEqual((await dock(page).boundingBox()).y + 1);
    await expectStationaryFrame(page);
  };
  await menuButton(page).press("ArrowUp");
  const lastAction = page.getByRole("menuitem", { name: /Shut down gateway/ });
  await expect(lastAction).toBeFocused();
  await aboveDock(lastAction);
  await page.keyboard.press("Escape");
  await expect(menuButton(page)).toBeFocused();

  await page.keyboard.press("Control+k");
  const finder = page.getByRole("dialog", { name: "Find a page" });
  await finder.getByRole("searchbox").press("ArrowUp");
  const lastResult = finder.getByRole("link").last();
  await expect(lastResult).toBeFocused();
  await expect(lastResult).toBeInViewport({ ratio: 0.95 });
  await expect(finder.locator(".navigation-search-footer")).toBeInViewport({ ratio: 0.95 });
  await page.keyboard.press("Escape");
  await expect(finder).toBeHidden();

  await dock(page).getByRole("link", { name: "Chat", exact: true }).click();
  const composer = page.getByPlaceholder("Message AI");
  await composer.fill("Local unsent draft");
  const send = page.getByRole("button", { name: "Send", exact: true });
  await send.scrollIntoViewIfNeeded();
  await aboveDock(send);
  await expect(composer).toBeFocused();
  await expect(composer).toBeInViewport();
  await dock(page).getByRole("button", { name: "More navigation" }).click();
  const drawer = page.getByRole("dialog", { name: "Dashboard navigation" });
  await expect(drawer).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(drawer).toBeHidden();
  await expect(page.locator("#dashboard-content")).toBeFocused();
  await expect(composer).toHaveValue("Local unsent draft");
  await expectStationaryFrame(page);
});

test("traversing a Usage tab does not restore stale scroll on the next sidebar visit", async ({ page }) => {
  await page.goto("/dashboard/profile");
  const main = page.locator("#dashboard-content");
  await expect(page.locator("#settings-observability")).toBeVisible();
  await main.evaluate(element => { element.scrollTop = 240; });
  await expect.poll(() => main.evaluate(element => element.scrollTop)).toBe(240);
  await rail(page).getByRole("link", { name: "Usage", exact: true }).click();
  await page.getByRole("button", { name: "Request details", exact: true }).click();
  await expect(page).toHaveURL(/tab=details/);
  await page.goBack();
  await expect(page.getByRole("button", { name: "Overview", exact: true })).toHaveAttribute("aria-pressed", "true");
  await rail(page).getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page.locator("#settings-observability")).toBeVisible();
  await expect(main).toBeFocused();
  expect(await main.evaluate(element => element.scrollTop)).toBe(0);
});

test("reduced transparency flattens chrome in both themes without losing focus or motion", async ({ page }) => {
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setEmulatedMedia", { features: [
    { name: "prefers-reduced-transparency", value: "reduce" },
    { name: "prefers-color-scheme", value: "light" },
  ] });
  await page.goto("/dashboard/usage");
  await expect(page.getByRole("group", { name: "Usage period" })).toBeVisible();
  const header = page.locator(".dashboard-context-header");
  const surface = page.locator("#dashboard-content");
  const colors = new Set();
  for (const mode of ["light", "dark"]) {
    if (mode === "dark") await header.getByRole("button", { name: "Switch to dark mode" }).click();
    const base = await page.locator(".dashboard-shell").evaluate(element => getComputedStyle(element).backgroundColor);
    colors.add(base);
    await expect(surface).toHaveCSS("background-color", base);
    await expect(header).toHaveCSS("box-shadow", "none");
    await menuButton(page).press("ArrowDown");
    const menu = page.getByRole("menu", { name: "Account and application actions" });
    await expect(menu).toHaveCSS("backdrop-filter", "none");
    await expect(menu).toHaveCSS("background-color", await header.evaluate(element => getComputedStyle(element).backgroundColor));
    const first = menu.getByRole("menuitem", { name: /Appearance/ });
    await expect(first).toBeFocused();
    await expect(first).toHaveCSS("outline-style", "solid");
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(menuButton(page)).toBeFocused();
  }
  expect(colors.size).toBe(2);
  await page.keyboard.press("Control+k");
  const finder = page.getByRole("dialog", { name: "Find a page" });
  await expect(finder.getByRole("searchbox")).toBeFocused();
  expect(await finder.evaluate(element => getComputedStyle(element, "::backdrop").backdropFilter)).toBe("none");
  await expect(page.locator("[data-dashboard-page]")).not.toHaveCSS("animation-name", "none");
});

test("the default dashboard renders local text and icon fonts without third-party requests", async ({ page, baseURL }) => {
  const origin = new URL(baseURL).origin;
  const external = new Set();
  await page.route(url => /^https?:$/.test(url.protocol) && url.origin !== origin, route => {
    external.add(new URL(route.request().url()).origin);
    return route.abort();
  });
  await page.goto("/dashboard/usage");
  const icon = page.getByRole("button", { name: "Overview", exact: true }).locator(".material-symbols-outlined");
  await expect(icon).toHaveCSS("opacity", "1");
  const loaded = await page.evaluate(async () => {
    await document.fonts.ready;
    return Array.from(document.fonts).filter(face => face.status === "loaded").map(face => face.family.replace(/["']/g, ""));
  });
  expect(loaded).toEqual(expect.arrayContaining(["DM Sans Variable", "Material Symbols Outlined"]));
  // A rendered glyph occupies one slot, not the full width of its ligature text.
  await expect(icon).toBeVisible();
  expect(await icon.evaluate(element => element.offsetWidth / parseFloat(getComputedStyle(element).fontSize))).toBeLessThan(1.5);
  expect([...external]).toEqual([]);
});
