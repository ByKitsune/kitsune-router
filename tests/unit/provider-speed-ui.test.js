import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import * as providers from "../../src/shared/constants/providers.js";
import * as modelConstants from "../../src/shared/constants/models.js";
import * as providerIcon from "../../src/shared/utils/providerIcon.js";
import * as providerCustomModels from "../../src/shared/utils/providerCustomModels.js";
import * as disabledModels from "../../src/shared/utils/disabledModels.js";
import * as modelPickerFilter from "../../src/shared/utils/modelPickerFilter.js";
import * as thinkingLevels from "../../open-sse/providers/thinkingLevels.js";
import { compileHydratedPageWrapper, renderHydratedPage } from "../helpers/hydrated-page-harness.js";

const require = createRequire(import.meta.url);
const babel = require("next/dist/compiled/babel/core");
const directory = "../../src/app/(dashboard)/dashboard/providers/[id]/";
const compiled = new Map();

function componentSource(name) {
  if (!compiled.has(name)) {
    const filename = fileURLToPath(new URL(`${directory}${name}.js`, import.meta.url));
    compiled.set(name, {
      filename,
      code: babel.transformSync(readFileSync(filename, "utf8"), {
        filename, babelrc: false, configFile: false,
        presets: [[require("next/dist/compiled/babel/preset-react"), { runtime: "automatic" }]],
        plugins: [require("next/dist/compiled/babel/plugin-transform-modules-commonjs")],
      }).code,
    });
  }
  return compiled.get(name);
}

