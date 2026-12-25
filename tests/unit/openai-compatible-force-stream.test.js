import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MANAGED_RELAY } from "open-sse/config/managedRelay.js";

const calls = [];
const usage = { prompt_tokens: 19, completion_tokens: 2, total_tokens: 21, prompt_tokens_details: { cached_tokens: 7 } };
const responseUsage = { input_tokens: 19, output_tokens: 2, total_tokens: 21, input_tokens_details: { cached_tokens: 7 } };
const chatPath = "/v1/chat/completions";
const responsesPath = "/v1/responses";
const messages = [{ role: "user", content: "Reply briefly." }];
const globals = ["_dbAdapter", "_pendingRequests", "_lastErrorProvider", "_statsEmitter", "_pendingTimers", "_recentRing", "_connectionMapCache", "_statsEmitTimers", "_requestFailureCounts"];
let directory, upstream, db, node, routes, update;

function sse(events) {
  const text = events.map(event => `${event.type ? `event: ${event.type}\n` : ""}data: ${typeof event === "string" ? event : JSON.stringify(event)}\n\n`).join("");
  return new Response(text, { headers: { "content-type": "text/event-stream; charset=utf-8" } });
}

async function serveUpstream(request) {
  const path = new URL(request.url).pathname;
  const body = await request.json();
  const { model, stream } = body;
  calls.push({ path, body, accept: request.headers.get("accept"),
    target: request.headers.get(MANAGED_RELAY.targetHeader), upstreamPath: request.headers.get(MANAGED_RELAY.pathHeader) });
  if (path === "/v1/embeddings") {
    return Response.json({ object: "list", model, data: [{ object: "embedding", index: 0, embedding: [0.5] }],
      usage: { prompt_tokens: 2, total_tokens: 2 } });
  }
  if (path === responsesPath) {
    const response = { id: "resp_local", object: "response", model, status: "completed", usage: responseUsage,
      output: [{ type: "message", id: "msg_local", role: "assistant", content: [{ type: "output_text", text: "two parts" }] }] };
    if (!stream || model === "ignores-stream") return Response.json(response);
    return sse([
      { type: "response.created", response: { id: response.id, model, status: "in_progress" } },
      { type: "response.output_text.delta", item_id: "msg_local", output_index: 0, content_index: 0, delta: "two parts" },
      { type: "response.completed", response },
    ]);
  }
  if (path !== chatPath) return new Response(null, { status: 404 });
  const id = "chatcmpl-local";
  if (!stream || model === "ignores-stream") {
    return Response.json({ id, object: "chat.completion", model, usage,
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "two parts" } }] });
  }
  const frame = { id, model, object: "chat.completion.chunk" };
  const start = { ...frame, choices: [{ index: 0, delta: { role: "assistant", content: "two " }, finish_reason: null }] };
  if (model === "unfinished") return sse([{ ...start, usage }]);
  return sse([start, { ...frame, choices: [{ index: 0, delta: { content: "parts" }, finish_reason: "stop" }] },
    ...(body.stream_options?.include_usage ? [{ ...frame, choices: [], usage }] : []), "[DONE]"]);
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "kitsune-compatible-stream-"));
  for (const key of globals) vi.stubGlobal(key, undefined);
  vi.stubEnv("HOME", directory);
  vi.stubEnv("DATA_DIR", directory);
  vi.stubEnv("REQUIRE_API_KEY", "false");
  vi.stubEnv("KITSUNE_ROUTER_MIGRATION", "skip");
  vi.stubEnv("KITSUNE_ROUTER_PEER_TOKEN", "synthetic-loopback-peer");
  vi.stubEnv("NO_PROXY", "127.0.0.1");
  vi.stubEnv("no_proxy", "127.0.0.1");
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.updateSettings({ requireApiKey: false, requireLogin: false });
  routes = {
    "/api/provider-nodes": (await import("@/app/api/provider-nodes/route.js")).POST,
    "/api/providers": (await import("@/app/api/providers/route.js")).POST,
    [chatPath]: (await import("@/app/api/v1/chat/completions/route.js")).POST,
    [responsesPath]: (await import("@/app/api/v1/responses/route.js")).POST,
    "/v1/embeddings": (await import("@/app/api/v1/embeddings/route.js")).POST,
  };
  update = await import("@/app/api/provider-nodes/[id]/route.js");
  upstream = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: serveUpstream });
});

