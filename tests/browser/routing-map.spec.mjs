import { test, expect } from "@playwright/test";
import { UI_TEST_PASSWORD } from "./test-settings.mjs";
import { controlActivity } from "./usage-activity-fixture.mjs";

// Exercise the real graph with synthetic connection/activity responses. No
// provider account or inference request is created by this visualization test.
async function openRoutingMap(page) {
  const login = await page.request.post("/api/auth/login", { data: { password: UI_TEST_PASSWORD } });
  expect(login.status()).toBe(200);
  const providerIds = ["bykitsune", "openai", "anthropic", "gemini", "groq", "openrouter", "codex", "antigravity", "nvidia", "xai", "kimi", "deepseek", "mistral", "qwen", "cerebras", "ollama"];
  await page.route("**/api/providers", route => route.fulfill({ json: {
    connections: providerIds.map(provider => ({ id: `fixture-${provider}`, provider, isActive: true })),
  } }));
  await controlActivity(page, {
    activeRequests: [{ provider: "openai", model: "synthetic-model" }],
    recentRequests: [{ id: "synthetic-recent", provider: "anthropic", model: "synthetic-model", timestamp: "2026-10-31T00:00:00Z", promptTokens: 1, completionTokens: 1 }],
    errorProvider: "gemini", pending: { byModel: {}, byAccount: {} },
  });
  await page.goto("/dashboard/usage");
  const map = page.getByRole("region", { name: "Routing map", exact: true });
  await map.scrollIntoViewIfNeeded();
  await expect(map.locator('.react-flow__node[data-id="provider-openai"] .topology-provider')).toHaveAttribute("data-state", "active");
  return map;
}

test("routing map animates connected flow, distinguishes activity and pauses outside the viewport", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 600 });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  const map = await openRoutingMap(page);
  await expect(map).toHaveAttribute("data-motion", "running");
  await expect(map.locator('.react-flow__node[data-id="provider-gemini"] .topology-provider')).toHaveAttribute("data-state", "error");
  await expect(map.locator('.react-flow__node[data-id="provider-anthropic"] .topology-provider')).toHaveAttribute("data-state", "recent");
  await expect(map.locator('.react-flow__node[data-id="provider-bykitsune"] .topology-provider')).toHaveAttribute("data-state", "connected");
  await expect(map.locator(".topology-hub-count")).toHaveText("1");
  const flow = map.locator('.topology-connection[data-state="active"] .topology-connection-flow');
  await expect(flow).toBeVisible();
  expect(await flow.evaluate(element => {
    const viewport = element.ownerSVGElement.getBoundingClientRect();
    return viewport.width > 0 && viewport.height > 0 && element.getTotalLength() > 0 && !element.getAttribute("d").includes("NaN");
  })).toBe(true);
  const firstOffset = await flow.evaluate(element => getComputedStyle(element).strokeDashoffset);
  await expect.poll(() => flow.evaluate(element => getComputedStyle(element).strokeDashoffset)).not.toBe(firstOffset);
  await page.locator("#dashboard-content").evaluate(element => element.scrollTo(0, 0));
  await expect(map).toHaveAttribute("data-motion", "paused");
  await expect(flow).toHaveCSS("animation-play-state", "paused");
  await map.scrollIntoViewIfNeeded();
  await expect(map).toHaveAttribute("data-motion", "running");
  await expect(flow).toHaveCSS("animation-play-state", "running");
  const before = await map.locator(".react-flow__viewport").getAttribute("style");
  await map.getByRole("button", { name: "Zoom In", exact: true }).click();
  await expect.poll(() => map.locator(".react-flow__viewport").getAttribute("style")).not.toBe(before);
  await map.getByRole("button", { name: "Fit View", exact: true }).click();
  await expect.poll(() => map.locator(".react-flow").evaluate(element => {
    const bounds = element.getBoundingClientRect();
    // A numeric 0.12 becomes subpixel padding in React Flow 13. Real fitted
    // nodes must retain a useful margin after the interactive Fit View action.
    return [...element.querySelectorAll(".react-flow__node")].every(node => {
      const rect = node.getBoundingClientRect();
      return rect.left > bounds.left + bounds.width * 0.02
        && rect.right < bounds.right - bounds.width * 0.02
        && rect.top > bounds.top + bounds.height * 0.02
        && rect.bottom < bounds.bottom - bounds.height * 0.02;
    });
  })).toBe(true);
  expect(errors).toEqual([]);
});

