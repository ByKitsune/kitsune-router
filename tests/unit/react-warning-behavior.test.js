import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { buildCodewhaleProfile } from "@/shared/utils/codewhaleConfig.js";

// Exercise actual component render/event code with deterministic hook storage.
// External UI widgets and network effects are seams; React hydration is also
// verified separately in a real browser.
const require = createRequire(import.meta.url);
const babel = require("next/dist/compiled/babel/core");
const prefix = "../../src/app/(dashboard)/dashboard/cli-tools/components/";
const codexConfig = require("../../src/app/(dashboard)/dashboard/cli-tools/components/codexConfig.js");

function compile(relative) {
  const filename = fileURLToPath(new URL(relative, import.meta.url));
  const code = babel.transformSync(readFileSync(filename, "utf8"), {
    filename, babelrc: false, configFile: false,
    presets: [[require("next/dist/compiled/babel/preset-react"), { runtime: "automatic" }]],
    plugins: [require("next/dist/compiled/babel/plugin-transform-modules-commonjs")],
  }).code;
  return new vm.Script(code, { filename });
}

const localSettingsHook = compile(prefix + "useLocalClientSettings.js");

function fixture(relative) {
  const state = [];
  let cursor = 0;
  let dirty = false;
  const hooks = {
    useState(initial) {
      const slot = cursor++;
      if (!(slot in state)) state[slot] = typeof initial === "function" ? initial() : initial;
      return [state[slot], (next) => {
        const value = typeof next === "function" ? next(state[slot]) : next;
        if (!Object.is(state[slot], value)) { state[slot] = value; dirty = true; }
      }];
    },
    useRef(initial) { const slot = cursor++; if (!(slot in state)) state[slot] = { current: initial }; return state[slot]; },
    useEffect() {},
    useCallback(callback) { return callback; },
    useMemo(create) { return create(); },
    useSyncExternalStore(_subscribe, _client, server) { return server(); },
  };
  const jsx = (type, props) => ({ type, props: props || {} });
  const ui = Object.fromEntries(["Card", "Button", "ModelSelectModal", "ManualConfigModal", "Tooltip", "Modal", "Input"].map((name) => [name, name]));
  const fixtureModule = { exports: {} };
  const sandbox = {
    module: fixtureModule, exports: fixtureModule.exports, process: { env: {} }, URL, console,
    require(id) {
      if (id === "react") return hooks;
      if (id === "react/jsx-runtime") return { jsx, jsxs: jsx, Fragment: "Fragment" };
      if (id === "@/shared/components") return ui;
      if (id === "next/image") return { __esModule: true, default: "Image" };
      if (id === "./codexConfig") return codexConfig;
      if (id === "@/shared/utils/codewhaleConfig.js") return { buildCodewhaleProfile };

      if (id === "@/lib/cliTools/keySyntax.js") return require("../../src/lib/cliTools/keySyntax.js");
      if (id === "open-sse/config/googleOAuth.js") return require("../../open-sse/config/googleOAuth.js");
      if (id === "open-sse/utils/providerNodeUrl.js") return require("../../open-sse/utils/providerNodeUrl.js");
      if (["./BaseUrlSelect", "./ApiKeySelect"].includes(id)) return { __esModule: true, default: id.slice(2) };
      if (id === "./cliEndpointMatch") return { matchKnownEndpoint: () => null };
      if (id === "./cliEndpointPresets") return { rememberEndpoint() {} };
      if (id === "./useLocalClientSettings.js") {
        const hookModule = { exports: {} };
        localSettingsHook.runInNewContext({ ...sandbox, module: hookModule, exports: hookModule.exports });
        return hookModule.exports;
      }
      if (id === "open-sse/utils/modelMarkers.js") return { stripModelContextMarker: (value) => ({ model: value.replace(/\[1m\]/g, "") }) };
      if (id === "@/shared/hooks/useCopyToClipboard") return { useCopyToClipboard: () => ({ copied: false, copy() {} }) };
      if (id === "prop-types") return require(id);
      throw new Error(`Unexpected fixture import ${id}`);
    },
  };
  compile(relative).runInNewContext(sandbox);
  const component = fixtureModule.exports.default;
  return {
    render(props) {
      let tree;
      for (let attempt = 0; attempt < 15; attempt++) {
        dirty = false; cursor = 0; tree = component(props);
        if (!dirty) return tree;
      }
      throw new Error("Render state adjustment did not converge");
    },
  };
}