// This repo has no DOM test dependency. As in the existing component behavior
// tests, run the real page, ModelRow, effects, and event handlers with deterministic
// hook scheduling. Only network, unrelated widgets, and browser APIs are seams.
// This does not replace the isolated browser/keyboard check after the Next build.
function fixture({ provider = "openai", googleEnabled = false, settings = {}, customModels = [], catalog = null, accounts = null, accountCatalogs = {} } = {}) {
  const slots = [];
  const effects = [];
  const requests = [];
  const copies = [];
  const gates = [];
  let cursor = 0;
  let dirty = false;
  let tree;
  let currentProvider = provider;
  let savedSettings = structuredClone(settings);
  let readFailure = false;
  let writeFailure = false;
  const models = [
    { id: "gpt-6.1-sol", name: "GPT-6.1 Sol" },
    { id: "gpt-6-luna", name: "GPT-6 Luna" },
  ];
  const hooks = {
    useState(initial) {
      const slot = cursor++;
      if (!(slot in slots)) slots[slot] = typeof initial === "function" ? initial() : initial;
      return [slots[slot], (next) => {
        const value = typeof next === "function" ? next(slots[slot]) : next;
        if (!Object.is(value, slots[slot])) { slots[slot] = value; dirty = true; }
      }];
    },
    useRef(initial) {
      const slot = cursor++;
      if (!(slot in slots)) slots[slot] = { current: initial };
      return slots[slot];
    },
    useCallback(callback, deps) {
      const slot = cursor++;
      if (!slots[slot] || deps.some((dep, index) => !Object.is(dep, slots[slot].deps[index]))) {
        slots[slot] = { callback, deps };
      }
      return slots[slot].callback;
    },
    useMemo(factory, deps) {
      const slot = cursor++;
      if (!slots[slot] || deps.some((dep, index) => !Object.is(dep, slots[slot].deps[index]))) {
        slots[slot] = { value: factory(), deps };
      }
      return slots[slot].value;
    },
    useEffect(effect, deps) {
      const slot = cursor++;
      if (!slots[slot] || deps.some((dep, index) => !Object.is(dep, slots[slot].deps[index]))) {
        slots[slot]?.cleanup?.();
        slots[slot] = { deps };
        effects.push(() => { slots[slot].cleanup = effect(); });
      }
    },
  };
  const providerAccounts = () => accounts ?? [{ id: "fixture-account", provider: currentProvider, name: "Fixture account", isActive: true }];
  const response = (data, status = 200) => new Response(JSON.stringify(data), { status });
  const dispatch = async (url, options = {}) => {
    const method = options.method || "GET";
    const body = options.body ? JSON.parse(options.body) : undefined;
    requests.push({ url, method, body });
    if (url === "/api/settings") {
      if (method === "GET" && readFailure === "network") throw new Error("Offline");
      if (method === "GET") return response(savedSettings, readFailure ? 503 : 200);
      if (writeFailure === "network") throw new Error("Offline");
      if (writeFailure) return response({ error: "Settings are read-only" }, 403);
      savedSettings = { ...savedSettings, ...body };
      return response(savedSettings);
    }
    if (url === `/api/oauth/${currentProvider}/risk-status`) return response({ provider: currentProvider, enabled: googleEnabled });
    if (url === "/api/providers") return response({ connections: providerAccounts() });
    if (method === "PUT" && url.startsWith("/api/providers/") && typeof body?.isActive === "boolean") {
      const saved = providerAccounts();
      const index = saved.findIndex(account => `/api/providers/${encodeURIComponent(account.id)}` === url);
      if (index < 0) return response({ error: "Connection not found" }, 404);
      const connection = { ...saved[index], isActive: body.isActive };
      accounts = saved.with(index, connection);
      return response({ connection });
    }
    if (url === "/api/provider-nodes") return response({ nodes: [] });
    if (url === "/api/proxy-pools?isActive=true") return response({ proxyPools: [] });
    if (url === "/api/models/alias") return response({ aliases: {} });
    if (url === "/api/models/custom") return response({ models: customModels });
    if (url.startsWith("/api/models/disabled?")) return response({ ids: [] });
    if (url === "/api/providers/fixture-account/models") return response({ models: catalog || models });
    if (url.startsWith("/api/providers/") && url.endsWith("/models")) return response({ models: accountCatalogs[url.split("/")[3]] || [] });
    if (url === "/api/models/test" && method === "POST") return response({ ok: true });
    throw new Error(`Unexpected request ${method} ${url}`);
  };
  const fetch = async (url, options = {}) => {
    // Capture response data when the request begins, not when the gate opens.
    // A delayed pre-save GET must keep its old snapshot even after a PATCH.
    const pending = dispatch(url, options).then((value) => ({ value }), (error) => ({ error }));
    const gate = gates.find((entry) => !entry.used && entry.method === (options.method || "GET") && entry.url === url);
    if (gate) {
      gate.used = true;
      await gate.wait;
      if (gate.error) throw gate.error;
      if (gate.response) return gate.response;
    }
    const result = await pending;
    if (result.error) throw result.error;
    return result.value;
  };
  const jsx = (type, props) => ({ type, props: props || {} });
  const ui = Object.fromEntries([
    "Card", "Button", "Badge", "Input", "Modal", "CardSkeleton", "OAuthModal", "KiroOAuthWrapper", "CursorAuthModal", "ZedAuthModal", "IFlowCookieModal", "GitLabAuthModal", "Toggle", "Select", "EditConnectionModal", "NoAuthProxyCard", "ConfirmModal", "CapacityBadges",
  ].map((name) => [name, name]));
  const loaded = new Map();
  const load = (name) => {
    if (loaded.has(name)) return loaded.get(name);
    const { filename, code } = componentSource(name);
    const target = { exports: {} };
    vm.runInNewContext(code, {
      module: target, exports: target.exports, fetch, console: { ...console, log() {} }, setTimeout, clearTimeout, URLSearchParams, AbortController,
      require(id) {
        if (id === "react") return { ...hooks, useLayoutEffect: hooks.useEffect };
        if (id === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
        if (id === "next/navigation") return { useParams: () => ({ id: currentProvider }), useRouter: () => ({ push() {} }) };
        if (id === "next/link") return { __esModule: true, default: "a" };
        if (id === "next/image") return { __esModule: true, default: "img" };
        // Render the actual shared provider composition; styles have no behavior
        // in this deterministic hook/network fixture.
        if (id === "../components/ProviderWorkspace") return load("../components/ProviderWorkspace");
        if (id === "../components/DeleteProviderNode") return load("../components/DeleteProviderNode");
        if (id === "../useConnectionMove") return load("../useConnectionMove");
        if (id === "../components/ConnectionView") return load("../components/ConnectionView");
        if (id === "../connectionView.js") return load("../connectionView");
        if (id === "./[id]/CooldownTimer.js") return load("CooldownTimer");
        if (id === "../[id]/ConnectionRow") return { __esModule: true, default: "ConnectionRow" };
        if (id === "@/shared/hooks/useVisibleSelection.js") return load("../../../../../shared/hooks/useVisibleSelection");
        if (id === "@/shared/components/ModelLifecycleBadge") return load("../../../../../shared/components/ModelLifecycleBadge");
        if (id.endsWith(".css")) return {};
        if (id === "@/shared/components") return ui;
        if (id === "@/shared/hooks/useCopyToClipboard") return { useCopyToClipboard: () => ({ copied: null, copy: (value) => copies.push(value) }) };
        if (id === "@/shared/hooks/useModelCaps") return { useModelCaps: () => ({ getCaps: () => null }) };
        if (id === "@/shared/constants/models") return { ...modelConstants, getModelsByProviderId: () => models };
        if (id === "@/shared/constants/providers") return providers;
        if (id === "@/shared/utils/providerIcon") return providerIcon;
        if (id === "@/shared/utils/providerCustomModels") return providerCustomModels;
        if (id === "@/shared/utils/disabledModels.js") return disabledModels;
        if (id === "@/shared/utils/modelPickerFilter") return modelPickerFilter;
        if (id === "@/shared/utils/providerModelsFetcher") return { fetchSuggestedModels: async () => [] };
        if (id === "@/i18n/runtime") return { translate: (value) => value };
        if (id === "@/i18n/withRuntimeI18nPage") return compileHydratedPageWrapper(jsx);
        if (id === "open-sse/providers/thinkingLevels.js") return thinkingLevels;
        if (id.startsWith("@/")) return require(`../../src/${id.slice(2)}`);
        if (id.startsWith("open-sse/")) return require(`../../${id}`);
        if (id === "./ModelRow") return load("ModelRow");
        if (id.startsWith("./")) return { __esModule: true, default: id.slice(2) };
        return require(id);
      },
    }, { filename });
    loaded.set(name, target.exports);
    return target.exports;
  };
  const Page = load("page").default;
  const render = () => {
    dirty = false;
    cursor = 0;
    tree = renderHydratedPage(Page);
    effects.splice(0).forEach((effect) => effect());
    return tree;
  };
  const flush = async () => {
    for (let count = 0; count < 20; count += 1) {
      await new Promise(setImmediate);
      if (!dirty) return tree;
      render();
    }
    throw new Error("Page effects did not settle");
  };
  return {
    requests, copies,
    async mount() { render(); return flush(); },
    render, flush,
    async change(node, value) { await node.props.onChange({ target: { value } }); return flush(); },
    async navigate(providerId) { currentProvider = providerId; render(); return flush(); },
    failRead(value = true) { readFailure = value; },
    failWrite(value = true) { writeFailure = value; },
    settings() { return structuredClone(savedSettings); },
    replaceSettings(value) { savedSettings = structuredClone(value); },
    refresh() { nodes(tree).find((node) => node.type === "OAuthModal").props.onSuccess(); },
    hold(method, url) {
      const gate = { method, url, used: false };
      gate.wait = new Promise((resolve) => { gate.release = resolve; });
      gates.push(gate);
      return {
        get used() { return gate.used; },
        release() { gate.release(); },
        respond(data, status = 200) { gate.response = response(data, status); gate.release(); },
        reject() { gate.error = new Error("Delayed network error"); gate.release(); },
      };
    },
  };
}

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== "object") return [];
  const rendered = typeof tree.type === "function" ? tree.type(tree.props) : tree.props?.children;
  return [tree, ...nodes(rendered)];
}
function text(tree) {
  if (Array.isArray(tree)) return tree.map(text).join("");
  if (tree == null || typeof tree === "boolean") return "";
  if (typeof tree !== "object") return String(tree);
  if (tree.props?.["aria-hidden"] === "true") return "";
  return text(typeof tree.type === "function" ? tree.type(tree.props) : tree.props?.children);
}
const speedSelect = (tree) => nodes(tree).find((node) => node.type === "select" && node.props["aria-label"] === "Processing speed");
const thinkingSelect = (tree) => nodes(tree).find((node) => node.type === "select" && node.props["aria-label"] === "Thinking (provider default)");
const openaiRoute = "openai/gpt-6.1-sol";
const codexRoute = "cx/gpt-6.1-sol";
const row = (tree, route) => nodes(tree).find(node => node.props.role === "group" && node.props["aria-label"] === route);
const modelAction = (card, action) => nodes(card).find(node =>
  node.type === "button" && node.props["aria-label"] === `${action} ${card.props["aria-label"]}`);
