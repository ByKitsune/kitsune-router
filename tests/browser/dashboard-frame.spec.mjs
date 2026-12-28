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

test("a panned visual keyboard viewport keeps the draft, dock and page finder reachable without constraining zoom", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/dashboard/basic-chat");
  const composer = page.getByPlaceholder("Message AI");
  await composer.fill("Keep this draft");
  const header = page.locator(".dashboard-context-header");
  const send = page.getByRole("button", { name: "Send", exact: true });
  // Simulate engines that leave the layout viewport at full size while a
  // software keyboard reduces and pans the visual viewport.
  const viewport = (height, offsetTop, scale = 1) => page.evaluate(values => {
    for (const [field, value] of Object.entries(values)) {
      Object.defineProperty(window.visualViewport, field, { configurable: true, value });
    }
    window.visualViewport.dispatchEvent(new Event("resize"));
    window.visualViewport.dispatchEvent(new Event("scroll"));
  }, { height, offsetTop, scale });
  const bottom = async locator => {
    const bounds = await locator.boundingBox();
    return bounds.y + bounds.height;
  };
  await viewport(320, 28);
  await expect.poll(async () => (await header.boundingBox()).y).toBe(28);
  await expect.poll(() => bottom(dock(page))).toBe(348);
  await expect(composer).toBeFocused();
  await expect.poll(async () => (await composer.boundingBox()).y).toBeGreaterThanOrEqual(await bottom(header));
  expect(await bottom(send)).toBeLessThanOrEqual((await dock(page).boundingBox()).y + 1);
  await page.keyboard.press("Control+k");
  const finder = page.getByRole("dialog", { name: "Find a page" });
  await expect(finder.getByRole("searchbox")).toBeFocused();
  await viewport(240, 16);
  await expect.poll(() => bottom(finder)).toBeLessThanOrEqual(256);
  await finder.getByRole("searchbox").press("ArrowUp");
  const lastResult = finder.getByRole("link").last();
  await expect(lastResult).toBeFocused();
  expect((await lastResult.boundingBox()).y).toBeGreaterThanOrEqual(16);
  expect(await bottom(lastResult)).toBeLessThanOrEqual(256);
  await page.keyboard.press("Escape");
  await expect(composer).toBeFocused();
  await viewport(300, 84, 2);
  await expect.poll(() => bottom(dock(page))).toBe(844);
  await viewport(844, 0);
  await expect(composer).toHaveValue("Keep this draft");
  await expectStationaryFrame(page);
});

test("late update actions keep the active route in view and collapsing the rail retains keyboard focus", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 560 });
  let release;
  const waitForVersion = new Promise(resolve => { release = resolve; });
  await page.route("**/api/version", async route => {
    await waitForVersion;
    await route.fulfill({ json: { hasUpdate: true, latestVersion: "2.0.0" } });
  });
  await page.goto("/dashboard/usage");
  const usage = rail(page).getByRole("link", { name: "Usage", exact: true });
  await expect(usage).toBeInViewport({ ratio: 0.95 });
  release();
  await expect(rail(page).getByRole("button", { name: "Update options" })).toBeVisible();
  await expect(usage).toBeInViewport({ ratio: 0.95 });
  const collapse = page.getByRole("button", { name: "Collapse navigation", exact: true });
  await collapse.press("Enter");
  const expand = rail(page).getByRole("button", { name: "Expand navigation", exact: true });
  await expect(expand).toBeFocused();
  await expect(expand).toBeInViewport({ ratio: 0.95 });
  await expand.press("Enter");
  await expect(collapse).toBeFocused();
  await expect(usage).toBeInViewport({ ratio: 0.95 });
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

