import { afterEach, describe, expect, it, vi } from "vitest";
import { GithubExecutor } from "../../open-sse/executors/github.js";
import { clearCopilotModelCache, resolveCopilotModels } from "../../open-sse/services/copilotModels.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { retryVetoed } from "../../open-sse/config/accountTransport.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));

const executor = new GithubExecutor();
const credentials = { id: "catalog-fixture", accessToken: "synthetic-account" };
const grok = "grok-4.7";
const chat = { messages: [{ role: "user", content: "hello" }] };
const row = (id, endpoints = ["/responses"], supports = {}) => ({
  id, supported_endpoints: endpoints, capabilities: { type: "chat", supports },
});
async function list(...data) {
  proxyAwareFetch.mockResolvedValueOnce(Response.json({ data }));
  const catalog = await resolveCopilotModels(credentials, { forceRefresh: true, allowRefresh: false });
  proxyAwareFetch.mockClear();
  return catalog;
}
const send = (model, body, options) => executor.execute({ model, body, credentials, stream: false, ...options });
const sent = () => JSON.parse(proxyAwareFetch.mock.calls.at(-1)[1].body);
const tool = parameters => ({ type: "function", name: "automation_update", strict: false, parameters });
const branch = (kind, mode = "create") => ({
  type: "object", required: ["mode", "kind"], additionalProperties: false,
  properties: { mode: { type: "string", enum: [mode] }, kind: { type: "string", enum: [kind] } },
});
const view = branch("existing", "view"), cron = branch("cron"), heartbeat = branch("heartbeat");

const unsupported = param => expect.objectContaining({ code: "unsupported_parameter", param });
afterEach(() => { clearCopilotModelCache(); proxyAwareFetch.mockReset(); });