function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes);
  if (!tree || typeof tree !== "object") return [];
  return [tree, ...nodes(tree.props?.children)];
}
function widget(tree, type) { return nodes(tree).find((node) => node.type === type); }
function inputs(tree) { return nodes(tree).filter((node) => node.type === "input"); }
const tool = { name: "fixture", defaultModels: [{ alias: "main", envKey: "ANTHROPIC_MODEL", defaultValue: "fixture/model" }] };
const baseProps = { tool, isExpanded: true, onToggle() {}, baseUrl: "http://127.0.0.1:20128", apiKeys: [], activeProviders: [], modelMappings: {}, hasActiveProviders: true, onModelMappingChange() {} };

function config(model, token = "fixture-key") {
  return `model = "${model}"\nmodel_provider = "kitsunerouter"\n[model_providers.kitsunerouter]\nbase_url = "http://127.0.0.1:20128/v1"\n[model_providers.kitsunerouter.http_headers]\nAuthorization = "Bearer ${token}"\n[agents]\ndefault_subagent_model = "fixture/subagent"\n`;
}

describe("React warning cleanup behavior", () => {
  it("renders saved Codex config on first render without effect-state mirroring", () => {
    const card = fixture(prefix + "CodexToolCard.js");
    const tree = card.render({ ...baseProps, initialStatus: { installed: true, config: config("fixture/saved") } });
    expect(inputs(tree).some((input) => input.props.value === "fixture/saved")).toBe(true);
    expect(widget(tree, "ApiKeySelect").props.value).toBe("");
  });

  it("keeps a saved credential selected until the operator chooses to change it", () => {
    const card = fixture(prefix + "CodexToolCard.js");
    const props = { ...baseProps, apiKeys: [{ key: "other-gateway-key" }],
      initialStatus: { installed: true, hasSavedCredential: true, config: config("fixture/saved").split("[model_providers.kitsunerouter.http_headers]")[0] } };
    let tree = card.render(props);
    expect(widget(tree, "ApiKeySelect")).toBeUndefined();
    const change = nodes(tree).find((node) => node.type === "button" && node.props.children === "Change saved credential");
    change.props.onClick();
    tree = card.render(props);
    expect(widget(tree, "ApiKeySelect").props.value).toBe("");
  });

  it("preserves Codex drafts across unrelated props/key-list updates and accepts new config", () => {
    const card = fixture(prefix + "CodexToolCard.js");
    let props = { ...baseProps, initialStatus: { installed: true, config: config("fixture/saved") } };
    let tree = card.render(props);
    const model = inputs(tree).find((input) => input.props.value === "fixture/saved");
    model.props.onChange({ target: { value: "fixture/draft" } });
    widget(tree, "ApiKeySelect").props.onChange("fixture-custom-key");
    tree = card.render({ ...props, apiKeys: [{ key: "fixture-new-key" }] });
    expect(inputs(tree).some((input) => input.props.value === "fixture/draft")).toBe(true);
    expect(widget(tree, "ApiKeySelect").props.value).toBe("fixture-custom-key");
    props = { ...props, initialStatus: { installed: true, config: config("fixture/refreshed", "fixture-refreshed-key") } };
    tree = card.render(props);
    expect(inputs(tree).some((input) => input.props.value === "fixture/refreshed")).toBe(true);
    expect(widget(tree, "ApiKeySelect").props.value).toBe("");
  });

  it("leaves the key empty on a placeholder and clears an explicit selection on destination change", () => {
    const card = fixture(prefix + "CodexToolCard.js");
    const props = { ...baseProps, apiKeys: [{ key: "fixture-dashboard-key" }], initialStatus: { installed: true, config: config("fixture/saved", "sk_kitsunerouter") } };
    let tree = card.render(props);
    expect(widget(tree, "ApiKeySelect").props).toMatchObject({ autoSelectFirst: false, value: "" });
    widget(tree, "ApiKeySelect").props.onChange("explicit-fixture");
    tree = card.render(props);
    expect(widget(tree, "ApiKeySelect").props.value).toBe("explicit-fixture");
    widget(tree, "BaseUrlSelect").props.onChange("https://outside.example/v1");
    tree = card.render(props);
    expect(widget(tree, "ApiKeySelect").props.value).toBe("");
  });

  it("previews one Claude gateway base without implicitly exporting a dashboard key", () => {
    const card = fixture(prefix + "ClaudeToolCard.js");
    const props = { ...baseProps, baseUrl: "https://gateway.example/team/v1/",
      apiKeys: [{ key: "fixture-local-key" }], initialStatus: { installed: true, settings: { env: {} } } };
    const tree = card.render(props);
    const env = JSON.parse(widget(tree, "ManualConfigModal").props.configs[0].content).env;
    expect(env.ANTHROPIC_BASE_URL).toBe("https://gateway.example/team");
    expect(env.ANTHROPIC_AUTH_TOKEN).toBe("<API_KEY_FROM_DASHBOARD>");
    expect(widget(tree, "BaseUrlSelect").props.withV1).toBe(false);
    widget(tree, "ApiKeySelect").props.onChange("fixture-chosen-key");
    const next = card.render(props);
    expect(JSON.parse(widget(next, "ManualConfigModal").props.configs[0].content).env.ANTHROPIC_AUTH_TOKEN).toBe("fixture-chosen-key");
    const changed = card.render({ ...props, baseUrl: "https://another.example/other/v1" });
    expect(JSON.parse(widget(changed, "ManualConfigModal").props.configs[0].content).env.ANTHROPIC_AUTH_TOKEN).toBe("<API_KEY_FROM_DASHBOARD>");
  });

  it("offers an empty selector and custom entry when an operator must choose a key", () => {
    const select = fixture(prefix + "ApiKeySelect.js");
    const changes = [];
    const props = { value: "", onChange: (value) => changes.push(value), autoSelectFirst: false, apiKeys: [] };
    let tree = select.render(props);
    expect(widget(tree, "select").props.value).toBe("");
    widget(tree, "select").props.onChange({ target: { value: "__custom__" } });
    tree = select.render(props);
    widget(tree, "input").props.onChange({ target: { value: "operator-choice" } });
    expect(changes).toEqual(["", "operator-choice"]);
  });

  it("includes only an explicit Codewhale key in the manual profile and clears it when the endpoint changes", () => {
    const card = fixture(prefix + "DeepSeekTuiToolCard.js");
    const props = { ...baseProps, apiKeys: [{ key: "dashboard-key-fixture" }], initialStatus: { installed: true, client: "codewhale" } };
    let tree = card.render(props);
    const preview = () => widget(tree, "ManualConfigModal").props.configs[0].content;
    expect(preview()).not.toContain("dashboard-key-fixture");
    expect(widget(tree, "ApiKeySelect").props).toMatchObject({ autoSelectFirst: false, value: "" });
    widget(tree, "ApiKeySelect").props.onChange("explicit-profile-key");
    tree = card.render(props);
    expect(preview()).toContain("explicit-profile-key");
    widget(tree, "BaseUrlSelect").props.onChange("https://outside.example/v1");
    tree = card.render(props);
    expect(preview()).toContain("https://outside.example/v1");
    expect(preview()).not.toContain("explicit-profile-key");
  });

  it("derives Claude 1M setting immediately while preserving a local toggle draft", () => {
    const card = fixture(prefix + "ClaudeToolCard.js");
    const props = { ...baseProps, initialStatus: { installed: true, settings: { env: { ANTHROPIC_MODEL: "fixture/model[1m]" } } }, modelMappings: { main: "fixture/model[1m]" } };
    let tree = card.render(props);
    const toggle = inputs(tree).find((input) => input.props.type === "checkbox");
    expect(toggle.props.checked).toBe(true);
    toggle.props.onChange({ target: { checked: false } });
    tree = card.render({ ...props, apiKeys: [{ key: "fixture-new-key" }] });
    expect(inputs(tree).find((input) => input.props.type === "checkbox").props.checked).toBe(false);
  });

  it("renders OAuth with a stable server callback placeholder before browser hydration", () => {
    const modal = fixture("../../src/shared/components/OAuthModal.js");
    const tree = modal.render({ isOpen: true, provider: "github", providerInfo: { name: "fixture" }, onSuccess() {}, onClose() {} });
    expect(nodes(tree).find((node) => node.type === "Input" && node.props.placeholder === "/callback?code=...")).toBeTruthy();
  });
});
