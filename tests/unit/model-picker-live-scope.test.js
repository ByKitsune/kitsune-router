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
import * as identity from "../../open-sse/providers/identity.js";
import * as capabilities from "../../open-sse/providers/capabilities.js";
import * as reviewed from "../../open-sse/providers/metadata/reviewed.js";
import * as verification from "../../open-sse/providers/metadata/modelsDevCapabilityResolution.js";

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
function picker(connections, catalogs = {}, custom = [], { disabled = {}, nodes = [], kilo = [], combos = [], getCaps = () => null } = {}) {
  const window = new EventTarget();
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
      : url === "/api/provider-nodes" ? { nodes } : url === "/api/models/disabled" ? { disabled } : { combos };
    if (data instanceof Error) throw data;
    if (data instanceof Response) return data;
    return { ok: true, json: async () => await data || { models: [] } };
  });
  const jsx = (type, props) => ({ type, props: props || {} });
  const mod = { exports: {} };
  vm.runInNewContext(code, {
    module: mod, exports: mod.exports, fetch, console, AbortController, window,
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
      if (id === "open-sse/providers/identity.js") return identity;
      if (id === "open-sse/providers/capabilities.js") return capabilities;
      if (id === "open-sse/providers/metadata/reviewed.js") return reviewed;
      if (id === "open-sse/providers/metadata/modelsDevCapabilityResolution.js") return verification;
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
    fetch, onSelect, render, window,
    setConnections(next) { activeProviders = next; return render(); },
    async flush(extra) {
      // The disabled snapshot gates account reads. Render each completed
      // stage, without waiting for intentionally deferred catalog promises.
      await new Promise(setImmediate);
      render(extra);
      await new Promise(setImmediate);
      return render(extra);
    },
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

  it("does not reintroduce live media as chat from aliases or account choices, and resets the search when changing service", async () => {
    const account = { ...connection("one", "openai"), providerSpecificData: { enabledModels: ["opaque"] } };
    const ui = picker([account], { one: { models: [{ id: "opaque", kind: "embedding", name: "Live vectors" }] } });
    const options = { modelAliases: { "Friendly vectors": "openai/opaque" } };
    try {
      ui.render(options);
      const chat = await ui.flush(options);
      expect(nodes(chat).some(node => node.props?.title === "openai/opaque")).toBe(false);
      nodes(chat).find(node => node.type === "input").props.onChange({ target: { value: "nonmatching chat search" } });
      const media = { ...options, kindFilter: "embedding" };
      ui.render(media);
      const vectors = await ui.flush(media);
      expect(nodes(vectors).find(node => node.type === "input").props.value).toBe("");
      button(vectors, "Live vectors").props.onClick();
      expect(ui.onSelect).toHaveBeenCalledWith(expect.objectContaining({ value: "openai/opaque", kind: "embedding" }));
    } finally { ui.close(); }
  });

  it("uses positive live chat input facts in adapters but never borrows a speech model or overrules explicit denials", async () => {
    const ui = picker([connection("one", "openai")], { one: { models: [
      { id: "live", architecture: { input_modalities: ["audio", "text"] } },
      { id: "mix", kind: "stt", caps: { audioInput: true } }, { id: "mix", kind: "llm" },
      { id: "denied", capabilities: { audioInput: true } },
    ] } }, [{ providerAlias: "openai", id: "denied", caps: { audioInput: false } }]);
    const options = { capFilter: "audioInput" };
    try {
      ui.render(options);
      const tree = await ui.flush(options);
      const candidates = nodes(tree).filter(node => node.type === "button").map(node => node.props.title);
      expect(candidates).toContain("openai/live");
      expect(candidates).not.toContain("openai/denied");
      expect(candidates).not.toContain("openai/mix");
    } finally { ui.close(); }
  });

  it("fails closed before account reads when the disabled-model snapshot is malformed and enables retry", async () => {
    const ui = picker([connection("active", "openai")], {}, [], { disabled: { openai: "invalid" } });
    try {
      ui.render();
      const failed = await ui.flush();
      expect(button(failed, "Retry")).toBeDefined();
      expect(ui.fetch.mock.calls.some(([url]) => url.includes("/active/"))).toBe(false);
      expect(button(failed, "GPT")).toBeUndefined();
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
    await ui.flush();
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

  it("waits for every active live source before bulk selection, retaining custom limits and excluding combos, disables and other services", async () => {
    const delayed = Promise.withResolvers();
    const options = { onSelectAll: vi.fn(), onClose: vi.fn(), modelAliases: { old: "zd/my-alias" } };
    const ui = picker([
      connection("active", "zed"), connection("other", "commandcode"), connection("stale", "openai"),
      connection("disabled", "zed", false),
    ], {
      active: delayed.promise,
      other: { models: [{ id: "vendor/new", type: "model", name: "Current route", max_input_tokens: 108000, max_output_tokens: 500000 }] },
    }, [
      { providerAlias: "oc", id: "operator-free", type: "llm", name: "Stored free", caps: { reasoning: true, contextWindow: 64321 } },
      { providerAlias: "zd", id: "blocked", type: "llm" },
      { providerAlias: "commandcode", id: "vendor/new", type: "llm", name: "Local name", caps: { vision: false, contextWindow: 500000 } },
    ], { disabled: { openai: ["*"], zed: ["blocked"] }, combos: [{ name: "manual-combo", models: ["zd/observed"] }] });
    try {
      ui.render(options);
      const partial = await ui.flush(options);
      expect(button(partial, "Add all active models").props.disabled).toBe(true);
      expect(ui.fetch.mock.calls.some(([url]) => url.includes("/stale/") || url.includes("/disabled/"))).toBe(false);
      delayed.resolve({ models: [{ id: "observed", name: "Zed live", architecture: { input_modalities: ["image"] }, context_length: 900000 },
        { id: "voice", type: "stt" }, { id: "blocked" }] });
      const complete = await ui.flush(options);
      expect(button(complete, "Add all active models").props.disabled).toBe(false);
      button(complete, "Add all active models").props.onClick();
      expect(options.onClose).toHaveBeenCalledOnce();
      const [rows] = options.onSelectAll.mock.calls[0];
      expect(rows).toContainEqual(expect.objectContaining({ providerId: "opencode", value: "oc/operator-free",
        caps: expect.objectContaining({ contextWindow: 64321, reasoning: true }) }));
      expect(rows).toContainEqual(expect.objectContaining({ providerId: "zed", value: "zd/my-alias" }));
      expect(rows).toContainEqual(expect.objectContaining({ providerId: "zed", value: "zd/observed",
        caps: expect.objectContaining({ vision: true, contextWindow: 900000 }) }));
      const choice = rows.find(row => row.value === "cmc/vendor/new");
      expect(choice).toMatchObject({ providerId: "commandcode", name: "Local name",
        caps: { vision: false, contextWindow: 500000, maxInput: 108000, maxOutput: 200000 } });
      expect(rows.map(row => row.value)).not.toContain("manual-combo");
      expect(rows.some(row => row.providerId === "openai" || ["zd/blocked", "zd/voice"].includes(row.value))).toBe(false);
      button(complete, "Local name").props.onClick();
      expect(ui.onSelect).toHaveBeenCalledWith(choice);
      button(complete, "manual-combo").props.onClick();
      expect(ui.onSelect).toHaveBeenLastCalledWith({ id: "manual-combo", value: "manual-combo", name: "manual-combo" });
      expect(button(ui.render(), "Add all active models")).toBeUndefined();
    } finally { delayed.resolve({ models: [] }); ui.close(); }
  });

  it("only batches matching models, never stale or refused account catalogs", async () => {
    const delayed = Promise.withResolvers();
    const options = { onSelectAll: vi.fn(), onClose: vi.fn() };
    const ui = picker([connection("first", "zed"), connection("denied", "openai"), connection("good", "commandcode")], {
      first: delayed.promise,
      denied: Response.json({ error: "Unavailable" }, { status: 403, headers: { "x-should-retry": "false" } }),
      good: { models: [{ id: "vendor/first", name: "Fixture one" }, { id: "vendor/second", name: "Fixture two" }] },
      swapped: { connectionId: "other", models: [{ id: "vendor/stale", name: "Wrong account" }] },
    }, [{ providerAlias: "openai", id: "refused", name: "Refused", type: "llm" }]);
    try {
      ui.render(options);
      expect(button(await ui.flush(options), "Refused")).toBeUndefined();
      ui.setConnections([connection("swapped", "zed"), connection("good", "commandcode")]);
      delayed.resolve({ models: [{ id: "vendor/stale", name: "Wrong account" }] });
      const tree = await ui.flush(options);
      expect(button(tree, "Wrong account")).toBeUndefined();
      const search = nodes(tree).find(node => node.type === "input");
      search.props.onChange({ target: { value: "commandcode/vendor/second" } });
      const matching = button(ui.render(options), "Add matching models");
      expect(matching.props.disabled).toBe(false);
      matching.props.onClick();
      expect(options.onSelectAll).toHaveBeenCalledWith([expect.objectContaining({ value: "cmc/vendor/second" })]);
      expect(options.onClose).toHaveBeenCalledOnce();
    } finally { delayed.resolve({ models: [] }); ui.close(); }
  });

  it("refreshes registered compatible routes without stale rows or duplicate prefixes, and treats a native object discriminator as untyped", async () => {
    const node = { id: "openai-compatible-chat-team", prefix: "team", apiType: "chat" };
    const registrations = [{ providerAlias: node.id, id: "opaque", type: "embedding", name: "Vector only" }];
    const account = { ...connection("saved", node.id), providerSpecificData: { enabledModels: ["team/native", "opaque"] } };
    const ui = picker([account], { saved: { models: [{ id: "opaque", type: "model", name: "Live vector" }] } }, registrations, { nodes: [node] });
    try {
      ui.render();
      const tree = await ui.flush();
      expect(button(tree, "Live vector")).toBeUndefined();
      registrations.push({ providerAlias: node.id, id: "team/native", type: "imageToText", name: "Literal vision", caps: { maxInput: 12345 } });
      ui.window.dispatchEvent(new Event("customModelChanged"));
      expect(button(ui.render(), "native")).toBeUndefined();
      const current = await ui.flush();
      button(current, "Literal vision").props.onClick();
      expect(ui.onSelect).toHaveBeenCalledWith(expect.objectContaining({ value: "team/team/native", providerId: node.id,
        caps: expect.objectContaining({ vision: true, maxInput: 12345 }) }));
      expect(nodes(current).some(node => node.props?.title === "team/native")).toBe(false);
    } finally { ui.close(); }
  });

  it("preserves scope and prefers a higher priority account over a faster response for the same model", async () => {
    const priority = Promise.withResolvers();
    const first = { ...connection("first", "commandcode"), providerSpecificData: { enabledModels: ["vendor/choice"] } };
    const ui = picker([first, connection("second", "commandcode")], {
      first: priority.promise, second: { models: [{ id: "vendor/choice", name: "Fast", max_input_tokens: 40000 }] },
    });
    try {
      ui.render();
      expect(button(await ui.flush(), "Fast")).toBeDefined();
      priority.resolve({ models: [{ id: "vendor/choice", name: "Priority", max_input_tokens: 30000 }, { id: "vendor/unselected", name: "Not selected" }] });
      const tree = await ui.flush();
      expect(button(tree, "Not selected")).toBeUndefined();
      button(tree, "Priority").props.onClick();
      expect(ui.onSelect).toHaveBeenCalledWith(expect.objectContaining({ value: "cmc/vendor/choice", caps: expect.objectContaining({ maxInput: 30000 }) }));
    } finally { priority.resolve({ models: [] }); ui.close(); }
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