describe("Copilot Grok Responses tool contracts (CLIProxyAPI #8664 and #8853)", () => {
  it.each([
    { oneOf: [view, cron, heartbeat] },
    { oneOf: [view, { oneOf: [cron, heartbeat] }] },
    { $defs: { cron, "beat/~": heartbeat }, oneOf: [view, { $ref: "#/$defs/cron" }, { $ref: "#/$defs/beat~1~0" }] },
    { $defs: { cron, nested: { oneOf: [{ $ref: "#/$defs/cron" }, heartbeat] } }, oneOf: [view, { $ref: "#/$defs/nested" }] },
  ])("keeps a flat, exactly-one function contract for case %# without rewriting instance data", async schema => {
    await list(row(grok));
    const literal = { $ref: "#/$defs/cron", oneOf: [{ oneOf: [1, 2] }] };
    const base = { type: "object", properties: {}, examples: [literal], default: literal };
    const body = { input: "continue", tools: [tool({ ...base, ...schema })], reasoning: { effort: "low", summary: "detailed" } };
    const original = structuredClone(body);
    proxyAwareFetch.mockResolvedValueOnce(Response.json({}));
    const result = await send(grok, body);
    expect(result.url).toBe(executor.config.responsesUrl);
    expect(sent().tools).toEqual([tool({ ...base, oneOf: [view, cron, heartbeat] })]);
    expect(sent().reasoning).toEqual(original.reasoning);
    expect(body).toEqual(original);
  });

  it("preserves scoped selectors, the original argument bytes and parallel results across incremental declarations", async () => {
    const model = "grok-4.6";
    await list(row(model));
    const parameters = { type: "object", $defs: { wait: { type: "number" } }, properties: { timeout_ms: { $ref: "#/$defs/wait" } } };
    const fn = { ...tool(parameters), strict: true };
    const group = name => ({ type: "namespace", name, tools: [fn] });
    const args = '{ "timeout_ms": 12.5 }';
    const body = {
      tools: [fn, group("alpha")],
      tool_choice: { type: "allowed_tools", mode: "required", tools: [
        { type: "function", namespace: "beta", name: fn.name }, { type: "function", namespace: "alpha", name: fn.name },
      ] },
      input: [
        { type: "reasoning", summary: [], encrypted_content: "opaque", content: null },
        { type: "function_call", call_id: "a", namespace: "alpha", name: fn.name, arguments: args },
        { type: "function_call", call_id: "b", namespace: "beta", name: fn.name, arguments: args },
        { type: "function_call_output", call_id: "a", output: "{\"$ref\":\"#/$defs/wait\"}" },
        { type: "function_call_output", call_id: "b", output: [{ type: "input_text", text: "done" }] },
        { type: "additional_tools", tools: [group("beta")] },
      ],
    };
    const before = structuredClone(body);
    proxyAwareFetch.mockResolvedValueOnce(Response.json({}));
    await send(model, body);
    const wire = sent();
    const alpha = wire.tools[1].name, beta = wire.input[5].tools[0].name;
    expect(new Set([alpha, beta, fn.name]).size).toBe(3);
    for (const declaration of [...wire.tools, ...wire.input[5].tools]) {
      expect(declaration).toMatchObject({ type: "function", strict: true, parameters: {
        type: "object", properties: { timeout_ms: { type: "number" } },
      } });
      expect(declaration.parameters).not.toHaveProperty("$defs");
    }
    expect(wire.input.slice(0, 5)).toEqual([
      { type: "reasoning", summary: [], encrypted_content: "opaque" },
      { type: "function_call", call_id: "a", name: alpha, arguments: args },
      { type: "function_call", call_id: "b", name: beta, arguments: args },
      ...before.input.slice(3, 5),
    ]);
    expect(wire.tool_choice).toEqual({ type: "allowed_tools", mode: "required", tools: [
      { type: "function", name: beta }, { type: "function", name: alpha },
    ] });
    expect(body).toEqual(before);
  });

  it.each([
    { oneOf: [view, { oneOf: [view, view] }] },
    { oneOf: [view, { oneOf: [cron, heartbeat], required: ["owner"] }] },
    { $defs: { x: { $ref: "#/$defs/x" } }, $ref: "#/$defs/x" },
    { $defs: { x: { type: "string" } }, $ref: "#/$defs/x", minLength: 14 },
    { $ref: "#/$defs/missing" },
    { $ref: "https://example.invalid/external" },
  ])("does not weaken or fetch unsupported schemas (case %#)", async schema => {
    await list(row(grok));
    const body = { input: "test", tools: [tool(schema)] };
    await expect(send(grok, body)).rejects.toThrow(unsupported("tools.0.parameters"));
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("counts repeated expansion of the same literal against one wire budget", async () => {
    await list(row(grok));
    const root = { type: "object", $defs: { large: { type: "string", description: "a".repeat(32 * 1024) } },
      properties: Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`field${i}`, { $ref: "#/$defs/large" }])) };
    await expect(send(grok, { input: "test", tools: [tool(root)] })).rejects.toThrow(unsupported("tools.0.parameters"));
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it.each([
    [{ type: "web_search", external_web_access: false }, "tools.0.external_web_access"],
    [{ type: "web_search_preview" }, "tools.0"],
    [{ type: "tool_search", execution: "client" }, "tools.0"],
    [{ type: "namespace", name: "app", tools: [{ type: "custom", name: "exec", format: { type: "grammar" } }] }, "tools.0.tools.0"],
  ])("never broadens a hosted policy or substitutes a client tool for %j", async (declaration, param) => {
    await list(row(grok));
    const body = { input: "test", tools: [declaration] };
    const before = structuredClone(body);
    await expect(send(grok, body)).rejects.toThrow(unsupported(param));
    expect(body).toEqual(before);
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("keeps native GPT additional_tools and input-free continuations untouched, even beside a Grok catalog row", async () => {
    const model = "gpt-6.2-astra";
    await list(row(grok), row(model));
    const tools = [{ type: "namespace", name: "collaboration", tools: [tool({ type: "object", $defs: { limit: { type: "number" } },
      properties: { timeout_ms: { $ref: "#/$defs/limit" } } })] }, { type: "web_search", external_web_access: false }];
    const body = { input: [{ type: "additional_tools", tools }] };
    proxyAwareFetch.mockImplementation(async () => Response.json({}));
    await send(model, body);
    expect(sent().input).toEqual(body.input);
    await send(model, { previous_response_id: "resp_stored", tools });
    expect(sent()).toEqual({ previous_response_id: "resp_stored", tools, model, stream: false });
  });
});

describe("Copilot endpoint evidence", () => {
  it("retains private negative route facts for this registration only and honors a later authorized replacement", async () => {
    const model = "gpt-5.1-codex", literal = `${model}(high)`;
    const listing = await list(row(model), row(literal, ["ws:/responses"]), { ...row(grok), policy: { state: "disabled" } });
    expect(listing.models.map(model => model.id)).toEqual([model]);
    await expect(send(literal, { input: "test" })).rejects.toThrow(unsupported("model"));
    await expect(send(grok, chat)).rejects.toThrow(unsupported("model"));
    expect(proxyAwareFetch).not.toHaveBeenCalled();
    proxyAwareFetch.mockResolvedValueOnce(Response.json({}));
    await send(grok, chat, { credentials: { ...credentials, id: "other" } });
    expect(proxyAwareFetch.mock.calls[0][0]).toBe(executor.config.baseUrl);
    await list(row(grok), row(literal));
    proxyAwareFetch.mockResolvedValueOnce(Response.json({}));
    await send(literal, chat);
    expect(proxyAwareFetch.mock.calls[0][0]).toBe(executor.config.responsesUrl);
    expect(sent().model).toBe(literal);
  });

  it.each([row(grok, ["/chat/completions"]), row(grok, ["/responses"], { vision: false }),
    { id: grok, capabilities: { type: "embeddings" } }])("does not replace a complete catalog with a conflicting duplicate %#", async conflict => {
    await list(row(grok));
    expect(await list(row(grok), conflict)).toBeNull();
    proxyAwareFetch.mockResolvedValueOnce(Response.json({}));
    await send(grok, chat);
    expect(proxyAwareFetch.mock.calls[0][0]).toBe(executor.config.responsesUrl);
  });

  it.each([
    [{ ...chat, functions: [{ name: "read" }] }, "functions"],
    [{ input: "test", tools: [{ type: "tool_search", execution: "client" }] }, "tools"],
    [{ input: [{ type: "tool_search_output", tools: [tool({ type: "object" })] }] }, "input.0.tools"],
    [{ ...chat, thinking: { type: "enabled", budget_tokens: 4096 } }, "thinking"],
    [{ ...chat, reasoning: { enabled: true } }, "reasoning"],
  ])("checks alternate request dialects against explicit account denials %#", async (body, param) => {
    await list(row("catalog-model", ["/responses"], { tool_calls: false, thinking: false }));
    await expect(send("catalog-model", body)).rejects.toThrow(unsupported(param));
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("does not let an explicit budget suffix override an account's negative capability", async () => {
    await list(row("catalog-model", ["/responses"], { thinking: false }));
    await expect(send("catalog-model(1024)", chat)).rejects.toThrow(unsupported("model"));
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it.each([
    [{ max_tokens: 240 }, 240],
    [{ max_completion_tokens: 180, max_tokens: 200, max_output_tokens: 480 }, 180],
  ])("keeps the same Chat output allowance when Copilot requires Responses, case %#", async (caps, allowance) => {
    const body = { ...chat, ...caps };
    const model = "gpt-5.4";
    proxyAwareFetch.mockResolvedValueOnce(Response.json({ error: {
      message: `model ${model} is not accessible via the /chat/completions endpoint`,
    } }, { status: 400 })).mockResolvedValueOnce(Response.json({}));
    const result = await send(model, body);
    expect(result.url).toBe(executor.config.responsesUrl);
    const first = JSON.parse(proxyAwareFetch.mock.calls[0][1].body);
    expect(first).toEqual({ ...chat, model, max_completion_tokens: allowance });
    expect(sent().max_output_tokens).toBe(allowance);
    expect(sent()).not.toHaveProperty("max_tokens");
    expect(sent()).not.toHaveProperty("max_completion_tokens");
    expect(body).toEqual({ ...chat, ...caps });
  });

  const model = "gpt-5.1-codex";
  const rejection = { error: { code: "unsupported_api_for_model", message: `model ${model} is not accessible via the /chat/completions endpoint` } };
  it.each([
    [{ ...rejection, response_id: "resp_in_progress" }],
    [{ ...rejection, response: { status: "queued" } }],
    [{ error: { ...rejection.error, message: "model another-model is not accessible via the /chat/completions endpoint" } }],
    [{ error: { ...rejection.error, message: "The requested model is not available for this integration." } }],
    [rejection, { "cf-mitigated": "challenge" }],
    [rejection, { "content-type": "text/event-stream" }],
  ])("keeps ambiguous or contradictory 400s readable and never issues another POST %#", async (body, headers) => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json(body, { status: 400, headers }));
    const result = await send(model, chat);
    expect(await result.response.json()).toEqual(body);
    expect(proxyAwareFetch).toHaveBeenCalledOnce();
  });

  it("does not learn Responses from a partial 2xx or replay it", async () => {
    proxyAwareFetch.mockResolvedValueOnce(Response.json(rejection, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ id: "partial", usage: { input_tokens: 7 } }, { status: 206 }))
      .mockResolvedValueOnce(Response.json({}));
    const result = await send(model, chat);
    expect(result.url).toBe(executor.config.responsesUrl);
    expect(result.response.status).toBe(502);
    expect(retryVetoed(result.response)).toBe(true);
    expect(await result.response.json()).toMatchObject({ usage: { input_tokens: 7 } });
    expect(proxyAwareFetch).toHaveBeenCalledTimes(2);
    expect((await send(model, chat)).url).toBe(executor.config.baseUrl);
  });
});
