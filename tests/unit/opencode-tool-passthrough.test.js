import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OpenCodeExecutor } from "../../open-sse/executors/opencode.js";

const schema = { name: "Read", description: "Read the selected document", parameters: { type: "object", properties: {} } };
const executor = new OpenCodeExecutor();
let received;

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async (_url, options) => {
    received = JSON.parse(options.body);
    return Response.json({});
  }));
});
afterEach(() => vi.unstubAllGlobals());

describe.each([
  ["big-pickle", { messages: [{ role: "user", content: "hi" }] }, { type: "function", function: schema }],
  ["muse-spark-1.3-contributor-free", { input: "hi" }, { type: "function", ...schema }],
])("OpenCode tools on %s", (model, input, tool) => {
  it.each([[undefined], [[]], [[tool]]])("preserves the tools actually declared by the caller: %j", async tools => {
    const options = tools === undefined ? {} : { tools, tool_choice: "none" };
    await executor.execute({ model, body: { model, ...input, ...options }, credentials: {}, stream: false });
    expect(received.tools).toEqual(tools);
    expect(received.tool_choice).toBe(options.tool_choice);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