const testButton = (tree, route = openaiRoute) => modelAction(row(tree, route), "Test");

function testModel(tree, route = openaiRoute) {
  const button = testButton(tree, route);
  expect(button, `Test ${route}`).toBeDefined();
  expect(button.props.disabled).toBe(false);
  return button.props.onClick();
}

function expectModelTest(tree, { route = openaiRoute, testing = false, disabled = testing, status = "" } = {}) {
  const card = row(tree, route);
  const button = modelAction(card, "Test");
  expect(text(button)).toBe(testing ? "Testing..." : "Test");
  expect(button.props.disabled).toBe(disabled);
  expect(text(nodes(card).find(node => node.props.role === "status"))).toBe(status);
}
const patches = (page) => page.requests.filter((request) => request.url === "/api/settings" && request.method === "PATCH");
const tests = (page) => page.requests.filter((request) => request.url === "/api/models/test");

describe("Provider processing speed UI", () => {
  it("uses the real advertised-model filter for the live speed catalog", async () => {
    const page = fixture({ catalog: [
      { id: "gpt-6.1-sol", name: "Current model" },
      { id: "gpt-4o", name: "Deprecated model" },
    ] });
    const tree = await page.mount();
    expect(row(tree, "openai/gpt-4o")).toBeUndefined();
    expect(row(tree, openaiRoute)).toBeDefined();
    expect(speedSelect(tree).props.disabled).toBe(false);
    await testModel(tree);
    expect(tests(page).at(-1).body).toEqual({ model: openaiRoute, kind: "llm", service_tier: "auto" });
  });

  it.each(["openai", "codex"])("loads %s speed separately from thinking and labels its limits", async (provider) => {
    const page = fixture({ provider, settings: {
      providerThinking: { [provider]: { mode: "high" } },
      providerServiceTier: { [provider]: { mode: "ultrafast" } },
    } });
    const tree = await page.mount();
    expect(speedSelect(tree)).toBeDefined();
    expect(speedSelect(tree).props.value).toBe("ultrafast");
    expect(thinkingSelect(tree).props.value).toBe("high");
    expect(nodes(speedSelect(tree)).filter((node) => node.type === "option").map((node) => node.props.value)).toEqual(["auto", "default", "fast", "ultrafast"]);
    expect(text(tree)).toMatch(/Auto.*inherit/i);
    expect(text(tree)).toMatch(/Standard/);
    expect(text(tree)).toMatch(/cost|quota/i);
    expect(text(tree)).toMatch(/model.*permission|permission.*model/i);
    if (provider === "codex") expect(text(tree)).toMatch(/entitlement.*unverified|unverified.*entitlement/i);
  });

  it("stores canonical tiers, preserves other providers, and removes only its Auto override", async () => {
    const page = fixture({ settings: {
      providerThinking: { openai: { mode: "high" } },
      providerServiceTier: { codex: { mode: "ultrafast" } },
    } });
    let tree = await page.mount();
    expect(speedSelect(tree)).toBeDefined();
    for (const mode of ["fast", "ultrafast", "default", "auto"]) {
      tree = await page.change(speedSelect(tree), mode);
      expect(patches(page).at(-1).body).toEqual({ providerServiceTier: {
        codex: { mode: "ultrafast" },
        ...(mode === "auto" ? {} : { openai: { mode } }),
      } });
      expect(speedSelect(tree).props.value).toBe(mode);
      expect(thinkingSelect(tree).props.value).toBe("high");
    }
  });

  it.each([true, "network"])("keeps the previous speed and shows failed save (%s)", async (failure) => {
    const page = fixture({ settings: { providerServiceTier: { openai: { mode: "default" } } } });
    let tree = await page.mount();
    expect(speedSelect(tree)).toBeDefined();
    page.failWrite(failure);
    tree = await page.change(speedSelect(tree), "fast");
    expect(speedSelect(tree).props.value).toBe("default");
    expect(nodes(tree).some((node) => node.props.role === "alert" && /not saved|could not save|failed to save/i.test(text(node)))).toBe(true);
  });

  it("does not overwrite another provider when the settings pre-read fails", async () => {
    const page = fixture();
    let tree = await page.mount();
    expect(speedSelect(tree)).toBeDefined();
    page.failRead();
    tree = await page.change(speedSelect(tree), "fast");
    expect(patches(page)).toEqual([]);
    expect(speedSelect(tree).props.value).toBe("auto");
    expect(nodes(tree).some((node) => node.props.role === "alert")).toBe(true);
  });

  it.each(["auto", "default", "fast", "ultrafast"])("tests the selected thinking and native %s tier without changing copied model IDs", async (mode) => {
    const page = fixture({ settings: {
      providerThinking: { openai: { mode: "high" } },
      providerServiceTier: { openai: { mode } },
    } });
    const tree = await page.mount();
    const route = "openai/gpt-6.1-sol(high)";
    await testModel(tree, route);
    expect(tests(page).at(-1).body).toEqual({ model: route, kind: "llm", service_tier: mode });
    modelAction(row(tree, route), "Copy").props.onClick();
    expect(page.copies).toEqual([route]);
  });

  it("uses the same test payload for a custom model", async () => {
    const page = fixture({ customModels: [{ providerAlias: "openai", id: "gpt-6-astra", type: "llm" }], settings: {
      providerThinking: { openai: { mode: "high" } },
      providerServiceTier: { openai: { mode: "ultrafast" } },
    } });
    const tree = await page.mount();
    await testModel(tree, "openai/gpt-6-astra(high)");
    expect(tests(page).at(-1).body).toEqual({ model: "openai/gpt-6-astra(high)", kind: "llm", service_tier: "ultrafast" });
  });

  it("keeps chat speed and thinking out of a custom embedding probe", async () => {
    const page = fixture({ customModels: [{ providerAlias: "openai", id: "text-embedding-3-small", type: "embedding" }], settings: {
      providerThinking: { openai: { mode: "high" } },
      providerServiceTier: { openai: { mode: "ultrafast" } },
    } });
    const tree = await page.mount();
    await testModel(tree, "openai/text-embedding-3-small");
    expect(tests(page).at(-1).body).toEqual({ model: "openai/text-embedding-3-small", kind: "embedding" });
  });

  it("marks an incompatible model unsupported without downgrading the chosen tier", async () => {
    const page = fixture({ settings: { providerServiceTier: { openai: { mode: "ultrafast" } } } });
    const tree = await page.mount();
    expect(testButton(tree, "openai/gpt-6-luna").props.disabled).toBe(true);
    expect(text(row(tree, "openai/gpt-6-luna"))).toMatch(/Ultrafast.*not supported/i);
    expect(speedSelect(tree).props.value).toBe("ultrafast");
    expect(testButton(tree).props.disabled).toBe(false);
  });

  it("respects a Codex live catalog that does not advertise the requested tier", async () => {
    const page = fixture({ provider: "codex", settings: { providerServiceTier: { codex: { mode: "ultrafast" } } }, catalog: [
      { id: "gpt-6.1-sol", name: "GPT-6.1 Sol", service_tiers: [{ id: "priority", name: "Fast" }] },
    ] });
    const tree = await page.mount();
    expect(testButton(tree, codexRoute).props.disabled).toBe(true);
    expect(text(row(tree, codexRoute))).toMatch(/Ultrafast.*not supported/i);
    expect(speedSelect(tree).props.value).toBe("ultrafast");
  });

  it("does not treat the first of multiple active accounts as global entitlement proof", async () => {
    const page = fixture({ provider: "codex", settings: { providerServiceTier: { codex: { mode: "ultrafast" } } },
      accounts: [
        { id: "fixture-account", provider: "codex", name: "First", isActive: true },
        { id: "next-account", provider: "codex", name: "Next", isActive: true },
      ],
      catalog: [{ id: "gpt-6.1-sol", service_tiers: [] }],
      accountCatalogs: { "next-account": [{ id: "gpt-6.1-sol", service_tiers: [{ id: "ultrafast" }] }] },
    });
    const tree = await page.mount();
    expect(text(row(tree, codexRoute))).not.toMatch(/not supported/i);
    expect(text(tree)).toMatch(/entitlement.*unverified/i);
    expect(testButton(tree, "cx/gpt-6-luna").props.disabled).toBe(true);
    expect(page.requests.filter((request) => request.url.endsWith("/models")).map((request) => request.url)).toEqual(["/api/providers/fixture-account/models"]);
    await testModel(tree, codexRoute);
    expect(tests(page).at(-1).body).toEqual({ model: codexRoute, kind: "llm", service_tier: "ultrafast" });
  });

  it("does not move a filtered neighbor or reuse a range after the view order changes", async () => {
    const accounts = ["Ten", "Ace", "Two", "Jack"].map((name, index) => ({
      id: String(index), name, provider: "openai", isActive: true, priority: index + 1,
    }));
    const page = fixture({ accounts });
    let tree = await page.mount();
    const control = label => nodes(tree).find(node => node.props["aria-label"] === label);
    const rows = () => nodes(tree).filter(node => node.type === "ConnectionRow");
    const boxes = () => nodes(tree).filter(node => node.type === "input" && node.props.type === "checkbox" && node.props["aria-label"]);
    const first = rows()[0].props;
    tree = await page.change(control("Sort connections"), "name");
    expect(rows().map(node => node.props.connection.name)).toEqual(["Ace", "Jack", "Ten", "Two"]);
    await first.onMoveDown(first.index);
    boxes()[0].props.onChange({ target: { checked: true }, nativeEvent: {} });
    tree = await page.flush();
    boxes()[2].props.onChange({ target: { checked: true }, nativeEvent: { shiftKey: true } });
    tree = await page.flush();
    expect(boxes().map(node => node.props.checked)).toEqual([true, true, true, false]);
    tree = await page.change(control("Search connections"), "Ten");
    expect(boxes().map(node => node.props.checked)).toEqual([false]);
    expect(rows()[0].props.isLast).toBe(true);
    expect(page.requests.filter(request => request.method !== "GET")).toEqual([]);
  });

  it("changes only the selected auto-ping opt-in and keeps the previous switch after a rejected save", async () => {
    const page = fixture({ provider: "codex", accounts: [
      { id: "managed", provider: "codex", authType: "oauth", name: "Managed", isActive: true },
    ] });
    let tree = await page.mount();
    const row = () => nodes(tree).find(node => node.type === "ConnectionRow").props;
    page.replaceSettings({ codexAutoPing: { connections: { sibling: true } } });
    page.failWrite();
    await row().onAutoPingToggle("managed", true);
    tree = await page.flush();
    expect(patches(page).at(-1).body).toEqual({ codexAutoPing: { connections: { sibling: true, managed: true } } });
    expect(row().autoPingOn).toBe(false);
    expect(row().onAutoPingToggle).toBeNull();
    expect(nodes(tree).some(node => node.props.role === "alert" && /Could not confirm/.test(text(node)))).toBe(true);
    page.failWrite(false);
    page.refresh();
    tree = await page.flush();
    await row().onAutoPingToggle("managed", true);
    tree = await page.flush();
    expect(row().autoPingOn).toBe(true);
    expect(page.settings().codexAutoPing.connections).toEqual({ sibling: true, managed: true });
  });

  it("bounds large connection lists and keeps the original priority indexes (#6100)", async () => {
    const accounts = Array.from({ length: 401 }, (_, i) => ({
      id: "pool-" + i, provider: "openai", name: "Account " + i, isActive: true, priority: i + 1,
    }));
    const page = fixture({ provider: "openai", accounts });
    let tree = await page.mount();
    const rows = () => nodes(tree).filter(n => n.type === "ConnectionRow");
    const turn = dir => nodes(tree).find(n => n.props?.["aria-label"] === dir + " page");
    expect(rows()).toHaveLength(40);
    expect(turn("Previous").props.disabled).toBe(true);
    for (let i = 1; i <= 10; i++) {
      turn("Next").props.onClick();
      tree = await page.flush();
      expect(rows()[0].props.index).toBe(40 * i);
      expect(rows()[0].props.isFirst).toBe(false);
    }
    expect(rows()).toHaveLength(1);
    expect(rows()[0].props.isLast).toBe(true);
    expect(turn("Next").props.disabled).toBe(true);
    turn("Previous").props.onClick();
    tree = await page.flush();
    expect(rows()[0].props.index).toBe(360);
  });

  it("moves only the expected neighbor on the other page and reconciles a rejected move (#6100)", async () => {
    const accounts = Array.from({ length: 41 }, (_, index) => ({
      id: `pool-${index + 1}`, provider: "openai", priority: 1, name: `Key ${index + 1}`, isActive: false,
    }));
    const page = fixture({ accounts });
    let tree = await page.mount();
    const rows = () => nodes(tree).filter(node => node.type === "ConnectionRow");
    const turn = async direction => {
      nodes(tree).find(node => node.props?.["aria-label"] === `${direction} page`).props.onClick();
      tree = await page.flush();
    };
    await turn("Next");
    const url = "/api/providers/pool-41";
    const move = page.hold("PUT", url);
    const last = rows()[0].props;
    const pending = last.onMoveUp(last.index);
    await last.onMoveUp(last.index);
    move.respond({ connection: { id: "pool-41", priority: 40 }, neighbor: { id: "pool-40", priority: 41 } });
    await pending;
    tree = await page.flush();
    expect(page.requests.filter(request => request.method === "PUT")).toEqual([{
      method: "PUT", url, body: { move: { provider: "openai", direction: "up", neighborId: "pool-40" } },
    }]);
    expect(rows()[0].props.connection).toMatchObject({ id: "pool-40", priority: 41 });
    await turn("Previous");
    expect(rows().at(-1).props.connection).toMatchObject({ id: "pool-41", priority: 40 });
    const conflict = page.hold("PUT", url);
    const moving = rows().at(-1).props;
    const rejected = moving.onMoveDown(moving.index);
    conflict.respond({ code: "STALE_CONNECTION_ORDER" }, 409);
    await rejected;
    tree = await page.flush();
    expect(nodes(tree).some(node => node.props?.role === "alert" && text(node) === "Failed to save")).toBe(true);
    expect(rows().at(-1).props.connection.id).toBe("pool-40");
  });

  it("ignores an old provider's failed move after changing providers (#6100)", async () => {
    const accounts = ["openai", "codex"].flatMap(provider => [1, 2].map(priority => ({
      provider, id: `${provider}-${priority}`, name: `Key ${priority}`, priority, isActive: false,
    })));
    const page = fixture({ accounts });
    let tree = await page.mount();
    const rows = () => nodes(tree).filter(node => node.type === "ConnectionRow");
    const request = page.hold("PUT", "/api/providers/openai-1");
    const first = rows()[0].props;
    const pending = first.onMoveDown(first.index);
    tree = await page.navigate("codex");
    request.reject();
    await pending;
    tree = await page.flush();
    expect(rows().map(row => row.props.connection.id)).toEqual(["codex-1", "codex-2"]);
    expect(nodes(tree).some(node => node.props?.role === "alert" && text(node) === "Failed to save")).toBe(false);
  });

  it("does not reuse the previous account's speed catalog while the next account is loading", async () => {
    const page = fixture({ provider: "codex", settings: { providerServiceTier: { codex: { mode: "ultrafast" } } },
      accounts: [
        { id: "fixture-account", provider: "codex", name: "First", isActive: true },
        { id: "next-account", provider: "codex", name: "Next", isActive: false },
      ],
      catalog: [{ id: "gpt-6.1-sol", service_tiers: [] }],
      accountCatalogs: { "next-account": [
        { id: "gpt-6.1-sol", service_tiers: [{ id: "ultrafast" }] },
        { id: "gpt-6-astra", service_tiers: [] },
      ] },
    });
    const nextCatalog = page.hold("GET", "/api/providers/next-account/models");
    let tree = await page.mount();
    expect(text(row(tree, codexRoute))).toMatch(/not supported/i);
    expect(testButton(tree, codexRoute).props.disabled).toBe(true);
    const nextAccount = nodes(tree).find((node) => node.type === "ConnectionRow" && node.props.connection.id === "next-account");
    await nextAccount.props.onToggleActive("next-account", true);
    tree = await page.flush();
    const firstAccount = nodes(tree).find((node) => node.type === "ConnectionRow" && node.props.connection.id === "fixture-account");
    await firstAccount.props.onToggleActive("fixture-account", false);
    tree = await page.flush();
    expect(nextCatalog.used).toBe(true);
    expect(text(row(tree, codexRoute))).not.toMatch(/not supported/i);
    expect(testButton(tree, codexRoute).props.disabled).toBe(false);
    expect(text(tree)).toMatch(/entitlement.*unverified/i);
    expect(row(tree, "cx/gpt-6-astra")).toBeUndefined();
    nextCatalog.release();
    tree = await page.flush();
    expect(testButton(tree, "cx/gpt-6-astra").props.disabled).toBe(true);
    await testModel(tree, codexRoute);
    expect(tests(page).at(-1).body).toEqual({ model: codexRoute, kind: "llm", service_tier: "ultrafast" });
  });

  it.each([true, "network"])("shows an initial settings read failure instead of presenting Auto as loaded (%s)", async (failure) => {
    const page = fixture();
    page.failRead(failure);
    const tree = await page.mount();
    expect(speedSelect(tree).props.disabled).toBe(true);
    expect(nodes(tree).some((node) => node.props.role === "alert" && /load.*settings/i.test(text(node)))).toBe(true);
    // A network failure also prevents the account list from loading, so Test
    // can be absent entirely; it must never remain actionable.
    const button = testButton(tree);
    if (button || failure !== "network") expect(button?.props.disabled).toBe(true);
  });

  it("omits speed controls and the native tier for unrelated providers", async () => {
    const page = fixture({ provider: "anthropic" });
    const tree = await page.mount();
    expect(speedSelect(tree)).toBeUndefined();
    await testModel(tree, "anthropic/gpt-6.1-sol");
    expect(tests(page).at(-1).body).toEqual({ model: "anthropic/gpt-6.1-sol", kind: "llm" });
  });

  it("reloads the next provider's selection without carrying the prior speed", async () => {
    const page = fixture({ settings: { providerServiceTier: { openai: { mode: "ultrafast" }, codex: { mode: "default" } } } });
    let tree = await page.mount();
    expect(speedSelect(tree)).toBeDefined();
    tree = await page.navigate("codex");
    expect(speedSelect(tree).props.value).toBe("default");
    await testModel(tree, codexRoute);
    expect(tests(page).at(-1).body).toEqual({ model: codexRoute, kind: "llm", service_tier: "default" });
  });

  it.each(["success", "http-error", "network-error"])("ignores a pre-save refresh's delayed %s after speed was saved", async (result) => {
    const page = fixture({ settings: { providerServiceTier: { openai: { mode: "default" } } } });
    let tree = await page.mount();
    const refresh = page.hold("GET", "/api/settings");
    page.refresh();
    expect(refresh.used).toBe(true);
    tree = await page.change(speedSelect(tree), "fast");
    expect(page.settings().providerServiceTier.openai.mode).toBe("fast");
    if (result === "http-error") refresh.respond({ error: "Old refresh failed" }, 503);
    else if (result === "network-error") refresh.reject();
    else refresh.release();
    tree = await page.flush();
    expect(speedSelect(tree).props.value).toBe("fast");
    expect(speedSelect(tree).props.disabled).toBe(false);
    expect(nodes(tree).some((node) => node.props.role === "alert")).toBe(false);
    await testModel(tree);
    expect(tests(page).at(-1).body.service_tier).toBe("fast");
  });

  it("ignores a refresh begun during a speed save even when its response arrives afterward", async () => {
    const page = fixture({ settings: { providerServiceTier: { openai: { mode: "default" } } } });
    let tree = await page.mount();
    const save = page.hold("PATCH", "/api/settings");
    const saving = speedSelect(tree).props.onChange({ target: { value: "ultrafast" } });
    await page.flush();
    expect(save.used).toBe(true);
    const refresh = page.hold("GET", "/api/settings");
    page.refresh();
    expect(refresh.used).toBe(true);
    save.release();
    await saving;
    tree = await page.flush();
    expect(speedSelect(tree).props.value).toBe("ultrafast");
    refresh.respond({ providerServiceTier: { openai: { mode: "default" } } });
    tree = await page.flush();
    expect(speedSelect(tree).props.value).toBe("ultrafast");
    expect(speedSelect(tree).props.disabled).toBe(false);
  });

  it("does not apply an older settings refresh after a newer refresh", async () => {
    const page = fixture({ settings: { providerServiceTier: { openai: { mode: "default" } } } });
    await page.mount();
    const older = page.hold("GET", "/api/settings");
    page.refresh();
    expect(older.used).toBe(true);
    page.replaceSettings({ providerServiceTier: { openai: { mode: "fast" } } });
    page.refresh();
    let tree = await page.flush();
    expect(speedSelect(tree).props.value).toBe("fast");
    older.release();
    tree = await page.flush();
    expect(speedSelect(tree).props.value).toBe("fast");
  });

  it("does not hydrate a departed provider when its delayed refresh returns", async () => {
    const page = fixture({ settings: { providerServiceTier: { openai: { mode: "default" }, codex: { mode: "ultrafast" } } } });
    await page.mount();
    const oldProvider = page.hold("GET", "/api/settings");
    page.refresh();
    expect(oldProvider.used).toBe(true);
    let tree = await page.navigate("codex");
    expect(speedSelect(tree).props.value).toBe("ultrafast");
    oldProvider.release();
    tree = await page.flush();
    expect(speedSelect(tree).props.value).toBe("ultrafast");
    expect(speedSelect(tree).props.disabled).toBe(false);
    await testModel(tree, codexRoute);
    expect(tests(page).at(-1).body).toEqual({ model: codexRoute, kind: "llm", service_tier: "ultrafast" });
  });

  it.each(["success", "http-error", "network-error"])("discards a prior tier's delayed test %s", async (result) => {
    const page = fixture({ settings: { providerServiceTier: { openai: { mode: "default" } } } });
    let tree = await page.mount();
    const response = page.hold("POST", "/api/models/test");
    const testing = testModel(tree);
    expect(response.used).toBe(true);
    tree = await page.change(speedSelect(tree), "ultrafast");
    if (result === "http-error") response.respond({ ok: false, error: "Old model test failed" }, 400);
    else if (result === "network-error") response.reject();
    else response.release();
    await testing;
    tree = await page.flush();
    expectModelTest(tree);
    expect(nodes(tree).some((node) => node.props.role === "alert")).toBe(false);
  });

  it("invalidates a model test when speed selection starts, before the save finishes", async () => {
    const page = fixture();
    let tree = await page.mount();
    const response = page.hold("POST", "/api/models/test");
    const testing = testModel(tree);
    expect(response.used).toBe(true);
    const save = page.hold("PATCH", "/api/settings");
    const saving = speedSelect(tree).props.onChange({ target: { value: "ultrafast" } });
    await page.flush();
    expect(save.used).toBe(true);
    response.release();
    await testing;
    tree = await page.flush();
    expectModelTest(tree, { disabled: true });
    save.release();
    await saving;
  });

  it("does not let old test cleanup clear a newer request's loading state", async () => {
    const page = fixture();
    let tree = await page.mount();
    const oldResponse = page.hold("POST", "/api/models/test");
    const oldTest = testModel(tree);
    expect(oldResponse.used).toBe(true);
    tree = await page.change(speedSelect(tree), "ultrafast");
    const newResponse = page.hold("POST", "/api/models/test");
    const newTest = testModel(tree);
    expect(newResponse.used).toBe(true);
    oldResponse.respond({ ok: false, error: "Old failure" }, 400);
    await oldTest;
    tree = await page.flush();
    expectModelTest(tree, { testing: true });
    expect(nodes(tree).some((node) => node.props.role === "alert")).toBe(false);
    newResponse.release();
    await newTest;
    tree = await page.flush();
    expectModelTest(tree, { status: "Model is reachable" });
  });

  it("does not dispatch a retained Test callback for an outdated selection", async () => {
    const page = fixture();
    let tree = await page.mount();
    const oldTest = testButton(tree).props.onClick;
    tree = await page.change(speedSelect(tree), "ultrafast");
    await oldTest();
    expect(tests(page)).toHaveLength(0);
    await testModel(tree);
    expect(tests(page).at(-1).body.service_tier).toBe("ultrafast");
  });

  it("discards pending results when the selected thinking changes", async () => {
    const page = fixture();
    let tree = await page.mount();
    const response = page.hold("POST", "/api/models/test");
    const testing = testModel(tree);
    expect(response.used).toBe(true);
    tree = await page.change(thinkingSelect(tree), "high");
    response.release();
    await testing;
    tree = await page.flush();
    expectModelTest(tree, { route: "openai/gpt-6.1-sol(high)" });
  });

  it.each(["speed", "thinking"])("invalidates pending tests when persisted %s defaults change on refresh", async (setting) => {
    const page = fixture();
    let tree = await page.mount();
    const response = page.hold("POST", "/api/models/test");
    const testing = testModel(tree);
    expect(response.used).toBe(true);
    page.replaceSettings(setting === "speed"
      ? { providerServiceTier: { openai: { mode: "ultrafast" } } }
      : { providerThinking: { openai: { mode: "high" } } });
    page.refresh();
    tree = await page.flush();
    expect(setting === "speed" ? speedSelect(tree).props.value : thinkingSelect(tree).props.value).toBe(setting === "speed" ? "ultrafast" : "high");
    response.respond({ ok: false, error: "Old test result" }, 400);
    await testing;
    tree = await page.flush();
    expectModelTest(tree, { route: setting === "speed" ? openaiRoute : "openai/gpt-6.1-sol(high)" });
    expect(nodes(tree).some((node) => node.props.role === "alert")).toBe(false);
  });

  it("isolates test results and cleanup across provider navigation", async () => {
    const page = fixture();
    const tree = await page.mount();
    const oldResponse = page.hold("POST", "/api/models/test");
    const oldTest = testModel(tree);
    expect(oldResponse.used).toBe(true);
    let nextTree = await page.navigate("codex");
    const newResponse = page.hold("POST", "/api/models/test");
    const newTest = testModel(nextTree, codexRoute);
    expect(newResponse.used).toBe(true);
    oldResponse.respond({ ok: false, error: "Old provider failed" }, 400);
    await oldTest;
    nextTree = await page.flush();
    expectModelTest(nextTree, { route: codexRoute, testing: true });
    expect(nodes(nextTree).some((node) => node.props.role === "alert")).toBe(false);
    newResponse.release();
    await newTest;
    nextTree = await page.flush();
    expectModelTest(nextTree, { route: codexRoute, status: "Model is reachable" });
  });
});