afterEach(async () => {
  if (node) await db.deleteProviderNode(node.id);
  node = null;
  calls.length = 0;
});

afterAll(async () => {
  await upstream?.stop(true);
  await db?.closeDb();
  for (const timer of Object.values(globalThis._statsEmitTimers || {})) clearTimeout(timer);
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
  await rm(directory, { recursive: true, force: true });
});

function post(path, body, headers = {}) {
  return routes[path](new Request(`http://127.0.0.1${path}`, {
    method: "POST", headers: { "content-type": "application/json", accept: "application/json", ...headers },
    body: JSON.stringify(body),
  }));
}

async function createNode(apiType, forceStream) {
  const created = await post("/api/provider-nodes", { name: "Loopback", prefix: "stream-fixture", apiType,
    baseUrl: upstream.url.origin + "/v1", forceStream });
  expect(created.status).toBe(201);
  node = (await created.json()).node;
  for (const name of ["first", "second"]) {
    const account = await post("/api/providers", { provider: node.id, name, apiKey: "synthetic-upstream-key",
      providerSpecificData: { forceStream: !forceStream } }, { host: "127.0.0.1",
      "x-kitsune-router-real-ip": "127.0.0.1", "x-kitsune-router-peer-token": "synthetic-loopback-peer" });
    expect(account.status).toBe(201);
    expect((await account.json()).connection.providerSpecificData.forceStream).toBe(forceStream === true);
  }
}

async function expectOneGeneration(endpoint, status = "ok") {
  expect(calls).toHaveLength(1);
  await db.flushUsageQueue();
  expect(await db.getUsageHistory({ provider: node.id })).toMatchObject([{
    endpoint, status, tokens: { prompt_tokens: 19, completion_tokens: 2 },
  }]);
}

describe("native Chat accounting with media and a late usage frame (#4664)", () => {
  it.each([[true, false], [true, true], [false, false]])("keeps measured cache usage without adding an unsolicited trailer (stream=%s, request usage=%s)", async (stream, ask) => {
    const pool = await db.createProxyPool({ name: "native-chat", type: "vercel", proxyUrl: upstream.url.origin + chatPath, strictProxy: true });
    const account = await db.createProviderConnection({ provider: "openai", name: "native-chat", authType: "apikey",
      apiKey: "synthetic-local", providerSpecificData: { proxyPoolId: pool.id, strictProxy: true } });
    try {
      const url = "data:image/png;base64," + "AQID".repeat(16384);
      const response = await post(chatPath, {
        model: "openai/gpt-4.1", stream, ...(ask ? { stream_options: { include_usage: true } } : {}),
        messages: [{ role: "user", content: [{ type: "text", text: "Read this." }, { type: "image_url", image_url: { url } }] }],
      }, { accept: stream ? "text/event-stream" : "application/json" });
      expect(response.status).toBe(200);
      if (stream) {
        const lines = (await response.text()).split("\n").filter(line => line.startsWith("data: "));
        expect(lines.pop()).toBe("data: [DONE]");
        const frames = lines.map(line => JSON.parse(line.slice(6)));
        expect(frames.flatMap(frame => frame.choices).filter(choice => choice.finish_reason)).toMatchObject([{ finish_reason: "stop" }]);
        expect(frames.filter(frame => !frame.choices.length)).toMatchObject(ask ? [{ usage }] : []);
      } else {
        expect(await response.json()).toMatchObject({ choices: [{ message: { content: "two parts" } }], usage });
      }
      expect(calls).toHaveLength(1);
      expect(calls[0].body).toMatchObject({ stream: true, stream_options: { include_usage: true } });
      expect(calls[0].body.messages[0].content[1].image_url.url).toBe(url);
      await db.flushUsageQueue();
      const rows = (await db.getUsageHistory({ provider: "openai" })).filter(row => row.connectionId === account.id);
      expect(rows).toMatchObject([{ status: "ok", tokens: { prompt_tokens: 19, completion_tokens: 2, cached_tokens: 7 } }]);
      expect(rows[0].tokens).not.toHaveProperty("estimated");
    } finally {
      await db.deleteProviderConnection(account.id);
      await db.deleteProxyPool(pool.id);
    }
  });
});