test("Back and Forward restore separate provider visits after loading, but respect a new scroll command", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 680 });
  let holdProviders;
  await page.route("**/api/providers", async route => {
    await holdProviders;
    await route.fulfill({ json: { connections: [] } });
  });
  await page.route("**/api/provider-nodes", route => route.fulfill({ json: { nodes: [] } }));
  await page.goto("/dashboard/providers");
  const main = page.locator("#dashboard-content");
  const library = page.getByRole("group", { name: "Provider library" });
  const settings = page.locator("#settings-observability");
  const at = value => expect.poll(() => main.evaluate(element => element.scrollTop)).toBe(value);
  await expect(library).toBeVisible();
  await main.evaluate(element => { element.scrollTop = 790; });
  await at(790);
  await rail(page).getByRole("link", { name: "Settings", exact: true }).click();
  await expect(settings).toBeVisible();
  await rail(page).getByRole("link", { name: "Providers", exact: true }).click();
  await expect(library).toBeVisible();
  await at(0);
  await main.evaluate(element => { element.scrollTop = 370; });
  await at(370);

  for (const interrupt of [false, true]) {
    await page.goBack();
    await expect(settings).toBeVisible();
    let release;
    holdProviders = new Promise(resolve => { release = resolve; });
    await page.goBack();
    await expect(main.getByRole("status", { name: "Loading...", exact: true })).toBeVisible();
    await expect(main).toBeFocused();
    await at(0);
    if (interrupt) await page.keyboard.press("Home");
    release();
    await expect(library).toBeVisible();
    await at(interrupt ? 0 : 790);
    await expectStationaryFrame(page);
    if (!interrupt) {
      await page.goForward();
      await expect(settings).toBeVisible();
      await page.goForward();
      await expect(library).toBeVisible();
      await at(370);
    }
  }
});

test("reduced effects persist independently of the rail, and the drawer can restore system defaults", async ({ page }) => {
  await page.goto("/dashboard/usage");
  await expect(page.getByRole("group", { name: "Usage period" })).toBeVisible();
  const toggle = page.getByRole("switch", { name: "Reduce visual effects" });
  const header = page.locator(".dashboard-context-header");
  await toggle.press("Space");
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveCSS("outline-style", "solid");
  await expect(header).toHaveCSS("box-shadow", "none");
  await expect(page.locator("[data-dashboard-page]")).toHaveCSS("animation-name", "none");
  await page.getByRole("button", { name: "Collapse navigation", exact: true }).click();
  await rail(page).getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page.locator("#dashboard-content")).toBeFocused();
  await page.reload();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("button", { name: "Expand navigation", exact: true })).toBeVisible();
  await expect(header).toHaveCSS("box-shadow", "none");
  await page.setViewportSize({ width: 390, height: 760 });
  await dock(page).getByRole("button", { name: "More navigation" }).click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await page.keyboard.press("Escape");
  await expect(header).not.toHaveCSS("box-shadow", "none");
  await expectStationaryFrame(page);
});

test("blocked local storage keeps effects usable without overriding OS motion or transparency preferences", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", {
      get() { throw new DOMException("Storage is blocked", "SecurityError"); },
    });
  });
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setEmulatedMedia", { features: [
    { name: "prefers-reduced-transparency", value: "reduce" },
    { name: "prefers-reduced-motion", value: "reduce" },
  ] });
  await page.goto("/dashboard/usage");
  await expect(page.getByRole("group", { name: "Usage period" })).toBeVisible();
  const toggle = rail(page).getByRole("switch", { name: "Reduce visual effects" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await rail(page).getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page.locator("#settings-observability")).toBeVisible();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(page.locator(".dashboard-context-header")).toHaveCSS("box-shadow", "none");
  await expect(page.locator("[data-dashboard-page]")).toHaveCSS("animation-name", "none");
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
  // Navigation and the local page finder must not start a page-view tracker.
  await rail(page).getByRole("link", { name: "Settings", exact: true }).click();
  await expect(page.locator("#settings-observability")).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog", { name: "Find a page" }).getByRole("searchbox")).toBeFocused();
  expect([...external]).toEqual([]);
});
