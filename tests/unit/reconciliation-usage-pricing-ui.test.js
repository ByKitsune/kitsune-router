import { describe, expect, it } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import * as formatting from "../../src/shared/utils/format.js";
import * as costs from "../../src/shared/utils/cost.js";
import { translate } from "../../src/i18n/runtime.js";
import { BRAND } from "../../branding/identity.mjs";

const require = createRequire(import.meta.url);
const babel = require("next/dist/compiled/babel/core");

function component(relativePath, extra = "") {
  const filename = fileURLToPath(new URL(relativePath, import.meta.url));
  const code = babel.transformSync(readFileSync(filename, "utf8"), {
    filename, babelrc: false, configFile: false,
    presets: [[require("next/dist/compiled/babel/preset-react"), { runtime: "automatic" }]],
    plugins: [require("next/dist/compiled/babel/plugin-transform-modules-commonjs")],
  }).code;
  const fixtureModule = { exports: {} };
  vm.runInNewContext(code + extra, {
    module: fixtureModule, exports: fixtureModule.exports, console,
    require(id) {
      if (id === "react") return React;
      if (id === "@/i18n/runtime") return { translate };
      if (id === "@/shared/constants/config") return { BRAND };
      if (id === "react/jsx-runtime") return require(id);
      if (id === "prop-types") return require(id);
      if (id === "next/link") return { __esModule: true, default: ({ children, ...props }) => React.createElement("a", props, children) };
      if (id === "@/shared/utils/format") return formatting;
      if (id === "@/shared/utils/cost.js") return costs;
      if (id === "@/shared/components/UsageCost") return component("../../src/shared/components/UsageCost.js");
      if (id === "next/dynamic") return () => () => null;
      if (id === "next/navigation") return {};
      if (id === "@/shared/constants/providers") return { AI_PROVIDERS: {}, FREE_PROVIDERS: {} };
      if (id.endsWith("UsageTable")) return formatting;
      return { __esModule: true, default: ({ children }) => React.createElement("section", null, children) };
    },
  }, { filename });
  return fixtureModule.exports;
}

const UsageTable = component("../../src/app/(dashboard)/dashboard/usage/components/UsageTable.js").default;
const UsageKeyReport = component("../../src/app/(dashboard)/dashboard/usage/components/UsageKeyReport.js").default;
const UsageCost = component("../../src/shared/components/UsageCost.js").default;
const UsagePricingCoverage = component("../../src/shared/components/UsagePricingCoverage.js").default;
const OverviewCards = component("../../src/app/(dashboard)/dashboard/usage/components/OverviewCards.js").default;
// Exercise the existing real aggregation functions without adding test-only
// exports or reproducing their implementation in a fixture.
const { groupDataByKey, usageRows } = component("../../src/shared/components/UsageStats.js",
  "\nmodule.exports.groupDataByKey = groupDataByKey; module.exports.usageRows = usageRows;");

function renderCosts(summary) {
  return renderToStaticMarkup(React.createElement(UsageTable, {
    title: "Usage by Model", columns: [{ field: "rawModel", label: "Model" }],
    groupedData: [{ groupKey: "gpt-6.1-sol", summary, items: [] }],
    tableType: "model", sortBy: "rawModel", sortOrder: "asc", onToggleSort() {},
    viewMode: "costs", storageKey: "synthetic-usage-test",
    renderSummaryCells: () => null, renderDetailCells: () => null, emptyMessage: "No usage",
  }));
}

