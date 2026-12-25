import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import * as providers from "../../src/shared/constants/providers.js";
import * as models from "../../src/shared/constants/models.js";
import * as filtering from "../../src/shared/utils/modelPickerFilter.js";
import * as customPolicies from "../../src/shared/utils/providerCustomModels.js";
import * as disabledPolicies from "../../src/shared/utils/disabledModels.js";
import * as enabledPolicies from "../../src/shared/utils/enabledModels.js";
import * as quotaPolicies from "../../src/shared/utils/quotaCaps.js";

const require = createRequire(import.meta.url);
const babel = require("next/dist/compiled/babel/core");
const filename = fileURLToPath(new URL("../../src/shared/components/ModelSelectModal.js", import.meta.url));
const code = babel.transformSync(readFileSync(filename, "utf8"), {
  filename, babelrc: false, configFile: false,
  presets: [[require("next/dist/compiled/babel/preset-react"), { runtime: "automatic" }]],
  plugins: [require("next/dist/compiled/babel/plugin-transform-modules-commonjs")],
}).code;

// Exercise the real picker and its effects. Only host rendering/capability
// fetching is replaced; provider identity, model kinds and filtering are real.
function picker(connections, catalogs = {}, custom = [], { disabled = {}, nodes = [], kilo = [], getCaps = () => null } = {}) {
  const slots = [], effects = [], cleanups = new Map();
  let cursor = 0, activeProviders = connections;
  const hooks = {
    useState(initial) {
      const slot = cursor++;
      if (!(slot in slots)) slots[slot] = typeof initial === "function" ? initial() : initial;
      return [slots[slot], value => { slots[slot] = typeof value === "function" ? value(slots[slot]) : value; }];
    },
    useMemo(factory, deps) {
      const slot = cursor++;
      if (!slots[slot] || deps.some((dep, index) => !Object.is(dep, slots[slot].deps[index]))) slots[slot] = { deps, value: factory() };
      return slots[slot].value;
    },
    useCallback(callback, deps) { return hooks.useMemo(() => callback, deps); },
    useEffect(effect, deps) {
      const slot = cursor++;
      if (!slots[slot] || deps.some((dep, index) => !Object.is(dep, slots[slot][index]))) {
        slots[slot] = deps;
        effects.push(() => { cleanups.get(slot)?.(); cleanups.set(slot, effect()); });
      }
    },
  };
  const fetch = vi.fn(async (url) => {
    const match = url.match(/^\/api\/providers\/([^/]+)\/models$/);
    const data = url === "/api/providers/kilo/free-models" ? { models: kilo } : match ? catalogs[match[1]] : url === "/api/models/custom" ? { models: custom }
      : url === "/api/provider-nodes" ? { nodes } : url === "/api/models/disabled" ? { disabled } : { combos: [] };
    if (data instanceof Error) throw data;
    return { ok: true, json: async () => await data || { models: [] } };
  });
  const jsx = (type, props) => ({ type, props: props || {} });
  const mod = { exports: {} };
  vm.runInNewContext(code, {
    module: mod, exports: mod.exports, fetch, console, AbortController,
    require(id) {
      if (id === "react") return hooks;
      if (id === "react/jsx-runtime") return { jsx, jsxs: jsx };
      if (id === "@/shared/constants/providers") return providers;
      if (id === "@/shared/constants/models") return models;
      if (id === "@/shared/utils/modelPickerFilter") return filtering;
      if (id === "@/shared/utils/providerCustomModels") return customPolicies;
      if (id === "@/shared/utils/disabledModels") return disabledPolicies;
      if (id === "@/shared/utils/enabledModels") return enabledPolicies;
      if (id === "@/shared/utils/quotaCaps") return quotaPolicies;
      if (id === "@/shared/hooks/useModelCaps") return { useModelCaps: () => ({ getCaps }) };
      if (["./Modal", "./ProviderIcon", "./CapacityBadges", "./ModelLifecycleBadge"].includes(id)) return { __esModule: true, default: id };
      return require(id);
    },
  }, { filename });
  const onSelect = vi.fn();
  function render(extra = {}) {
    cursor = 0;
    const tree = mod.exports.default({ isOpen: true, activeProviders, onClose() {}, onSelect, ...extra });
    effects.splice(0).forEach(effect => effect());
    return tree;
  }
  return {
    fetch, onSelect, render,
    setConnections(next) { activeProviders = next; return render(); },
    async flush(extra) { await new Promise(setImmediate); return render(extra); },
    close() { for (const cleanup of cleanups.values()) cleanup?.(); },
  };
}

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== "object") return [];
  return [tree, ...nodes(tree.props?.children)];
}
function text(tree) {
  if (Array.isArray(tree)) return tree.map(text).join("");
  if (tree == null || typeof tree === "boolean") return "";
  return typeof tree === "object" ? text(tree.props?.children) : String(tree);
}
const button = (tree, name) => nodes(tree).find(node => node.type === "button" && text(node).includes(name));
const connection = (id, provider, isActive = true) => ({ id, provider, isActive });