describe("compatible node ownership over the public routes", () => {
  it("persists a full embedding endpoint as a base, then routes its original model through the renamed prefix", async () => {
    const created = await post("/api/provider-nodes", {
      type: "custom-embedding", name: "Local vectors", prefix: "vectors-old", baseUrl: `${upstream.url.origin}/v1///embeddings///`,
    });
    expect(created.status).toBe(201);
    node = (await created.json()).node;
    expect(node.baseUrl).toBe(`${upstream.url.origin}/v1`);
    const account = await post("/api/providers", { provider: node.id, name: "Vector account", apiKey: "synthetic-local-key" }, {
      host: "127.0.0.1", "x-kitsune-router-real-ip": "127.0.0.1", "x-kitsune-router-peer-token": "synthetic-loopback-peer",
    });
    expect(account.status).toBe(201);
    await db.addCustomModel({ providerAlias: node.prefix, id: "vendor/vector", type: "embedding" });
    const { GET } = await import("@/app/api/v1/models/[...model]/route.js");
    const vectors = async () => {
      const result = await GET(new Request("http://127.0.0.1/v1/models/embedding"), { params: { model: ["embedding"] } });
      return (await result.json()).data.filter(row => row.id.endsWith("/vendor/vector")).map(row => row.id);
    };
    expect(await vectors()).toEqual(["vectors-old/vendor/vector"]);
    const response = await update.PUT(new Request(`http://127.0.0.1/api/provider-nodes/${node.id}`, {
      method: "PUT", body: JSON.stringify({ ...node, prefix: "vectors-new", baseUrl: `${node.baseUrl}/embeddings/` }),
    }), { params: { id: node.id } });
    expect(await response.json()).toMatchObject({ node: { baseUrl: node.baseUrl, prefix: "vectors-new" } });
    expect(await vectors()).toEqual(["vectors-new/vendor/vector"]);
    const routed = await post("/v1/embeddings", { model: "vectors-new/vendor/vector", input: "sample" });
    expect(await routed.json()).toMatchObject({ data: [{ embedding: [0.5] }] });
    expect(calls).toMatchObject([{ path: "/v1/embeddings", body: { model: "vendor/vector", input: "sample" } }]);
    await db.flushUsageQueue();
  });

  it("preserves a strict relay, qualified selections and exclusions through a rename and API switch", async () => {
    await createNode("chat", false);
    const pool = await db.createProxyPool({ name: "node-rename", type: "vercel", proxyUrl: upstream.url.origin + responsesPath, strictProxy: true });
    try {
      const [active, parked] = await db.getProviderConnections({ provider: node.id });
      await db.updateProviderConnection(parked.id, { isActive: false });
      await db.updateProviderConnection(active.id, { providerSpecificData: {
        ...active.providerSpecificData, proxyPoolId: pool.id, strictProxy: true, enabledModels: [`${node.prefix}/vendor/selected`],
      } });
      await db.addCustomModel({ providerAlias: node.prefix, id: "auto", caps: { vision: true } });
      await db.setModelAlias("auto", `${node.id}/auto`);
      await db.addCustomModel({ providerAlias: node.prefix, id: "blocked" });
      await db.disableModels(node.prefix, ["blocked"]);
      const { GET } = await import("@/app/api/v1/models/route.js");
      const catalog = async () => (await (await GET()).json()).data.filter(row =>
        [node.id, node.prefix, "renamed-pool"].includes(row.owned_by));
      expect((await catalog()).map(row => row.id).sort()).toEqual([`${node.prefix}/auto`, `${node.prefix}/vendor/selected`]);
      const change = await update.PATCH(new Request(`http://127.0.0.1/api/provider-nodes/${node.id}`, {
        method: "PATCH", body: JSON.stringify({
          prefix: "renamed-pool", apiType: "responses", baseUrl: "http://127.0.0.1:9/tenant/v2///responses///", updatedAt: node.updatedAt,
        }),
      }), { params: { id: node.id } });
      expect(await change.json()).toMatchObject({ node: { id: node.id, baseUrl: "http://127.0.0.1:9/tenant/v2", prefix: "renamed-pool" } });
      const current = await catalog();
      expect(current.map(row => row.id).sort()).toEqual(["renamed-pool/auto", "renamed-pool/vendor/selected"]);
      expect(current.find(row => row.id === "renamed-pool/auto")?.capabilities.vision).toBe(true);
      for (const prefix of ["renamed-pool", node.id]) {
        expect((await post(chatPath, { model: `${prefix}/blocked`, messages, stream: false })).status).toBe(403);
      }
      expect(calls).toEqual([]);
      const response = await post(chatPath, { model: "renamed-pool/auto", messages, stream: false });
      expect(await response.json()).toMatchObject({ model: "renamed-pool/auto", choices: [{ message: { content: "two parts" } }] });
      expect(calls).toMatchObject([{
        path: responsesPath, upstreamPath: "/tenant/v2/responses", target: "http://127.0.0.1:9", body: { model: "auto" },
      }]);
      const bare = await post(chatPath, { model: "auto", messages, stream: false });
      expect(await bare.json()).toMatchObject({ choices: [{ message: { content: "two parts" } }] });
      expect(calls[1]).toMatchObject({ upstreamPath: "/tenant/v2/responses", body: { model: "auto" } });
      expect((await db.getProviderConnectionById(parked.id)).isActive).toBe(false);
      await db.flushUsageQueue();
      expect(await db.getUsageHistory({ provider: node.id })).toMatchObject([{ connectionId: active.id }, { connectionId: active.id }]);
      await db.deleteProviderNode(node.id);
      expect(await catalog()).toEqual([]);
      expect(await db.getDisabledModels()).toEqual({});
      expect((await db.getProxyPoolById(pool.id)).isActive).toBe(true);
    } finally {
      await db.deleteModelAlias("auto");
      await db.deleteProxyPool(pool.id);
    }
  });
});