describe("usage costs retain known estimates beside unpriced requests", () => {
  it("shows a verified subtotal instead of hiding all Standard costs behind an unknown Auto row", () => {
    const html = renderCosts({
      inputCost: null, cachedCost: 0.25, outputCost: null, totalCost: null,
      costCoverage: {
        inputCost: { knownCost: 2.5, unknownRequests: 2 },
        cachedCost: { knownCost: 0.25, unknownRequests: 0 },
        outputCost: { knownCost: 0.75, unknownRequests: 2 },
        totalCost: { knownCost: 3.5, unknownRequests: 2 },
      },
    });
    expect(html).toContain("$3.50");
    expect(html).toContain("known subtotal");
    expect(html).toContain("2 unpriced");
    expect(html).not.toContain("$0.00");
  });

  it("does not present zero known estimates as a complete free total", () => {
    const html = renderCosts({
      inputCost: null, cachedCost: 0, outputCost: null, totalCost: null,
      costCoverage: { totalCost: { knownCost: 0, unknownRequests: 5 } },
    });
    expect(html).toContain("5 unpriced");
    expect(html).toContain("Not specified");
  });

  it("keeps absent and invalid costs unknown, including available known subtotals", () => {
    for (const value of [undefined, NaN, Infinity, -1]) {
      const html = renderToStaticMarkup(React.createElement(UsageCost, { value }));
      expect(html).toContain("Not specified");
      expect(html).not.toContain("$0.00");
    }
    const subtotal = renderToStaticMarkup(React.createElement(UsageCost, { coverage: { knownCost: 1.75, unknownRequests: 3 } }));
    expect(subtotal).toContain("$1.75");
    expect(subtotal).toContain("known subtotal");
    expect(subtotal).toContain("3 unpriced");
  });

  it("does not let a numeric legacy summary hide its explicit unpriced coverage", () => {
    const html = renderToStaticMarkup(React.createElement(UsageCost, { value: 3.5, coverage: { knownCost: 3.5, unknownRequests: 2 } }));
    expect(html).toContain("$3.50");
    expect(html).toContain("known subtotal");
    expect(html).toContain("2 unpriced");
    expect(html).not.toContain("local estimate");
  });

  it("keeps genuine free and sub-cent paid charges visibly different", () => {
    expect(formatting.fmtCost(0)).toBe("$0.00");
    expect(formatting.fmtCost(0.00032625)).toBe("<$0.01");
    expect(formatting.fmtCost(null)).toBe("Not specified");
  });

  it("preserves uncertainty when historical daily summaries no longer contain their known subtotal", () => {
    const html = renderCosts({ totalCost: null, costCoverage: { totalCost: { knownCost: null, unknownRequests: null } } });
    expect(html).toContain("Not specified");
    expect(html).not.toContain("known subtotal");
    expect(html).not.toContain("0 unpriced");
  });

  it("merges coverage across provider rows without turning the nullable total into a partial invoice", () => {
    const rows = usageRows({
      standard: { rawModel: "gpt-6.1-sol", provider: "codex", requests: 10, promptTokens: 1000, completionTokens: 10,
        cost: null, inputCost: null, cachedCost: 0.25, outputCost: null,
        costCoverage: { totalCost: { knownCost: 3.5, unknownRequests: 2 } } },
      compatible: { rawModel: "gpt-6.1-sol", provider: "custom", requests: 3, promptTokens: 100, completionTokens: 1,
        cost: 1.5, inputCost: 1, cachedCost: 0, outputCost: 0.5,
        costCoverage: { totalCost: { knownCost: 1.5, unknownRequests: 0 } } },
    });
    const groups = groupDataByKey(rows, "rawModel", "rawModel", "asc");
    expect(groups).toHaveLength(1);
    expect(groups[0].summary.totalCost).toBeNull();
    expect(groups[0].summary).toHaveProperty("costCoverage.totalCost", { knownCost: 5, unknownRequests: 2 });
  });

  it("shows the same incomplete known estimate in the overview card and usage table", () => {
    const html = renderToStaticMarkup(React.createElement(OverviewCards, { stats: {
      totalRequests: 12, totalCost: null, costCoverage: { totalCost: { knownCost: 3.5, unknownRequests: 2 } },
    } }));
    expect(html).toContain("$3.50");
    expect(html).toContain("known subtotal");
    expect(html).toContain("2 unpriced");
    expect(html).toContain("not actual billing");
  });

  it("separates amounts and coverage labels in copied and accessible text", () => {
    const partial = renderToStaticMarkup(React.createElement(UsageCost, {
      value: null, coverage: { knownCost: 3.5, unknownRequests: 2 },
    }));
    expect(partial.replace(/<[^>]*>/g, "")).toBe("$3.50 known subtotal 2 unpriced");
    expect(partial).toContain('title="Subtotal of priced requests. Unpriced requests are excluded."');
    const unknown = renderToStaticMarkup(React.createElement(UsageCost, {
      value: null, coverage: { knownCost: 0, unknownRequests: 5 },
    }));
    expect(unknown.replace(/<[^>]*>/g, "")).toBe("Not specified 5 unpriced");
    expect(unknown).toContain('title="No complete price was recorded for this cost."');
  });

  it("keeps a recorded legacy total without inventing its component rates", () => {
    const rows = usageRows({ legacy: { requests: 1, cost: 12, promptTokens: 900, cachedTokens: 0, completionTokens: 100 } });
    expect(rows[0]).toMatchObject({ totalCost: 12, inputCost: null, cachedCost: 0, outputCost: null });
    const stored = usageRows({ recorded: { requests: 1, cost: 12, promptTokens: 900, cachedTokens: 100, completionTokens: 100,
      inputCost: 2, cachedCost: null, outputCost: 0 } });
    expect(stored[0]).toMatchObject({ totalCost: 12, inputCost: 2, cachedCost: null, outputCost: 0 });
  });

  it("does not turn absent legacy costs or unmeasured token components into recorded zeroes", () => {
    const rows = usageRows({ legacy: { requests: 1, promptTokens: 900, completionTokens: 100 } });
    expect(rows[0]).toMatchObject({ totalCost: null, inputCost: null, cachedCost: null, outputCost: null });
    const hiddenUnits = usageRows({ media: { requests: 1, cost: 12, promptTokens: 0, cachedTokens: 0, completionTokens: 0 } });
    expect(hiddenUnits[0]).toMatchObject({ totalCost: 12, inputCost: null, cachedCost: 0, outputCost: null });
    const unused = usageRows({ empty: { requests: 1, cost: 0, promptTokens: 0, cachedTokens: 0, completionTokens: 0,
      inputCost: 0, cachedCost: 0, outputCost: 0 } });
    expect(unused[0]).toMatchObject({ totalCost: 0, inputCost: 0, cachedCost: 0, outputCost: 0 });
  });

  it.each(["requests", "totalTokens", "cachedTokens"])("ranks groups using their displayed %s total", field => {
    const rows = usageRows({
      left: { rawModel: "small", requests: 4, promptTokens: 4, cachedTokens: 4, completionTokens: 0, cost: 0 },
      middle: { rawModel: "combined", requests: 3, promptTokens: 3, cachedTokens: 3, completionTokens: 0, cost: 0 },
      right: { rawModel: "combined", requests: 2, promptTokens: 2, cachedTokens: 2, completionTokens: 0, cost: 0 },
    });
    const groups = groupDataByKey(rows, "rawModel", field, "desc");
    expect(groups.map(g => g.summary[field])).toEqual([5, 4]);
    expect(groups[0].items.map(i => i.key)).toEqual(["middle", "right"]);
  });

  it("does not publish partial last-period splits as complete totals in a grouped row", () => {
    const rows = usageRows({
      native: { rawModel: "shared", requests: 1, promptTokens: 18, completionTokens: 2, cachedTokens: 0 },
      legacy: { rawModel: "shared", requests: 1, promptTokens: 0 },
      measured: { rawModel: "free", requests: 1, promptTokens: 0, completionTokens: 0, cachedTokens: 0 },
    });
    const groups = groupDataByKey(rows, "rawModel", "totalTokens", "desc");
    expect(groups[0]).toMatchObject({ groupLabel: "free", summary: { totalTokens: 0, cachedTokens: 0 } });
    expect(groups[1].summary).toMatchObject({ requests: 2, promptTokens: 18, completionTokens: null, totalTokens: null, cachedTokens: null });
  });

  it("keeps a key's displayed estimate stable when a detail sort reverses fractional charges", () => {
    const rows = usageRows({
      first: { rawModel: "a", keyId: "team", requests: 1, cost: 0.006 },
      next: { rawModel: "b", keyId: "team", requests: 1, cost: 0.005 },
      last: { rawModel: "c", keyId: "team", requests: 1, cost: 0.004 },
    });
    const ascending = groupDataByKey(rows, "keyName", "rawModel", "asc")[0];
    const descending = groupDataByKey(rows, "keyName", "rawModel", "desc")[0];
    expect(ascending.items[0].rawModel).toBe("a");
    expect(descending.items[0].rawModel).toBe("c");
    expect(formatting.fmtCost(descending.summary.totalCost)).toEqual(formatting.fmtCost(ascending.summary.totalCost));
    expect(descending.summary.costCoverage.totalCost).toEqual(ascending.summary.costCoverage.totalCost);
  });

  it("keeps unidentified masked buckets separate without splitting the explicit keyless group", () => {
    const rows = usageRows({
      "legacy-private-a": { keyName: "shared***", requests: 1, cost: 1 },
      "legacy-private-b": { keyName: "shared***", requests: 1, cost: 2 },
      localA: { apiKeyKey: "local-no-key", requests: 1, cost: 3 },
      localB: { apiKeyKey: "local-no-key", requests: 2, cost: 4 },
    });
    const groups = groupDataByKey(rows, "keyName", "cost", "asc");
    expect(groups.map(group => group.summary.totalCost)).toEqual([1, 2, 7]);
    expect(groups.map(group => group.groupKey).join(" ")).not.toContain("legacy-private");
  });

  it("sorts groups using the visible fallback labels and missing date values", () => {
    const items = [
      { accountName: "Zephyr", connectionId: "a", lastUsed: "2026-11-30" },
      { connectionId: "z", lastUsed: null },
    ];
    expect(groupDataByKey(items, "accountName", "accountName", "asc")[0].groupLabel).toMatch(/^Account z/);
    expect(groupDataByKey(items, "accountName", "lastUsed", "asc")[0].summary.lastUsed).toBeNull();
    expect(groupDataByKey(items, "accountName", "lastUsed", "desc")[0].summary.lastUsed).toBe("2026-11-30");
  });

  it("keeps same-named connections separate while displaying friendly account labels", () => {
    const rows = usageRows({
      first: { accountName: "main", connectionId: "first-connection", rawModel: "synthetic", provider: "bykitsune", requests: 1, cost: 2 },
      second: { accountName: "main", connectionId: "second-connection", rawModel: "synthetic", provider: "bykitsune", requests: 1, cost: 5 },
    });
    const groups = groupDataByKey(rows, "accountName", "accountName", "asc");
    expect(groups).toHaveLength(2);
    expect(groups.map(group => group.summary.totalCost)).toEqual([2, 5]);
    expect(groups.map(group => group.groupLabel)).toEqual(["main", "main"]);
    expect(new Set(groups.map(group => group.groupKey)).size).toBe(2);
    const html = renderToStaticMarkup(React.createElement(UsageTable, {
      title: "Usage by Account", columns: [], groupedData: groups, tableType: "account", sortBy: "accountName", sortOrder: "asc",
      onToggleSort() {}, viewMode: "costs", storageKey: "synthetic-account-test",
      renderSummaryCells: () => null, renderDetailCells: () => null, emptyMessage: "No usage",
    }));
    expect(html).toContain("main");
    expect(html).toContain('title="first-connection"');
    expect(html).toContain('title="second-connection"');
    expect(html).not.toContain('[&quot;account&quot;');
    const renamed = groupDataByKey([{ ...rows[0], accountName: "renamed" }], "accountName", "accountName", "asc");
    expect(renamed[0].groupKey).toBe(groups[0].groupKey);
  });

  it("accepts model names that match object prototype properties without losing groups", () => {
    const groups = groupDataByKey([
      { rawModel: "__proto__", totalCost: 2, requests: 1 },
      { rawModel: "constructor", totalCost: 3, requests: 1 },
    ], "rawModel", "rawModel", "asc");
    expect(groups.map(group => group.groupLabel)).toEqual(["__proto__", "constructor"]);
    expect(groups.map(group => group.summary.totalCost)).toEqual([2, 3]);
  });
});

