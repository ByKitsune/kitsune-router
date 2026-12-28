import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { requestLogContext } from "open-sse/utils/requestLogContext.js";

const upstream = vi.hoisted(() => vi.fn());
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: upstream }));
vi.mock("../../open-sse/providers/declaredCaps.js", () => ({ getDeclaredModelCaps: async () => undefined }));
vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest() {}, appendRequestLog: async () => {}, saveRequestDetail: async () => {},
  enqueueRequestUsage: async entry => ({ accepted: true, eventId: entry.eventId }),
}));

const key = Symbol.for("kitsunerouter.requestLogQueue");
const previous = Object.getOwnPropertyDescriptor(globalThis, key);
const model = "gpt-6.1-sol";
let directory, log, handleChatCore, flushRequestLogs;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "kitsune-dispatch-logs-"));
  delete globalThis[key];
  vi.stubGlobal("_consoleLogBufferState", undefined);
  vi.stubEnv("ENABLE_REQUEST_LOGS", "true");
  vi.stubEnv("KITSUNE_ROUTER_REQUEST_LOG_MAX_BYTES", "");
  vi.stubEnv("LOG_LEVEL", "INFO");
  vi.stubEnv("DATA_DIR", directory);
  vi.resetModules();
  for (const method of ["info", "log", "warn", "error"]) vi.spyOn(console, method).mockImplementation(() => {});
  log = await import("@/sse/utils/logger.js");
  ({ handleChatCore } = await import("open-sse/handlers/chatCore.js"));
  ({ flushRequestLogs } = await import("open-sse/utils/requestLogger.js"));
});

beforeEach(() => {
  vi.clearAllMocks();
  upstream.mockImplementation(async (_url, init) => {
    const body = JSON.parse(init.body);
    const headers = { "x-request-id": "foreign-canary", "set-cookie": "private-canary" };
    if (body.service_tier === "priority") {
      return Response.json({ error: { message: "Invalid parameter" } }, { status: 400, headers });
    }
    return Response.json({ id: "resp_offline", object: "response", status: "completed", model,
      output: [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "answer-canary" }] }],
      usage: { input_tokens: 5, output_tokens: 1, total_tokens: 6 },
    }, { headers });
  });
});

afterAll(async () => {
  await flushRequestLogs?.({ stop: true });
  if (previous) Object.defineProperty(globalThis, key, previous);
  else delete globalThis[key];
  vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.resetModules();
  await rm(directory, { recursive: true, force: true });
});

function send(requestId, service_tier, effort, logger = log, selected = model) {
  const body = { model: selected, stream: false, service_tier, reasoning_effort: effort,
    messages: [{ role: "user", content: "prompt-canary" }] };
  return requestLogContext.run({ requestId, attempt: 2 }, () => handleChatCore({
    modelInfo: { provider: "codex", model: selected }, body, credentials: { accessToken: "auth-canary" },
    connectionId: "offline", log: logger, sourceFormatOverride: "openai",
    clientRawRequest: { body, serverRequestId: requestId, endpoint: "/v1/chat/completions", headers: { authorization: "client-canary" } },
  }));
}

it("distinguishes final Codex controls and HTTP failures per concurrent request without exposing bodies or headers", async () => {
  const [paid, standard] = await Promise.all([send("paid", "fast", "max"), send("standard", "default")]);
  expect(paid.status).toBe(400);
  expect(standard.success).toBe(true);
  expect(await standard.response.text()).toContain("answer-canary");
  const wire = upstream.mock.calls.map(([, init]) => JSON.parse(init.body));
  expect(wire).toContainEqual(expect.objectContaining({ service_tier: "priority", reasoning: expect.objectContaining({ effort: "max" }) }));
  expect(wire.find(body => !body.service_tier).reasoning.effort).toBe("low");
  const lines = console.info.mock.calls.flat().filter(line => line.includes("[WIRE]"));
  expect(lines).toHaveLength(2);
  expect(lines.find(line => line.startsWith("[request_id=paid] [attempt=2]"))).toContain("service_tier=priority reasoning.effort=max | dispatch_status=400");
  expect(lines.find(line => line.startsWith("[request_id=standard] [attempt=2]"))).toContain("service_tier=omitted reasoning.effort=low | dispatch_status=200");
  expect(await flushRequestLogs()).toMatchObject({ drained: true, dropped: 0, errors: 0 });
  const root = join(directory, "logs");
  const records = await Promise.all((await readdir(root)).map(async session =>
    JSON.parse(await readFile(join(root, session, "4_req_target.json"), "utf8"))));
  expect(records.find(row => row.requestId === "paid").response).toEqual({ status: 400, "content-type": "application/json" });
  expect(records.find(row => row.requestId === "standard").response.status).toBe(200);
  const consoleOutput = [console.info, console.log, console.warn, console.error].flatMap(method => method.mock.calls.flat());
  expect(JSON.stringify([records, consoleOutput])).not.toContain("canary");
});

it("reports the actual max effort selected by a Codex model suffix rather than a stale lower level", async () => {
  const result = await send("suffix", "default", undefined, log, "gpt-5.6-sol(max)");
  expect(result.success).toBe(true);
  expect(await result.response.text()).toContain("answer-canary");
  expect(JSON.parse(upstream.mock.calls[0][1].body).reasoning.effort).toBe("max");
  const line = console.info.mock.calls.flat().find(entry => entry.includes("[WIRE]"));
  expect(line).toContain("reasoning.effort=max");
});

it("does not warn about an Antigravity tier's normal canonical modelVersion", async () => {
  upstream.mockImplementation(async () => Response.json({ response: {
    modelVersion: "gemini-3.8-flash-n",
    candidates: [{ content: { role: "model", parts: [{ text: "reply" }] }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 },
  } }));
  const selected = "gemini-3.8-flash-high";
  const dispatch = () => handleChatCore({
    modelInfo: { provider: "antigravity", model: selected },
    body: { model: `ag/${selected}`, messages: [{ role: "user", content: "prompt-canary" }], stream: false },
    sourceFormatOverride: "openai", log, connectionId: "offline",
    credentials: { projectId: "offline-project", accessToken: "offline-token", connectionId: "offline" },
  });
  const replies = await Promise.all([dispatch(), dispatch()]);
  for (const reply of replies) expect(await reply.response.text()).toContain("reply");
  expect(upstream).toHaveBeenCalledTimes(2);
  for (const [, init] of upstream.mock.calls) expect(JSON.parse(init.body).model).toBe(selected);
  expect(console.warn).not.toHaveBeenCalled();
});

it("never turns a post-dispatch diagnostic failure into a second provider request", async () => {
  const result = await send("failure", "default", "low", { ...log, codexDispatch() { throw new Error("unavailable sink"); } });
  expect(result.success).toBe(true);
  expect(await result.response.text()).toContain("answer-canary");
  expect(upstream).toHaveBeenCalledOnce();
});