test("routing map retains readable status and controls without motion on a narrow screen", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
  await page.addInitScript(() => localStorage.setItem("theme", JSON.stringify({ state: { theme: "dark" }, version: 0 })));
  const map = await openRoutingMap(page);
  await expect(map).toHaveAttribute("data-layout", "fan");
  await expect(map).toHaveAttribute("data-motion", "paused");
  await expect(map.locator('.react-flow__node[data-id="provider-openai"] .topology-provider')).toHaveCSS("animation-name", "none");
  await expect(map.locator(".topology-hub-orbit").first()).toHaveCSS("animation-name", "none");
  await expect(map.locator(".topology-connection-flow").first()).toHaveCSS("display", "none");
  await expect(map.getByText("Connected", { exact: true })).toBeVisible();
  await expect(map.getByText("Active", { exact: true })).toBeVisible();
  const fit = map.getByRole("button", { name: "Fit View", exact: true });
  await expect(fit).toBeVisible();
  expect((await fit.boundingBox()).height).toBeGreaterThanOrEqual(44);
  await expect.poll(() => map.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    return [...element.querySelectorAll(".topology-provider")].every(node => {
      const rect = node.getBoundingClientRect();
      const label = node.querySelector(".truncate");
      const renderedFontSize = parseFloat(getComputedStyle(label).fontSize) * rect.width / node.offsetWidth;
      return rect.left >= bounds.left && rect.right <= bounds.right && rect.top >= bounds.top && rect.bottom <= bounds.bottom && renderedFontSize >= 10;
    });
  })).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

for (const [osTheme, appTheme] of [["dark", "light"], ["light", "dark"]]) {
  test(`routing map follows explicit ${appTheme} app theme on a ${osTheme} operating system`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: osTheme, reducedMotion: "reduce" });
    await page.addInitScript(theme => {
      localStorage.setItem("theme", JSON.stringify({ state: { theme }, version: 0 }));
    }, appTheme);
    const map = await openRoutingMap(page);
    await expect.poll(() => page.locator("html").evaluate(element => getComputedStyle(element).colorScheme)).toBe(appTheme);
    await expect(map.locator(".react-flow")).toHaveCSS("color-scheme", appTheme);
  });
}

test("routing map draws every route even if node measurements never arrive", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 840 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.addInitScript(() => {
    window.ResizeObserver = class extends window.ResizeObserver {
      observe(target, options) {
        if (!target.classList.contains("react-flow__node")) super.observe(target, options);
      }
    };
  });
  const map = await openRoutingMap(page);
  const complete = () => map.evaluate(element => {
    const nodes = [...element.querySelectorAll(".topology-provider")];
    const edges = [...element.querySelectorAll(".topology-connection-base")];
    return nodes.length > 0 && edges.length === nodes.length &&
      nodes.every(node => getComputedStyle(node).visibility === "visible" && node.offsetHeight > 0) &&
      edges.every(edge => Number.isFinite(edge.getTotalLength()) && edge.getTotalLength() > 0);
  });
  await expect.poll(complete).toBe(true);
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(map).toHaveAttribute("data-layout", "fan");
  await map.getByRole("button", { name: "Fit View", exact: true }).click();
  await expect.poll(complete).toBe(true);
});