describe.each(["antigravity", "gemini-cli"])("%s risk prompt", provider => {
  const button = tree => nodes(tree).find(n => n.type === "Button" && text(n) === "Add Connection");
  const opened = (tree, type) => nodes(tree).find(n => n.type === type && n.props.isOpen);

  it("explains the server setting without exposing a browser switch", async () => {
    const page = fixture({provider, accounts:[]});
    const tree = await page.mount();
    expect(text(tree)).toContain("Risk of suspension or permanent ban");
    expect(text(tree)).toContain(`KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED=${provider}`);
    expect(button(tree)).toBeUndefined();
    expect(page.requests.filter(x => x.url.includes("/api/oauth/"))).toEqual([
      {method:"GET", url:`/api/oauth/${provider}/risk-status`, body:undefined},
    ]);
  });

  it("requires a new confirmation per login and cancels on navigation", async () => {
    const page = fixture({provider, googleEnabled:true, accounts:[]});
    let tree = await page.mount();
    expect(text(tree)).toContain("Risk of suspension or permanent ban");
    button(tree).props.onClick();
    tree = await page.flush();
    expect(opened(tree,"OAuthModal")).toBeUndefined();
    const prompt = opened(tree,"ConfirmModal");
    expect(prompt.props.message).toContain("permanent ban");
    prompt.props.onClose();
    tree = await page.flush();
    expect(opened(tree,"OAuthModal")).toBeUndefined();
    button(tree).props.onClick();
    tree = await page.flush();
    opened(tree,"ConfirmModal").props.onConfirm();
    tree = await page.flush();
    expect(opened(tree,"OAuthModal").props.provider).toBe(provider);
    opened(tree,"OAuthModal").props.onClose();
    tree = await page.flush();
    button(tree).props.onClick();
    tree = await page.flush();
    expect(opened(tree,"ConfirmModal")).toBeTruthy();
    tree = await page.navigate(provider === "antigravity" ? "gemini-cli" : "antigravity");
    expect(opened(tree,"ConfirmModal")).toBeUndefined();
    expect(opened(tree,"OAuthModal")).toBeUndefined();
    expect(patches(page)).toHaveLength(0);
  });
});