describe("usage overview measurements", () => {
  it("keeps unused keys and incomplete paid usage separate in the configured-key report", () => {
    const html = renderToStaticMarkup(React.createElement(UsageKeyReport, {
      open: true, scoped: true, selected: { keyName: "Team", keyId: "used" }, periodLabel: "30D",
      fetching: false, onToggle() {}, onSelect() {}, onRefresh() {},
      rows: [
        { keyName: "Team", keyId: "idle", requests: 0, promptTokens: 0, completionTokens: 0, totalTokens: 0, cost: 0, lastUsed: null },
        { keyName: "Team", keyId: "used", requests: 3, totalTokens: 502, cost: null,
          costCoverage: { totalCost: { knownCost: 1.25, unknownRequests: 2 } } },
      ],
    }));
    const [idle, used] = html.split("<tbody")[1].split("<tr>").slice(1);
    expect(idle).toContain('aria-pressed="false"');
    expect(idle).toContain("idle");
    expect(idle).toContain("$0.00");
    expect(idle).toContain("Never");
    expect(used).toContain('aria-pressed="true"');
    expect(used).toContain("used");
    expect(used).toContain("502");
    expect(used).toContain("$1.25");
    expect(used).toContain("2 unpriced");
    expect(used).not.toContain("$0.00");
  });

  it("keeps a reported total visible without inventing input, output or price", () => {
    const html = renderToStaticMarkup(React.createElement(OverviewCards, { stats: {
      totalRequests: 1, totalPromptTokens: null, totalCompletionTokens: null, totalTokens: 73291,
    } }));
    const text = html.replace(/<[^>]*>/g, " ");
    expect(text).toContain(formatting.fmt(73291));
    expect(text).toContain("The input and output breakdown is incomplete.");
    expect(text.match(/Not specified/g)).toHaveLength(4);
    expect(text).not.toContain("$0.00");
    expect(text).not.toContain("~");
  });

  it("preserves an authoritative total, measured zero cache and unreported split in the table", () => {
    const summary = { promptTokens: null, cachedTokens: 0, completionTokens: null, totalTokens: 72 };
    const html = renderToStaticMarkup(React.createElement(UsageTable, {
      title: "", columns: [{ field: "rawModel", label: "Model" }],
      groupedData: [{ groupKey: "g", summary, items: [] }],
      tableType: "model", sortBy: "totalTokens", sortOrder: "asc", onToggleSort() {},
      viewMode: "tokens", storageKey: "synthetic-measurements",
      renderSummaryCells: () => null, renderDetailCells: () => null, emptyMessage: "No usage",
    }));
    const cells = [...html.matchAll(/<td[^>]*>(.*?)<\/td>/g)].slice(1).map(match => match[1]);
    expect(cells).toEqual(["Not specified", "0", "Not specified", "72"]);
    expect(html).not.toContain("aria-expanded");
  });

  it("distinguishes same-named API keys on touch even when the ID prefixes and suffixes match", () => {
    const ids = ["sameprefix-one-key-2222", "sameprefix-two-key-2222"];
    const groups = groupDataByKey(ids.map((keyId, i) => ({
      keyId, keyName: "Team", requests: 1, totalCost: i + 1, key: `private-map-key-${i}`,
    })), "keyName", "keyName", "asc");
    const html = renderToStaticMarkup(React.createElement(UsageTable, {
      title: "", columns: [{ field: "keyName", label: "API Key Name" }], groupedData: groups,
      tableType: "apiKey", sortBy: "keyName", sortOrder: "asc", onToggleSort() {},
      viewMode: "costs", storageKey: "synthetic-keys",
      renderSummaryCells: () => null, renderDetailCells: () => null, emptyMessage: "No usage",
    }));
    const visible = html.replace(/<[^>]*>/g, " ");
    for (const id of ids) expect(visible).toContain(id);
    expect(visible).toContain("$1.00");
    expect(visible).toContain("$2.00");
    expect(html).not.toContain("private-map-key");
  });

  it("keeps coverage even if a historical component amount is absent", () => {
    const html = renderCosts({ totalCost: null, costCoverage: {
      cachedCost: { knownCost: 0.35, unknownRequests: 3 },
      outputCost: { knownCost: 0.7, unknownRequests: 2 },
    } });
    expect(html).toContain("$0.35");
    expect(html).toContain("3 unpriced");
    expect(html).toContain("$0.70");
    expect(html).toContain("2 unpriced");
    expect(html).not.toContain("$0.00");
  });
});