describe("OpenAI-compatible per-node streaming over loopback HTTP (#6191)", () => {
  it.each(["chat", "responses"])("returns JSON with terminal usage for an omitted stream field on %s", async apiType => {
    await createNode(apiType, true);
    const chat = apiType === "chat";
    const endpoint = chat ? chatPath : responsesPath;
    const model = `${node.prefix}/reasoner`;
    const response = await post(endpoint, { model, ...(chat ? { messages } : { input: "Reply briefly." }) });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    const result = await response.json();
    expect(result.model).toBe(model);
    if (chat) {
      expect(result).toMatchObject({ object: "chat.completion", choices: [{ message: { content: "two parts" } }], usage });
      expect(calls[0].body.stream_options).toMatchObject({ include_usage: true });
    } else {
      expect(result).toMatchObject({ object: "response", status: "completed", output: [{ content: [{ text: "two parts" }] }], usage: responseUsage });
      expect(calls[0].body).not.toHaveProperty("stream_options");
    }
    expect(calls[0]).toMatchObject({ path: endpoint, accept: "text/event-stream", body: { model: "reasoner", stream: true } });
    await expectOneGeneration(endpoint);
  });

  it("uses a node edit for the next request and keeps a non-interactive client's explicit JSON mode", async () => {
    await createNode("chat", false);
    await db.getProviderConnections({ provider: node.id, isActive: true });
    const changes = await update.PATCH(new Request(`http://127.0.0.1/api/provider-nodes/${node.id}`, {
      method: "PATCH", body: JSON.stringify({ forceStream: true, apiType: "responses" }),
    }), { params: { id: node.id } });
    expect(changes.status).toBe(200);
    const response = await post(chatPath, { model: `${node.prefix}/reasoner`, stream: false, messages }, { "user-agent": "deepseek-tui" });
    expect(await response.json()).toMatchObject({ choices: [{ message: { content: "two parts" } }], usage: { prompt_tokens: 19, completion_tokens: 2 } });
    expect(calls[0]).toMatchObject({ path: responsesPath, accept: "text/event-stream", body: { stream: true } });
    await expectOneGeneration(chatPath);
  });

  it.each(["chat", "responses"])("keeps %s SSE for a streaming client", async apiType => {
    await createNode(apiType, true);
    const chat = apiType === "chat";
    const endpoint = chat ? chatPath : responsesPath;
    const response = await post(endpoint, { model: `${node.prefix}/reasoner`, stream: true,
      ...(chat ? { messages, stream_options: { include_usage: true } } : { input: "Reply briefly." }) }, { accept: "text/event-stream" });
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const wire = await response.text();
    expect(wire).toContain(chat ? "chat.completion.chunk" : "event: response.completed");
    expect(wire).toContain(chat ? "[DONE]" : "two parts");
    expect(wire).not.toContain("stream_disconnected");
    expect(calls[0].body.stream).toBe(true);
    await expectOneGeneration(endpoint);
  });

  it.each([["chat", undefined], ["chat", false], ["responses", false]])("keeps %s opt-in (%s) under node control, not caller control", async (apiType, forceStream) => {
    await createNode(apiType, forceStream);
    const response = await post(chatPath, { model: `${node.prefix}/reasoner`, messages, stream: false,
      forceStream: true, providerSpecificData: { forceStream: true } });
    expect((await response.json()).choices[0].message.content).toBe("two parts");
    expect(calls[0].body.stream).toBe(false);
    expect(calls[0].body).not.toHaveProperty("forceStream");
    expect(calls[0].body).not.toHaveProperty("providerSpecificData");
    expect(calls[0].body).not.toHaveProperty("stream_options");
    expect(calls[0].accept).not.toBe("text/event-stream");
    await expectOneGeneration(chatPath);
  });

  it("accepts a plain JSON answer when an upstream ignores the forced stream, without resending", async () => {
    await createNode("chat", true);
    const response = await post(chatPath, { model: `${node.prefix}/ignores-stream`, messages, stream: false });
    expect(await response.json()).toMatchObject({ choices: [{ message: { content: "two parts" } }], usage });
    expect(calls[0].body.stream).toBe(true);
    await expectOneGeneration(chatPath);
  });

  it("does not replay an accepted but unfinished SSE generation on another account or combo seat", async () => {
    await createNode("chat", true);
    await db.createCombo({ name: "unfinished-stream", models: [`${node.prefix}/unfinished`, `${node.prefix}/alternate`] });
    const response = await post(chatPath, { model: "unfinished-stream", messages, stream: false });
    expect(response.status).toBe(502);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.json()).toHaveProperty("error");
    await expectOneGeneration(chatPath, "error");
  });

  it("never applies the node's chat policy to embeddings", async () => {
    await createNode("chat", true);
    const response = await post("/v1/embeddings", { model: `${node.prefix}/vector`, input: "example" });
    expect(await response.json()).toMatchObject({ data: [{ embedding: [0.5] }] });
    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe("/v1/embeddings");
    expect(calls[0].body).not.toHaveProperty("stream");
    expect(calls[0].body).not.toHaveProperty("forceStream");
  });
});