test("a route in use appears before its first aggregate, but zero counts and old history do not create connections", async ({ page }) => {
  await page.route("**/api/usage/stats?*", route => {
    const recorded = new URL(route.request().url()).searchParams.get("period") === "7d" ? 1 : 0;
    return route.fulfill({ json: {
      totalRequests: recorded, byModel: {}, byProvider: { opencode: { requests: recorded } },
    } });
  });
  const map = await openRoutingMap(page);
  const free = map.locator('.react-flow__node[data-id="provider-opencode"] .topology-provider');
  await page.evaluate(() => window.usageSource.send({
    activeRequests: [{ provider: "opencode", count: 0 }],
    recentRequests: [{ provider: "opencode", model: "old-attempt", timestamp: "2020-01-01T00:00:00Z" }],
  }));
  await expect(page.getByText("old-attempt")).toBeVisible();
  await expect(free).toHaveCount(0);
  await page.evaluate(() => window.usageSource.send({
    activeRequests: [{ provider: "opencode", count: 1 }, { provider: "mimo-free", count: 1 }],
  }));
  await expect(free).toHaveAttribute("data-state", "active");
  await expect(map.locator(".topology-hub-count")).toHaveText("1");
  await expect(map.locator('[data-id="provider-mimo-free"]')).toHaveCount(0);
  await page.evaluate(() => window.usageSource.disconnect(2));
  await expect(free).toHaveCount(0);
  await page.getByRole("group", { name: "Usage period" }).getByRole("button", { name: "7D" }).click();
  await expect(free).toBeVisible();
  await expect(free).not.toHaveAttribute("data-state", "active");
  await page.getByRole("group", { name: "Usage period" }).getByRole("button", { name: "Today" }).click();
  await expect(free).toHaveCount(0);
});

test("activity while hidden preserves keyboard zoom and reconnects every edge to its card", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 840 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const map = await openRoutingMap(page);
  const transform = () => map.locator(".react-flow__viewport").evaluate(view => getComputedStyle(view).transform);
  const nextPaint = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await nextPaint();
  const initial = await transform();
  await map.getByRole("button", { name: "Zoom In", exact: true }).press("Enter");
  await expect.poll(transform).not.toBe(initial);
  const zoomed = await transform();
  const hidden = await page.addStyleTag({ content: ".usage-routing-panel { display: none !important; }" });
  await expect(map).toBeHidden();
  await nextPaint();
  await page.evaluate(() => window.usageSource.send({
    activeRequests: [{ provider: "gemini", count: 1 }], errorProvider: "openai",
  }));
  await expect(page.locator('.usage-routing-panel [data-id="provider-gemini"] .topology-provider')).toHaveAttribute("data-state", "active");
  await hidden.evaluate(style => style.remove());
  await map.scrollIntoViewIfNeeded();
  await expect(map.locator('[data-id="provider-gemini"] .topology-provider')).toHaveAttribute("data-state", "active");
  await expect(map.locator(".topology-connection[data-state='error']")).toHaveCount(1);
  await nextPaint();
  expect(await transform()).toBe(zoomed);
  await map.getByRole("button", { name: "Fit View", exact: true }).press("Enter");
  await expect.poll(transform).toBe(initial);
  await expect.poll(() => map.evaluate(element => {
    const nodes = [...element.querySelectorAll(".react-flow__node-provider")];
    const edges = [...element.querySelectorAll(".topology-connection-base")];
    return nodes.length > 0 && nodes.length === edges.length && nodes.every(node => {
      const rect = node.getBoundingClientRect();
      return rect.width > 0 && getComputedStyle(node).visibility === "visible" && edges.some(path => {
        const point = path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM());
        const dx = Math.abs(point.x - (rect.x + rect.width / 2));
        const dy = Math.abs(point.y - (rect.y + rect.height / 2));
        return (dx < 0.5 && Math.abs(dy - rect.height / 2) < 0.5) ||
          (dy < 0.5 && Math.abs(dx - rect.width / 2) < 0.5);
      });
    });
  })).toBe(true);
});

test("routing map keeps a confirmed active provider visible past one minute", async ({ page }) => {
  await page.clock.install();
  const map = await openRoutingMap(page);
  await page.clock.fastForward(65_000);
  await expect(map.locator(".topology-hub-count")).toHaveText("1");
  await expect(map.locator('.react-flow__node[data-id="provider-openai"] .topology-provider')).toHaveAttribute("data-state", "active");
});