describe("model picker live catalogs use enabled connection scope", () => {
  it("preserves a selected retired route in the picker status without offering it as a new choice", async () => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-14T00:00:00Z"));
    const ui = picker([connection("native", "openai")], { native: { models: [{ id: "gpt-5", name: "Retired fixture" }, { id: "fixture-current", name: "Current fixture" }] } });
    try {
      ui.render({ selectedModel: "openai/gpt-5" });
      const tree = await ui.flush({ selectedModel: "openai/gpt-5" });
      expect(button(tree, "Retired fixture")).toBeUndefined();
      expect(button(tree, "Current fixture")).toBeDefined();
      const badge = nodes(tree).find(node => node.type === "./ModelLifecycleBadge");
      expect(badge?.props).toMatchObject({ route: "openai/gpt-5", showRoute: true });
    } finally {
      ui.close();
      clock.mockRestore();
    }
  });

  it("offers the no-auth SearXNG provider in Web Search without a stored account", async () => {
    const ui = picker([]);
    const options = { kindFilter: "webSearch" };
    try {
      ui.render(options);
      const tree = await ui.flush(options);
      const search = button(tree, "SearXNG");
      expect(search).toBeDefined();
      search.props.onClick();
      expect(ui.onSelect).toHaveBeenCalledWith(expect.objectContaining({ value: "searxng" }));
      expect(button(tree, "Brave Search")).toBeUndefined();
      expect(ui.fetch.mock.calls.map(([url]) => url).filter(url => url.startsWith("/api/providers/"))).toEqual([]);
    } finally { ui.close(); }
  });

  it.each([null, "image", "webFetch"])("keeps SearXNG out of a different service picker (%s)", async kindFilter => {
    const ui = picker([]);
    const options = { kindFilter };
    try {
      ui.render(options);
      expect(button(await ui.flush(options), "SearXNG")).toBeUndefined();
    } finally { ui.close(); }
  });

  it("retains an explicit no-auth provider pause until one of its connections is enabled", async () => {
    const ui = picker([connection("paused", "searxng", false)]);
    const options = { kindFilter: "webSearch" };
    try {
      ui.render(options);
      expect(button(await ui.flush(options), "SearXNG")).toBeUndefined();
      ui.setConnections([connection("paused", "searxng", false), connection("enabled", "searxng")]);
      expect(button(await ui.flush(options), "SearXNG")).toBeDefined();
    } finally { ui.close(); }
  });

  it("keeps hidden no-auth providers out of the picker after enumerating all categories", async () => {
    const ui = picker([]);
    try {
      ui.render();
      const tree = await ui.flush();
      expect(button(tree, "MiMo Code Free")).toBeUndefined();
    } finally { ui.close(); }
  });

  it("preserves an explicit custom declaration that shares a deprecated built-in ID", async () => {
    const ui = picker([connection("enabled", "gemini")], {
      enabled: { models: [{ id: "gemini-2.5-pro", name: "Deprecated upstream suggestion" }] },
    }, [{ providerAlias: "gemini", id: "gemini-2.5-pro", name: "Operator retained Gemini" }]);
    try {
      ui.render();
      const tree = await ui.flush();
      expect(button(tree, "Deprecated upstream suggestion")).toBeUndefined();
      const custom = button(tree, "Operator retained Gemini");
      expect(custom).toBeDefined();
      custom.props.onClick();
      expect(ui.onSelect).toHaveBeenCalledWith(expect.objectContaining({ value: "gemini/gemini-2.5-pro", isCustom: true }));
    } finally { ui.close(); }
  });

  it("preserves an operator's same-ID alias for a deprecated built-in", async () => {
    const ui = picker([connection("enabled", "gemini")]);
    const options = { modelAliases: { "gemini-2.5-pro": "gemini/gemini-2.5-pro" } };
    try {
      ui.render(options);
      const tree = await ui.flush(options);
      const custom = button(tree, "gemini-2.5-pro");
      expect(custom).toBeDefined();
      custom.props.onClick();
      expect(ui.onSelect).toHaveBeenCalledWith(expect.objectContaining({ value: "gemini/gemini-2.5-pro", isCustom: true }));
    } finally { ui.close(); }
  });

  it("retains an explicit live custom marker when a retired identity is deliberately enabled", async () => {
    const ui = picker([connection("enabled", "gemini")], {
      enabled: { models: [{ id: "gemini-2.5-pro", name: "Explicit account model", isCustom: true }] },
    });
    try {
      ui.render();
      const tree = await ui.flush();
      const custom = button(tree, "Explicit account model");
      expect(custom).toBeDefined();
      custom.props.onClick();
      expect(ui.onSelect).toHaveBeenCalledWith(expect.objectContaining({ value: "gemini/gemini-2.5-pro", isCustom: true }));
    } finally { ui.close(); }
  });

  it("hides a deprecated live or built-in suggestion without an explicit custom declaration", async () => {
    const ui = picker([connection("enabled", "gemini")], {
      enabled: { models: [{ id: "gemini-2.5-pro", name: "Deprecated upstream suggestion" }] },
    });
    try {
      ui.render();
      const tree = await ui.flush();
      expect(button(tree, "Deprecated upstream suggestion")).toBeUndefined();
      expect(nodes(tree).filter(node => node.type === "button").map(text).join("\n")).not.toContain("gemini-2.5-pro");
    } finally { ui.close(); }
  });

  it.each(["stt", "embedding", "image", "tts", "imageToText"])("selects the declared %s model independent of a same-ID chat record", async kind => {
    const id = "vendor/shared";
    const ui = picker([connection("primary", "openai")], {
      primary: { models: [{ id, name: "Live chat", kind: "llm" }] },
    }, [
      { id, providerAlias: "openai", name: "Operator chat", type: "llm" },
      { id, providerAlias: "openai", name: "Typed service", type: kind },
    ]);
    const options = { kindFilter: kind, modelAliases: { [id]: `openai/${id}` } };
    try {
      ui.render(options);
      const tree = await ui.flush(options);
      expect(button(tree, "Live chat")).toBeUndefined();
      expect(button(tree, "Operator chat")).toBeUndefined();
      button(tree, "Typed service").props.onClick();
      expect(ui.onSelect).toHaveBeenCalledWith(expect.objectContaining({ value: `openai/${id}`, kind }));
    } finally { ui.close(); }
  });

  it("offers only audio-capable chat routes in the adapter, not a sibling, transcription service or Messages-only node", async () => {
    const nodes = ["one", "two", "responses"].map(prefix => ({
      id: `openai-compatible-chat-${prefix}`, prefix, name: prefix, apiType: prefix === "responses" ? "responses" : "chat",
    }));
    const accounts = nodes.map(node => connection(node.prefix, node.id));
    const registrations = nodes.map((node, index) => ({
      providerAlias: node.id, id: "shared", type: "llm", name: `Voice ${node.name}`, caps: { audioInput: index !== 1 },
    }));
    const ui = picker([...accounts, connection("groq", "groq")], {}, [
      ...registrations, { providerAlias: "groq", id: "speech-only", name: "Speech only", type: "stt", caps: { audioInput: true } },
    ], { nodes, getCaps: key => key.endsWith("/shared") ? { audioInput: true } : null });
    const options = { capFilter: "audioInput", closeOnSelect: false };
    try {
      ui.render(options);
      const tree = await ui.flush(options);
      for (const name of ["Voice two", "Voice responses", "Speech only", "Whisper Large"]) expect(button(tree, name)).toBeUndefined();
      button(tree, "Voice one").props.onClick();
      expect(ui.onSelect).toHaveBeenCalledWith(expect.objectContaining({ value: "one/shared", kind: "llm" }));
      const onDeselect = vi.fn();
      const after = ui.render({ ...options, addedModelValues: ["one/shared"], onDeselect });
      button(after, "Voice one").props.onClick();
      expect(onDeselect).toHaveBeenCalledWith(expect.objectContaining({ value: "one/shared" }));
    } finally { ui.close(); }
  });

  it("does not resurrect a denied vision capability from an image-to-text sibling or live catalog", async () => {
    const id = "fixture-vision";
    const ui = picker([connection("native", "openai")], { native: { models: [{ id, name: "Observed fixture" }] } }, [
      { providerAlias: "openai", id, type: "imageToText", name: "Vision fixture" },
      { providerAlias: "openai", id, type: "llm", name: "Chat fixture", caps: { vision: false } },
      { providerAlias: "openai", id: "fixture-other", type: "imageToText", name: "Negative fixture", caps: { vision: false } },
    ], { getCaps: () => ({ vision: true }) });
    try {
      const options = { capFilter: "vision" };
      ui.render(options);
      const tree = await ui.flush(options);
      expect(button(tree, "Vision fixture")).toBeUndefined();
      expect(button(tree, "Chat fixture")).toBeUndefined();
      expect(button(tree, "Observed fixture")).toBeUndefined();
      expect(button(tree, "Negative fixture")).toBeUndefined();
    } finally { ui.close(); }
  });

  it("offers the same dynamically discovered free Kilo routes as the provider detail view", async () => {
    const ui = picker([connection("paid", "kilocode")], { paid: { models: [{ id: "vendor/native", name: "Native fixture" }] } }, [],
      { kilo: [{ id: "vendor/new-free", name: "Free Kilo fixture" }] });
    try {
      ui.render();
      const tree = await ui.flush();
      expect(button(tree, "Native fixture")).toBeDefined();
      button(tree, "Free Kilo fixture").props.onClick();
      expect(ui.onSelect).toHaveBeenCalledWith(expect.objectContaining({ value: `${providers.getProviderAlias("kilocode")}/vendor/new-free` }));
    } finally { ui.close(); }
  });

  it("keeps custom embedding nodes out of Chat, using their safe public prefix for embeddings", async () => {
    const node = { id: "custom-embedding-fixture", prefix: "vectors", name: "Local vectors" };
    const ui = picker([connection("credential", node.id)], {}, [
      { providerAlias: node.id, id: "opaque", type: "embedding", name: "Vector fixture" },
    ], { nodes: [node] });
    try {
      ui.render();
      expect(button(await ui.flush(), "Vector fixture")).toBeUndefined();
      const options = { kindFilter: "embedding" };
      ui.render(options);
      button(await ui.flush(options), "Vector fixture").props.onClick();
      expect(ui.onSelect).toHaveBeenCalledWith(expect.objectContaining({ value: "vectors/opaque" }));
    } finally { ui.close(); }
  });

  it("filters disabled routes by canonical IDs, legacy alias, wildcard and compatible display prefix", async () => {
    const node = { id: "openai-compatible-chat-legacy", prefix: "legacy", name: "Private endpoint" };
    const ui = picker([connection("a", node.id), connection("b", "commandcode"), connection("c", "openai")], {}, [
      { providerAlias: node.id, id: "node-hidden", type: "llm", name: "Private disabled" },
      { providerAlias: "commandcode", id: "nested/blocked", type: "llm", name: "Canonical disabled" },
      { providerAlias: "openai", id: "blocked", type: "llm", name: "Wildcard disabled" },
    ], { nodes: [node], disabled: { legacy: ["node-hidden"], cmc: ["nested/blocked"], openai: ["*"] } });
    try {
      ui.render();
      const tree = await ui.flush();
      for (const name of ["Private disabled", "Wildcard disabled", "Canonical disabled"]) expect(button(tree, name)).toBeUndefined();
      expect(button(tree, "DeepSeek V4 Pro")).toBeDefined();
    } finally { ui.close(); }
  });

  it("uses active account selections without inventing a new catalog entry or overriding restricted Codex accounts", async () => {
    const selected = (id, provider, enabledModels) => ({ ...connection(id, provider), providerSpecificData: { enabledModels } });
    const ui = picker([
      selected("one", "codex", ["cx/operator-selected"]),
      selected("two", "codex", ["second-selection"]),
      selected("third", "commandcode", ["cmc/vendor/account-only"]),
      { ...connection("denied", "codex"), testStatus: "restricted" },
      { ...connection("paused", "codex"), pausedUntil: "2099-12-31T00:00:00Z" },
    ], { one: { models: [{ id: "not-selected", name: "Unselected live route" }] } });
    try {
      ui.render();
      const tree = await ui.flush();
      expect(button(tree, "Unselected live route")).toBeUndefined();
      expect(button(tree, "operator-selected")).toBeDefined();
      expect(button(tree, "second-selection")).toBeDefined();
      button(tree, "vendor/account-only").props.onClick();
      expect(ui.onSelect).toHaveBeenCalledWith(expect.objectContaining({ value: "cmc/vendor/account-only" }));
      expect(ui.fetch.mock.calls.some(([url]) => url.includes("/denied/"))).toBe(false);
      expect(ui.fetch.mock.calls.some(([url]) => url.includes("/paused/"))).toBe(false);
    } finally { ui.close(); }
  });

  it("cancels pending discovery on close and does not start queued account probes", async () => {
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    const accounts = Array.from({ length: 14 }, (_, index) => connection(String(index), "cursor"));
    const ui = picker(accounts, Object.fromEntries(accounts.map(({ id }) => [id, pending])));
    ui.render();
    const reads = () => ui.fetch.mock.calls.filter(([url]) => url.startsWith("/api/providers/"));
    const active = reads();
    ui.close();
    release({ models: [{ id: "abandoned", name: "Abandoned" }] });
    await new Promise(setImmediate);
    expect(active.length).toBeGreaterThan(0);
    expect(active.length).toBeLessThan(accounts.length);
    expect(active.every(([, options]) => options.signal.aborted)).toBe(true);
    expect(reads()).toHaveLength(active.length);
  });

  it("offers authenticated passthrough models without requiring a manual alias", async () => {
    const ui = picker([connection("enabled", "bykitsune"), connection("disabled", "bykitsune", false)], {
      enabled: { models: [{ id: "synthetic-live-model", name: "Observed model" }] },
      disabled: { models: [{ id: "synthetic-disabled-model", name: "Disabled-only model" }] },
    });
    try {
      ui.render();
      const tree = await ui.flush();
      expect(button(tree, "Observed model")).toBeDefined();
      expect(button(tree, "Disabled-only model")).toBeUndefined();
      expect(ui.fetch.mock.calls.map(([url]) => url)).not.toContain("/api/providers/disabled/models");
      button(tree, "Observed model").props.onClick();
      expect(ui.onSelect).toHaveBeenCalledWith(expect.objectContaining({ value: "bykitsune/synthetic-live-model" }));
    } finally { ui.close(); }
  });

  it("does not fetch or merge disabled Cursor account models", async () => {
    const ui = picker([connection("disabled", "cursor", false), connection("enabled", "cursor")], {
      enabled: { models: [{ id: "synthetic-enabled-cursor", name: "Enabled Cursor model" }] },
      disabled: { models: [{ id: "synthetic-disabled-cursor", name: "Disabled Cursor model" }] },
    });
    try {
      ui.render();
      const tree = await ui.flush();
      expect(button(tree, "Enabled Cursor model")).toBeDefined();
      expect(button(tree, "Disabled Cursor model")).toBeUndefined();
      expect(ui.fetch.mock.calls.map(([url]) => url)).not.toContain("/api/providers/disabled/models");
    } finally { ui.close(); }
  });

  it("drops stale live models immediately when the enabled account scope changes", async () => {
    let resolveNext;
    const next = new Promise(resolve => { resolveNext = resolve; });
    const ui = picker([connection("first", "nvidia")], {
      first: { models: [{ id: "synthetic-old-model", name: "Old account only" }] }, next,
    });
    try {
      ui.render();
      expect(button(await ui.flush(), "Old account only")).toBeDefined();
      expect(button(ui.setConnections([connection("first", "nvidia", false), connection("next", "nvidia")]), "Old account only")).toBeUndefined();
      resolveNext({ models: [{ id: "synthetic-new-model", name: "New account only" }] });
      const tree = await ui.flush();
      expect(button(tree, "New account only")).toBeDefined();
      expect(button(tree, "Old account only")).toBeUndefined();
    } finally { resolveNext({ models: [] }); ui.close(); }
  });

  it("uses the enabled compatible connection's prefix for a selected model", async () => {
    const provider = "openai-compatible-synthetic";
    const ui = picker([
      { ...connection("disabled", provider, false), providerSpecificData: { prefix: "disabled-prefix" } },
      { ...connection("enabled", provider), providerSpecificData: { prefix: "enabled-prefix" } },
    ]);
    const options = { modelAliases: { "Synthetic alias": "enabled-prefix/synthetic-model" } };
    try {
      ui.render(options);
      const tree = await ui.flush(options);
      expect(button(tree, "Synthetic alias")).toBeDefined();
      button(tree, "Synthetic alias").props.onClick();
      expect(ui.onSelect).toHaveBeenCalledWith(expect.objectContaining({ value: "enabled-prefix/synthetic-model" }));
    } finally { ui.close(); }
  });

  it("retains a successful Cursor catalog when another enabled account fails discovery", async () => {
    const ui = picker([connection("failed", "cursor"), connection("enabled", "cursor")], {
      failed: new Error("Synthetic catalog unavailable"),
      enabled: { models: [{ id: "synthetic-enabled-cursor", name: "Available account model" }] },
    });
    try {
      ui.render();
      expect(button(await ui.flush(), "Available account model")).toBeDefined();
    } finally { ui.close(); }
  });

  it("preserves a registered name and filters discovered media out of the chat picker", async () => {
    const ui = picker([connection("enabled", "bykitsune")], {
      enabled: { models: [
        { id: "synthetic-overlap", name: "Observed duplicate" },
        { id: "synthetic-image", name: "Image model", kind: "image" },
      ] },
    }, [{ providerAlias: "bykitsune", id: "synthetic-overlap", name: "Operator chosen name" }]);
    try {
      ui.render();
      const tree = await ui.flush();
      expect(button(tree, "Operator chosen name")).toBeDefined();
      expect(button(tree, "Observed duplicate")).toBeUndefined();
      expect(button(tree, "Image model")).toBeUndefined();
      button(tree, "Operator chosen name").props.onClick();
      expect(ui.onSelect).toHaveBeenCalledWith(expect.objectContaining({ value: "bykitsune/synthetic-overlap", isCustom: true }));
    } finally { ui.close(); }
  });

  it("offers discovered typed models only in their matching passthrough media picker", async () => {
    const ui = picker([connection("enabled", "openrouter")], {
      enabled: { models: [
        { id: "synthetic-image", name: "Observed image", kind: "image" },
        { id: "synthetic-chat", name: "Observed chat", kind: "llm" },
      ] },
    });
    const options = { kindFilter: "image" };
    try {
      ui.render(options);
      const tree = await ui.flush(options);
      expect(button(tree, "Observed image")).toBeDefined();
      expect(button(tree, "Observed chat")).toBeUndefined();
    } finally { ui.close(); }
  });
});
