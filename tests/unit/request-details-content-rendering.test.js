import { describe, expect, it } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import * as requestDetailUsage from "../../src/app/(dashboard)/dashboard/usage/components/requestDetailUsage.js";
import { CONSOLE_LOG_CONFIG } from "@/shared/constants/config.js";

// These client files contain JSX in .js. Use Next's own transform and render
// the public view components rather than inspecting their source text.
const require = createRequire(import.meta.url);
const babel = require("next/dist/compiled/babel/core");
function dashboardModule(path) {
  const filename = fileURLToPath(new URL(`../../src/app/(dashboard)/dashboard/${path}`, import.meta.url));
  const { code } = babel.transformSync(readFileSync(filename, "utf8"), {
    filename, babelrc: false, configFile: false,
    presets: [[require("next/dist/compiled/babel/preset-react"), { runtime: "automatic" }]],
    plugins: [require("next/dist/compiled/babel/plugin-transform-modules-commonjs")],
  });
  const fixtureModule = { exports: {} };
  vm.runInNewContext(code, {
    module: fixtureModule, exports: fixtureModule.exports, URLSearchParams,
    require(id) {
      if (id === "react") return React;
      if (id === "react/jsx-runtime" || id === "next/link") return require(id);
      if (id === "./requestDetailUsage") return requestDetailUsage;
      if (id === "@/shared/constants/config") return { CONSOLE_LOG_CONFIG };
      return {};
    },
  }, { filename });
  return fixtureModule.exports;
}
const { RequestDetailPanel, requestDetailMetadata, requestDetailsUrl } = dashboardModule("usage/components/RequestDetailsTab.js");
const { ConsoleRow, updateConsoleFeed, filterConsoleRows } = dashboardModule("console-log/ConsoleLogClient.js");
const renderPanel = detail => renderToStaticMarkup(React.createElement(RequestDetailPanel, { detail }));
const startFeed = logs => updateConsoleFeed({ sequence: 0, rows: [], frozen: null }, { type: "init", logs });