describe("recorded pricing coverage explanation", () => {
  const render = stats => renderToStaticMarkup(React.createElement(UsagePricingCoverage, { stats }));

  it("gives incomplete historical costs an action without promising a rewritten total", () => {
    const html = render({ totalRequests: 12, totalCost: null, costCoverage: { totalCost: { knownCost: 3.5, unknownRequests: 2 } } });
    expect(html).toContain("Some requests have no recorded price");
    expect(html).toContain("2 unpriced");
    expect(html).toContain('href="/dashboard/settings/pricing"');
    expect(html).toContain("Missing costs can be filled in when a verified rate covers the request date.");
    expect(html).toContain("A recorded $0.00 can mean no charge or no tokens used for that component.");
  });

  it("does not show an incomplete-pricing callout for empty usage or actual free requests", () => {
    expect(render({ totalRequests: 0, totalCost: null })).toBe("");
    expect(render({ totalRequests: 5, totalCost: 0, costCoverage: { totalCost: { knownCost: 0, unknownRequests: 0 } } })).toBe("");
    expect(render({ totalRequests: 5, totalCost: 2.5 })).toBe("");
  });

  it("explains legacy unknown totals without fabricating a count", () => {
    const html = render({ totalRequests: 12, totalCost: null, costCoverage: { totalCost: { knownCost: null, unknownRequests: null } } });
    expect(html).toContain("Some requests have no recorded price");
    expect(html).not.toMatch(/\d+ unpriced/);
    expect(html).not.toContain("$0.00 known subtotal");
  });
});

it("keeps two API keys with the same label and masked prefix in distinct totals", () => {
  const groups = groupDataByKey([
    { keyName: "Team", keyId: "second", apiKeyMasked: "example-***", totalCost: 0.5, requests: 4 },
    { keyName: "Team", keyId: "first", apiKeyMasked: "example-***", totalCost: 0.2, requests: 3 },
    { keyName: "Team", keyId: "first", apiKeyMasked: "example-***", totalCost: 0.3, requests: 2 },
  ], "keyName", "requests", "desc");
  expect(groups.map(group => group.groupLabel)).toEqual(["Team", "Team"]);
  expect(groups.map(group => group.groupDescription)).toEqual(["first", "second"]);
  expect(groups.map(group => group.summary.requests)).toEqual([5, 4]);
});
