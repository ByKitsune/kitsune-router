import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { fmt } from "../../src/shared/utils/format.js";
import { translate } from "../../src/i18n/runtime.js";

const require = createRequire(import.meta.url);
const babel = require("next/dist/compiled/babel/core");
const filename = fileURLToPath(new URL("../../src/shared/components/UsageCurrentPricing.js", import.meta.url));
const code = babel.transformSync(readFileSync(filename, "utf8"), {
  filename, babelrc: false, configFile: false,
  presets: [[require("next/dist/compiled/babel/preset-react"), { runtime: "automatic" }]],
  plugins: [require("next/dist/compiled/babel/plugin-transform-modules-commonjs")],
}).code;

function fixture() {
  const slots = [], effects = [], listeners = new Map(), intervals = new Set(), requests = [];
  let cursor = 0;
  const hooks = {
    useState(initial) {
      const slot = cursor++;
      if (!(slot in slots)) slots[slot] = initial;
      return [slots[slot], value => { slots[slot] = typeof value === "function" ? value(slots[slot]) : value; }];
    },
    useEffect(effect, deps) {
      const slot = cursor++;
      const prior = slots[slot];
      if (!prior || deps.some((value, index) => value !== prior.deps[index])) {
        const current = { deps };
        slots[slot] = current;
        effects.push(() => { prior?.cleanup(); current.cleanup = effect(); });
      }
    },
  };
  const document = {
    visibilityState: "visible",
    addEventListener: (name, listener) => listeners.set(name, listener),
    removeEventListener: (name) => listeners.delete(name),
  };
  const fetch = (url, options) => new Promise((resolve) => requests.push({ url, options, resolve }));
  const jsx = (type, props) => ({ type, props: props || {} });
  const fixtureModule = { exports: {} };
  vm.runInNewContext(code, {
    module: fixtureModule, exports: fixtureModule.exports, document, fetch, AbortController, setTimeout, clearTimeout,
    setInterval: (callback, delay) => { intervals.add(callback); expect(delay).toBe(60_000); return callback; },
    clearInterval: (callback) => intervals.delete(callback),
    require(id) {
      if (id === "react") return hooks;
      if (id === "prop-types") return require(id);
      if (id === "react/jsx-runtime") return { jsx, jsxs: jsx };
      if (id === "@/i18n/runtime") return { translate };
      if (id === "@/shared/utils/format") return { fmt };
      if (id === "./UsageRepricing") return { __esModule: true, default: "UsageRepricing" };
      if (id === "./UsageCost") return { __esModule: true, default: "UsageCost" };
      throw new Error(`Unexpected import: ${id}`);
    },
  }, { filename });
  return {
    requests,
    render(period, recordedUsage) {
      cursor = 0;
      const tree = fixtureModule.exports.default({ period, recordedUsage });
      effects.splice(0).forEach(effect => effect());
      return tree;
    },
    tick: () => intervals.forEach(callback => callback()),
    visibility(state) { document.visibilityState = state; listeners.get("visibilitychange")?.(); },
    close: () => slots.forEach(slot => slot?.cleanup?.()),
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

const tagged = (cost, unknownRequests = 0) => ({ totalCost: { knownCost: cost, unknownRequests } });
const pricedAt = "2026-12-12T06:00:00Z";
const complete = { pricedAt, totalRequests: 2, totalCost: 5.5, costCoverage: tagged(5.5), models: [] };
const reply = data => ({ ok: true, json: async () => data });
const turn = () => new Promise(setImmediate);

describe("historical usage estimated at current rates", () => {
  it("shows recorded costs separately and preserves incomplete coverage in total and model rows", async () => {
    const page = fixture();
    try {
      const original = { totalCost: 1.25, totalRequests: 3, byModel: { "route (provider)": { cost: 1.25 } } };
      const next = { ...complete, totalCost: null, costCoverage: tagged(5.5, 1), models: [{ provider: "provider", model: "route", totalRequests: 2, totalCost: null, costCoverage: tagged(5.5, 1) }] };
      page.render("30d", original);
      expect(page.requests[0].url).toBe("/api/usage/current-pricing?period=30d");
      page.requests[0].resolve(reply(next));
      await turn();
      let tree = page.render("30d", original);
      expect(text(tree)).toContain("Recorded estimate");
      expect(text(tree)).toContain("Estimate at current rates");
      expect(text(tree)).toContain("2 stored requests");
      expect(text(tree)).toContain("3 recorded requests");
      const costs = nodes(tree).filter(node => node.type === "UsageCost");
      expect(costs.map(node => node.props.value)).toEqual([1.25, null]);
      expect(costs[1].props.coverage).toEqual(tagged(5.5, 1).totalCost);
      nodes(tree).find(node => node.type === "details").props.onToggle({ currentTarget: { open: true } });
      tree = page.render("30d", original);
      const table = nodes(tree).find(node => node.type?.name === "ModelCosts");
      const rowCosts = nodes(table.type(table.props)).filter(node => node.type === "UsageCost");
      expect(rowCosts.map(node => node.props.value)).toEqual([1.25, null]);
      expect(rowCosts[1].props.coverage).toEqual(tagged(5.5, 1).totalCost);
    } finally {
      page.close();
    }
  });

  it("aborts a superseded period and ignores even a late successful older response", async () => {
    const page = fixture();
    try {
      page.render("today");
      page.render("7d");
      expect(page.requests[0].options.signal.aborted).toBe(true);
      page.requests[1].resolve(reply(complete));
      page.requests[0].resolve(reply({ ...complete, totalCost: 99 }));
      await turn();
      const costs = nodes(page.render("7d")).filter(node => node.type === "UsageCost");
      expect(costs[1].props.value).toBe(5.5);
    } finally {
      page.close();
    }
  });

  it("does not display another period's estimate or enable its history actions on a mistagged response", async () => {
    const page = fixture();
    try {
      page.render("24h");
      page.requests[0].resolve(reply({ ...complete, period: "7d", subscriptionApiEstimates: true }));
      await turn();
      const tree = page.render("24h");
      expect(text(tree)).toContain("Current price estimate could not be loaded.");
      expect(nodes(tree).filter(node => ["UsageCost", "UsageRepricing"].includes(node.type))).toEqual([]);
    } finally {
      page.close();
    }
  });

  it("polls while visible and retains the current period's last good estimate after refresh failure", async () => {
    const page = fixture();
    try {
      page.render("24h");
      page.requests[0].resolve(reply(complete));
      await turn();
      page.visibility("hidden");
      page.tick();
      expect(page.requests).toHaveLength(1);
      page.visibility("visible");
      page.tick();
      expect(page.requests).toHaveLength(2);
      page.requests[1].resolve({ ok: false });
      await turn();
      const tree = page.render("24h");
      expect(text(tree)).toContain("Showing the last estimate for this period.");
      expect(nodes(tree).filter(node => node.type === "UsageCost")[1].props.value).toBe(5.5);
    } finally {
      page.close();
    }
  });
});