describe("metadata-only request inspection", () => {
  it.each([
    ["scalar", "private fixture"],
    ["record", { html: "<img src=x onerror=alert(1)>", text: "private fixture" }],
    ["blocks", [{ type: "thinking", thinking: "private fixture", signature: "opaque signature" }, { type: "text", text: "private answer" }]],
  ])("drops historical %s payloads before the table or drawer can retain them", (_, content) => {
    const detail = requestDetailMetadata({
      model: "public-model", request: { content }, providerRequest: { content }, providerResponse: { content },
      response: { content, thinking: { type: "thinking", thinking: "private fixture" } },
      tokens: { input_tokens: 13, output_tokens: 0, extra: content }, latency: { raw: content },
      pxpipe: { applied: false, reason: "too_small", detail: content }, raw: content,
    });
    const html = renderPanel(detail);
    expect(html).toContain("public-model");
    expect(html).toContain("Content redacted");
    expect(html).toContain("too_small");
    expect(html).not.toMatch(/private|signature|onerror|<img/);
    expect(JSON.stringify(detail)).not.toMatch(/private|signature|onerror/);
    expect(detail.tokens).toMatchObject({ input: "13", output: "0", cached: "—" });
  });

  it("correlates a failed attempt without using the storage ID, and preserves measured zero phases", () => {
    const detail = requestDetailMetadata({
      id: "storage-key", requestId: "req:9.a-b_7", attempt: 2, comboPath: ["start", "code & tools"],
      status: "error", model: "example", provider: "providerA",
      latency: { ttft: 0, total: 70, requestPrepareMs: 0, upstreamHeadersMs: 42 },
    });
    const html = renderPanel(detail);
    expect(html).toContain('href="/dashboard/console-log?requestId=req%3A9.a-b_7"');
    expect(html).toContain("start → code &amp; tools");
    expect(html).toContain("Attempt:");
    expect(html).toContain("error");
    expect(html).toContain("TTFT 0ms / Total 70ms");
    expect(html).toMatch(/Request preparation:<\/span> <code>0ms/);
    expect(html).toMatch(/Upstream headers:<\/span> <code>42ms/);
  });

  it("never invents links, paths, timestamps or phase measurements for old records", () => {
    const detail = requestDetailMetadata({
      id: "storage-only", timestamp: null, requestId: "bad&requestId=other", attempt: 0,
      comboPath: [{ name: "private route object" }], latency: { requestPrepareMs: -1, upstreamHeadersMs: null },
      tokens: { prompt_tokens: null, input_tokens: 800, estimated: true },
    });
    expect(detail.timestamp).toBe("—");
    expect(detail.tokens.input).toBe("—");
    const html = renderPanel(detail);
    expect(html).toContain("storage-only");
    expect(html).toContain("Estimated tokens");
    expect(html).toContain("TTFT — / Total —");
    expect(html).not.toMatch(/href=|Attempt:|Combo path:|Request preparation:|Upstream headers:|bad&|private route/);
  });

  it("shows an aggregate even when the provider did not report a split", () => {
    const detail = requestDetailMetadata({ tokens: { total_tokens: 84, token_counts_partial: true } });
    expect(detail.tokens).toMatchObject({ total: "84", input: "—", output: "—" });
    expect(renderPanel(detail)).toMatch(/Partial usage.*<code>84<\/code> total/);
  });

  it("keeps the serving account and measured subsets without adding them to incomplete provider totals", () => {
    const detail = requestDetailMetadata({
      connectionId: "serving-account", provider: "custom-id", tokens: {
        totalTokenCount: 50, thoughtsTokenCount: 8, toolUsePromptTokenCount: 5, cost: 0,
        cache_creation_5m_tokens: 0, cache_creation_1h_tokens: 4, cache_write_30m_tokens: 1, cache_write_12h_tokens: null,
      },
    });
    const html = renderToStaticMarkup(React.createElement(RequestDetailPanel, { detail, providerName: "Friendly" }));
    expect(html).toContain("serving-account");
    expect(html).toContain("custom-id");
    const text = html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");
    expect(text).toContain("Partial usage · 50 total");
    expect(text).toContain("Reasoning 8");
    expect(text).toContain("Tools · Input Tokens 5");
    expect(text).toContain("Provider-reported cost 0");
    expect(text).toContain("Cache Write (5m/default) 0");
    expect(text).toContain("Cache Write (1h) 4");
    expect(text).toContain("Cache Write (OpenAI 30m) 1");
    expect(text).not.toContain("Cache Write (OpenAI 12h)");
    expect(detail.tokens).toMatchObject({ input: "—", output: "—" });
  });

  it("combines exact filters with an absolute range before server pagination", () => {
    const url = new URL(requestDetailsUrl({ page: 2, pageSize: 10, filters: {
      requestId: "req:123", provider: "custom", model: "family/a+b", connectionId: "acct+7", status: "error", nonZero: true,
      startDate: "2026-12-12T14:00:00+05:30", endDate: "2026-12-12T09:10:00Z",
    } }), "https://test.invalid");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      page: "2", pageSize: "10", totals: "1", requestId: "req:123", provider: "custom", model: "family/a+b", connectionId: "acct+7", status: "error", nonZero: "1",
      startDate: "2026-12-12T08:30:00.000Z", endDate: "2026-12-12T09:10:00.000Z",
    });
  });
});

