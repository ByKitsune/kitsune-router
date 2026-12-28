import { afterEach, describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import { compileHydratedPageWrapper, renderHydratedPage } from "../helpers/hydrated-page-harness.js";

const require = createRequire(import.meta.url);
const babel = require("next/dist/compiled/babel/core");
function compile(file) {
  const filename = new URL(`../../src/${file}.js`, import.meta.url);
  return babel.transformSync(readFileSync(filename, "utf8"), {
    filename: filename.pathname, babelrc: false, configFile: false,
    presets: [[require("next/dist/compiled/babel/preset-react"), { runtime: "automatic" }]],
    plugins: [require("next/dist/compiled/babel/plugin-transform-modules-commonjs")],
  }).code;
}
const components = {
  menu: compile("shared/components/HeaderMenu"),
  profile: compile("app/(dashboard)/dashboard/profile/page"),
  sidebar: compile("shared/components/Sidebar"),
};
const hook = compile("shared/hooks/useGatewayShutdown");

// Run the actual callbacks, timers, hook and rendered controls. This fixture
// handles React scheduling; no POST can reach the test user's running gateway.
async function mount(name, version = { hasUpdate: true, latestVersion: "2.0.0" }) {
  const shutdown = vi.fn();
  const writeText = vi.fn().mockResolvedValue(undefined);
  const slots = [];
  const effects = [];
  let index;
  let mounted = false;
  const react = {
    useState(initial) {
      const key = index++;
      if (!(key in slots)) slots[key] = initial;
      return [slots[key], next => { slots[key] = typeof next === "function" ? next(slots[key]) : next; }];
    },
    useEffect(effect, deps) { if (!mounted && deps?.length === 0) effects.push(effect); },
    useRef(value) { return slots[index++] ??= { current: value }; },
    useId: () => "fixture", useSyncExternalStore: () => "en",
  };
  const jsx = (type, props) => props?.onCopyAndShutdown ? type(props) : ({ type, props });
  function load(code) {
    const mod = { exports: {} };
    vm.runInNewContext(code, {
      module: mod, exports: mod.exports, setInterval, clearInterval, setTimeout, clearTimeout, AbortController,
      navigator: { clipboard: { writeText } }, window: { addEventListener() {}, location: { origin: "http://localhost" } },
      fetch(url, options) {
        if (url === "/api/version") return Promise.resolve(Response.json(version));
        if (url === "/api/settings") return Promise.resolve(Response.json({}));
        if (url === "/api/version/shutdown") return shutdown(options);
        throw new Error("Unexpected request");
      },
      require(id) {
        if (id === "react") return react;
        if (id === "react/jsx-runtime") return { jsx, jsxs: jsx };
        if (id === "@/shared/hooks/useGatewayShutdown.js") return load(hook);
        if (id === "@/i18n/withRuntimeI18nPage") return compileHydratedPageWrapper(jsx);
        if (id === "@/shared/hooks/useTheme") return { useTheme: () => ({ theme: "light" }) };
        if (id === "@/shared/utils/dashboardAuthMode.js") return { resolveDashboardAuthMode: () => ({ authMode: "password" }) };
        if (id === "@/shared/utils/cn") return { cn: (...values) => values.join(" ") };
        if (id === "@/shared/constants/config") return { APP_CONFIG: { version: "1.1.2" }, BRAND: {}, UPDATER_CONFIG: { installCmdLatest: "fixture", shutdownCountdownSec: 3 } };
        if (id === "@/shared/components/accountStrategies.js") return { ACCOUNT_STRATEGIES: [] };
        if (id === "./Modal" || id === "@/shared/components/Modal") return { ConfirmModal: "confirmation" };
        if (id === "motion/react") return { motion: {}, useReducedMotion: () => true };
        if (id === "next/navigation") return { usePathname: () => "/dashboard" };
        if (id === "./navigation/dashboardNavigation") return {
          getNavigationGroups: () => [{ id: "workspace", items: [{ id: "media", children: [] }] }, { id: "preferences", items: [] }],
          findNavigationRoute: () => null, isNavigationRoute: () => false,
        };
        if (id === "prop-types") return require(id);
        return {};
      },
    });
    return mod.exports;
  }
  const Page = load(components[name]).default;
  function render() { index = 0; return renderHydratedPage(Page); }
  function find(predicate, node = render()) {
    if (!node?.props) return null;
    if (predicate(node)) return node.props;
    for (const child of [node.props.children].flat(Infinity)) {
      if (!child?.props) continue;
      const match = find(predicate, child);
      if (match) return match;
    }
    return null;
  }
  render();
  mounted = true;
  effects.forEach(effect => effect());
  await vi.advanceTimersByTimeAsync(0);
  const button = label => find(({ props }) => typeof props.onClick === "function" &&
    (props.children === label || props["aria-label"] === label || props.label === label));
  return { button, shutdown, writeText, find, modal: () => find(node => node.type === "confirmation"), alert: node => find(item => item.props.role === "alert", node) };
}

afterEach(() => { vi.useRealTimers(); });

describe("dashboard shutdown acknowledgements", () => {
  it.each(["menu", "profile"])("retains %s confirmation on denial and closes only on an accepted request", async name => {
    vi.useFakeTimers();
    const ui = await mount(name);
    if (name === "menu") ui.button("Account and application menu").onClick();
    ui.button(name === "menu" ? "Shut down gateway" : "Shutdown").onClick();
    const reply = Promise.withResolvers();
    ui.shutdown.mockReturnValueOnce(reply.promise);
    const submitted = ui.modal().onConfirm();
    expect(ui.modal().loading).toBe(true);
    await ui.modal().onConfirm();
    expect(ui.shutdown).toHaveBeenCalledOnce();
    reply.resolve(Response.json({ success: true }, { status: 401 }));
    await submitted;
    expect(ui.modal().isOpen).toBe(true);
    expect(ui.alert(ui.modal().message).children).toMatch(/Sign in/);
    ui.shutdown.mockResolvedValueOnce(Response.json({ success: true }, { status: 202 }));
    await ui.modal().onConfirm();
    expect(ui.modal().isOpen).toBe(false);
  });

  it("distinguishes an installed upgrade from the running build without offering another install", async () => {
    vi.useFakeTimers();
    const ui = await mount("sidebar", { currentVersion: "2.0.0", latestVersion: "2.0.0", hasUpdate: false });
    const labels = ui.find(node => node.props.children?.includes?.("Installed v"));
    expect(labels.children).toEqual(expect.arrayContaining(["2.0.0", "Running v", "1.1.2"]));
    expect(ui.button("Update options")).toBeNull();
    expect(ui.button("Copy & shut down")).toBeNull();
  });

  it("does not schedule shutdown if the copy prompt resolves after the update dialog was cancelled", async () => {
    vi.useFakeTimers();
    const ui = await mount("sidebar");
    ui.button("Update options").onClick();
    ui.button("Show command").onClick();
    const clipboard = Promise.withResolvers();
    ui.writeText.mockReturnValueOnce(clipboard.promise);
    const copying = ui.button("Copy & shut down").onClick();
    ui.button("Cancel").onClick();
    clipboard.resolve();
    await copying;
    await vi.advanceTimersByTimeAsync(10000);
    expect(ui.shutdown).not.toHaveBeenCalled();
  });

  it("never offers reload after a rejected, malformed or disconnected shutdown until a user retry is accepted", async () => {
    vi.useFakeTimers();
    const ui = await mount("sidebar");
    ui.button("Update options").onClick();
    ui.button("Show command").onClick();
    ui.shutdown.mockResolvedValueOnce(Response.json({ success: false }, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ success: false }))
      .mockResolvedValueOnce(new Response("invalid"))
      .mockRejectedValueOnce(new Error("private-gateway-canary"))
      .mockImplementationOnce(({ signal }) => new Promise((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }))
      .mockResolvedValueOnce(Response.json({ success: true }, { status: 202 }));
    for (let attempt = 1; attempt <= 5; attempt++) {
      await ui.button("Copy & shut down").onClick();
      await vi.advanceTimersByTimeAsync(15000);
      expect(ui.shutdown).toHaveBeenCalledTimes(attempt);
      expect(ui.alert().children).toMatch(/^Shutdown not confirmed/);
      expect(ui.button("Reload page")).toBeNull();
    }
    await ui.button("Copy & shut down").onClick();
    await vi.advanceTimersByTimeAsync(3000);
    expect(ui.button("Reload page")).not.toBeNull();
    expect(ui.button("Copy & shut down")).toBeNull();
  });
});