describe("bounded console trace viewer", () => {
  it("combines literal search, actual wire severity, timestamped tag and an exact, prefix-only ID", () => {
    const { rows } = startFeed([
      "[INFO] [request_id=run:7] [attempt=2] [12:30:00] [COMBO] [WARN] Models [a.* <script>example</script>",
      "[INFO] [request_id=run:70] [COMBO] Models [a.*",
      "[INFO] [COMBO] sample [request_id=run:7] Models [a.*",
      "[WARN] [request_id=run:7] [COMBO] Models [a.*",
      "[INFO] [request_id=run:7] [CHAT] Models [a.*",
      "[INFO] [request_id=run:7] [COMBO] Models [abc",
    ]);
    const visible = filterConsoleRows(rows, { search: "MOdEls [a.*", level: "INFO", category: "COMBO", requestId: "run:7" });
    expect(visible.map(row => row.raw)).toEqual([rows[0].raw]);
    expect(rows[2].requestId).toBeUndefined();
    const html = renderToStaticMarkup(React.createElement(ConsoleRow, { row: visible[0] }));
    expect(html).toContain('href="/dashboard/usage?tab=details&amp;requestId=run%3A7"');
    expect(html).toContain("12:30:00");
    expect(html).toContain("[attempt=2]");
    expect(html).toContain("&lt;script&gt;example&lt;/script&gt;");
    expect(html).not.toContain("<script>");
  });

  it("keeps the snapshot frozen over a burst and resumes on only the bounded latest lines", () => {
    const limit = CONSOLE_LOG_CONFIG.maxLines;
    let state = startFeed(["[LOG] start"]);
    state = updateConsoleFeed(state, { type: "pause" });
    state = updateConsoleFeed(state, { type: "lines", lines: Array.from({ length: limit + 3 }, (_, i) => `[DEBUG] line-${i}`) });
    state = updateConsoleFeed(state, { type: "line", line: "[ERROR] latest" });
    expect(state.frozen.map(row => row.message)).toEqual(["start"]);
    state = updateConsoleFeed(state, { type: "pause" });
    expect(state.frozen).toBeNull();
    expect(state.rows).toHaveLength(limit);
    expect(state.rows[0].message).toBe("line-4");
    expect(state.rows.at(-1).message).toBe("latest");
    expect(state.rows.at(-1).level).toBe("ERROR");
  });

  it("keeps a paused view through an empty reconnect and shows only current rows upon resume", () => {
    const initial = ["[LOG] older", "[WARN] inspect", "[INFO] repeat", "[INFO] repeat"];
    let state = updateConsoleFeed(startFeed(initial), { type: "pause" });
    state = updateConsoleFeed(state, { type: "init", logs: [] });
    expect(state.frozen.map(row => row.raw)).toEqual(initial);
    state = updateConsoleFeed(state, { type: "init", logs: ["[INFO] new"] });
    expect(state.frozen.map(row => row.raw)).toEqual(initial);
    state = updateConsoleFeed(state, { type: "pause" });
    expect(state.rows.map(row => row.raw)).toEqual(["[INFO] new"]);
  });

  it("doesn't collapse duplicate log lines or drop replayed entries on a late DELETE acknowledgement", () => {
    const repeated = "[INFO] repeat";
    let state = startFeed(["[LOG] older", repeated, repeated, "[WARN] inspect"]);
    const through = state.sequence;
    const snapshot = [repeated, repeated, "[WARN] inspect", repeated];
    state = updateConsoleFeed(state, { type: "init", logs: snapshot });
    state = updateConsoleFeed(state, { type: "clear", through });
    expect(state.rows.map(row => row.raw)).toEqual(snapshot);
    state = updateConsoleFeed(state, { type: "clear", through: state.sequence });
    expect(state.rows).toEqual([]);
  });

  it("applies a clear while paused exactly once even if DELETE completes after newer events", () => {
    let state = startFeed(["[LOG] old"]);
    const through = state.sequence;
    for (const event of [
      { type: "pause" }, { type: "line", line: "[DEBUG] buffered" }, { type: "clear" },
      { type: "line", line: "[INFO] new" }, { type: "clear", through },
    ]) state = updateConsoleFeed(state, event);
    expect(state.frozen).toEqual([]);
    expect(state.rows.map(row => row.message)).toEqual(["new"]);
    state = updateConsoleFeed(state, { type: "init", logs: ["[INFO] new", "[WARN] after reconnect"] });
    state = updateConsoleFeed(state, { type: "pause" });
    expect(state.rows.map(row => row.message)).toEqual(["new", "after reconnect"]);
  });

  it("also clears a disconnected frozen view without discarding a later snapshot", () => {
    let state = startFeed(["[LOG] before disconnect"]);
    const through = state.sequence;
    state = updateConsoleFeed(state, { type: "pause" });
    state = updateConsoleFeed(state, { type: "init", logs: ["[INFO] latest"] });
    state = updateConsoleFeed(state, { type: "clear", through });
    expect(state.frozen).toEqual([]);
    expect(state.rows.map(row => row.message)).toEqual(["latest"]);
  });
});
