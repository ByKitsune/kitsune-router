import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import DevinCliExecutor from "../../open-sse/executors/devin-cli.js";
import { resolveDevinBin } from "../../open-sse/services/devinClient.js";
import { extractResponseError } from "../../open-sse/translator/concerns/responseError.js";
import { ACCESS_DECISION } from "../../open-sse/services/providerAccess.js";
import { STREAM_FIRST_CHUNK_TIMEOUT_MS } from "../../open-sse/config/runtimeConfig.js";

const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
const options = { model: "fixture", body: { messages: [{ role: "user", content: "question" }] }, credentials: {} };
const withTool = { ...options.body, tools: [{ type: "function", function: { name: "mcp_weather", parameters: { type: "object" } } }] };
const run = overrides => new DevinCliExecutor().execute({ ...options, ...overrides });
const events = text => text.split("\n").filter(line => line.startsWith("data: {")).map(line => JSON.parse(line.slice(6)));
function peer() {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdin.end = vi.fn();
  child.kill = vi.fn(() => { child.killed = true; });
  const writes = [];
  const send = msg => child.stdout.emit("data", Buffer.from(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\n"));
  const update = (update, sessionId = "current") => send({ method: "session/update", params: { sessionId, update } });
  let submitted;
  const prompt = new Promise(resolve => { submitted = resolve; });
  child.stdin.write = value => {
    const msg = JSON.parse(value);
    writes.push(msg);
    if (msg.method === "initialize") send({ id: msg.id, result: { protocolVersion: 1 } });
    if (msg.method === "session/new") send({ id: msg.id, result: { sessionId: "current" } });
    if (msg.method === "session/prompt") submitted(msg.id);
    return true;
  };
  spawn.mockReturnValueOnce(child);
  return { child, writes, send, update, prompt };
}
let workspace;
beforeEach(() => {
  spawn.mockReset();
  vi.stubEnv("DEVIN_MCP_SERVERS", "");
  vi.stubEnv("CLI_DEVIN_BIN", process.execPath);
  workspace = mkdtempSync(path.join(tmpdir(), "kitsune-acp-workspace-"));
  vi.stubEnv("KITSUNE_ROUTER_DEVIN_WORKSPACE", workspace);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  rmSync(workspace, { recursive: true, force: true });
});

describe("local ACP admission and cleanup", () => {
  it("distinguishes passive installation from an authorized workspace without returning host paths or starting the agent", async () => {
    const { GET } = await import("@/app/api/cli-tools/devin-settings/route.js");
    const response = await GET();
    expect(response.headers.get("cache-control")).toContain("no-store");
    const body = await response.json();
    expect(body).toMatchObject({ installed: true, workspaceConfigured: true });
    expect(JSON.stringify(body)).not.toContain(workspace);
    expect(JSON.stringify(body)).not.toContain(process.execPath);
    vi.stubEnv("KITSUNE_ROUTER_DEVIN_WORKSPACE", undefined);
    expect(await (await GET()).json()).toMatchObject({ installed: true, workspaceConfigured: false });
    vi.stubEnv("CLI_DEVIN_BIN", path.join(workspace, "absent"));
    expect(await (await GET()).json()).toMatchObject({ installed: false });
    expect(spawn).not.toHaveBeenCalled();
  });

  it("discovers an absolute executable passively and refuses an invalid override rather than trying PATH", async () => {
    expect(resolveDevinBin()).toBe(realpathSync(process.execPath));
    const file = path.join(workspace, "not-executable");
    writeFileSync(file, "fixture", { mode: 0o600 });
    for (const candidate of [file, workspace, "./devin", path.join(workspace, "missing")]) {
      vi.stubEnv("CLI_DEVIN_BIN", candidate);
      expect(resolveDevinBin()).toBeNull();
      await expect(run()).rejects.toThrow(/executable is unavailable/);
    }
    expect(spawn).not.toHaveBeenCalled();
  });
  it.each(["missing", "relative", "unavailable", "shared temporary root", "body conflict", "metadata conflict"])(
    "rejects a %s workspace before spawn without logging a filesystem path", async kind => {
      if (kind === "missing") vi.stubEnv("KITSUNE_ROUTER_DEVIN_WORKSPACE", undefined);
      if (kind === "relative") vi.stubEnv("KITSUNE_ROUTER_DEVIN_WORKSPACE", ".");
      if (kind === "unavailable") vi.stubEnv("KITSUNE_ROUTER_DEVIN_WORKSPACE", path.join(workspace, "absent"));
      if (kind === "shared temporary root") vi.stubEnv("KITSUNE_ROUTER_DEVIN_WORKSPACE", tmpdir());
      const body = { ...withTool };
      if (kind === "body conflict") body.cwd = tmpdir();
      if (kind === "metadata conflict") body.metadata = { working_directory: tmpdir() };
      const failure = await run({ body }).catch(error => error);
      expect(failure.message).toContain("[ProxyFetch]");
      expect(failure.message).not.toContain(tmpdir());
      expect(spawn).not.toHaveBeenCalled();
    });
  it("rejects a source workspace conflict even when the translated request discarded the original field", async () => {
    const originalBody = { input: "question", metadata: { cwd: tmpdir() } };
    await expect(run({ body: { ...options.body, cwd: workspace }, originalBody })).rejects.toThrow(/does not match/);
    expect(spawn).not.toHaveBeenCalled();
  });
  it("allows matching explicit workspaces without returning the filesystem path in request details", async () => {
    const { prompt, send } = peer();
    const result = await run({ body: { ...options.body, cwd: workspace }, originalBody: { working_directory: workspace } });
    send({ id: await prompt, result: { text: "answer", stopReason: "end_turn" } });
    expect(await result.response.text()).toContain("answer");
    expect(JSON.stringify(result.transformedBody)).not.toContain(workspace);
  });
  it("does not start a subprocess for an already-cancelled caller", async () => {
    const reason = new Error("caller cancelled");
    await expect(run({ signal: AbortSignal.abort(reason), body: withTool })).rejects.toBe(reason);
    expect(spawn).not.toHaveBeenCalled();
  });
  it.each([{ proxyPoolId: "unresolved" }, { strictProxy: true }, { vercelRelayUrl: "https://relay.invalid" },
    { connectionProxyEnabled: true, connectionProxyUrl: "https://private:secret@proxy.invalid" }])("rejects an unenforceable account route before spawning: %j", async providerSpecificData => {
    const failure = await run({ credentials: { providerSpecificData } }).catch(error => error);
    expect(failure.message).toContain("[ProxyFetch]");
    expect(failure.message).not.toContain("secret");
    expect(spawn).not.toHaveBeenCalled();
  });
  it("stops a paused connection after handshake without submitting the prompt", async () => {
    const { writes, child } = peer();
    const checkAdmission = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const { response } = await run({ checkAdmission });
    expect(events(await response.text())).toMatchObject([{ error: { code: "stale_connection" } }]);
    expect(writes.map(msg => msg.method)).toEqual(["initialize", "session/new"]);
    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
  });
  it.each(["abort", "cancel"])("on %s releases private MCP state, refuses late permissions and kills an uncooperative process", async mode => {
    vi.useFakeTimers();
    const caller = new AbortController();
    const { child, prompt, writes, send } = peer();
    const { response } = await run({ signal: caller.signal, body: withTool });
    await prompt;
    const dir = spawn.mock.calls[0][2].env.XDG_CONFIG_HOME;
    expect(existsSync(dir)).toBe(true);
    const reader = response.body.getReader();
    const pending = reader.read();
    const reason = new Error("caller left");
    if (mode === "abort") { caller.abort(reason); await expect(pending).rejects.toBe(reason); }
    else { await reader.cancel(reason); expect((await pending).done).toBe(true); }
    send({ id: 77, method: "session/request_permission", params: { options: [{ kind: "allow_once", optionId: "ignored" }] } });
    expect(writes.some(msg => msg.id === 77)).toBe(false);
    expect(existsSync(dir)).toBe(false);
    expect(child.kill).toHaveBeenCalledWith("SIGTERM");
    vi.advanceTimersByTime(2000);
    expect(child.kill).toHaveBeenLastCalledWith("SIGKILL");
    child.emit("close", 1);
    expect(child.stdin.end).toHaveBeenCalledOnce();
  });
  it("closes a stalled bootstrap and ignores subsequent close/error notifications", async () => {
    vi.useFakeTimers();
    const { child, prompt } = peer();
    const { response } = await run();
    await prompt;
    vi.advanceTimersByTime(STREAM_FIRST_CHUNK_TIMEOUT_MS);
    child.emit("error", new Error("private detail"));
    child.emit("close", 1);
    expect(events(await response.text())).toMatchObject([{ error: { status: 504, code: "stream_stall_timeout" } }]);
    expect(child.kill).toHaveBeenCalledOnce();
  });
});

describe("ACP terminal authority", () => {
  it.each([0, 1])("never converts a process exit (%i) after partial text to a successful finish", async status => {
    const { child, prompt, update } = peer();
    const { response } = await run();
    await prompt;
    update({ sessionUpdate: "agent_message_chunk", content: { text: "prefix" } });
    child.emit("close", status);
    const text = await response.text();
    expect(text).toContain("prefix");
    expect(text).not.toContain('"finish_reason":"stop"');
    expect(events(text).at(-1).error.code).toBe("stream_disconnected");
    expect(response.headers.get("x-should-retry")).toBe("false");
  });
  it.each([["max_tokens", "length"], ["refusal", "content_filter"], ["end_turn", "stop"]])("preserves %s, measured zero and split UTF-8, not context-window occupancy", async (stopReason, finish) => {
    const { child, prompt, send, update } = peer();
    const { response } = await run();
    const id = await prompt;
    send({ id: id + 1, result: { text: "unrelated", stopReason: "end_turn" } });
    update({ sessionUpdate: "agent_message_chunk", content: "other session" }, "other");
    update({ sessionUpdate: "usage_update", used: 9999, size: 65536 });
    const line = Buffer.from(JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: {
      sessionId: "current", update: { sessionUpdate: "agent_message_chunk", content: { text: "naïve" } },
    } }) + "\n");
    for (const byte of line) child.stdout.emit("data", Buffer.from([byte]));
    send({ id, result: { text: "naïve", stopReason, usage: { input_tokens: 0, output_tokens: 4, total_tokens: 4 } } });
    const frames = events(await response.text());
    expect(frames.flatMap(frame => frame.choices).map(choice => choice.delta.content).join("")).toBe("naïve");
    expect(frames.at(-1).choices[0].finish_reason).toBe(finish);
    expect(frames.at(-1).usage).toEqual({ prompt_tokens: 0, completion_tokens: 4, total_tokens: 4 });
  });
  it("retains only measured cumulative counts when an active agent is aborted", async () => {
    const { prompt, update } = peer();
    const caller = new AbortController();
    const observed = vi.fn();
    const { response } = await run({ signal: caller.signal, onUsageObserved: observed });
    await prompt;
    update({ sessionUpdate: "usage_update", used: 4000, size: 8000 });
    update({ sessionUpdate: "agent_message_chunk", content: "partial", usage: { prompt_tokens: 3, completion_tokens: 2, note: "private" } });
    const reader = response.body.getReader();
    const frame = events(new TextDecoder().decode((await reader.read()).value))[0];
    expect(frame.usage).toMatchObject({ prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 });
    const reason = new Error("caller stopped");
    caller.abort(reason);
    await expect(reader.read()).rejects.toBe(reason);
    expect(observed).toHaveBeenCalledOnce();
    expect(observed.mock.calls[0][0]).toMatchObject({ prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 });
    expect(JSON.stringify(observed.mock.calls)).not.toContain("private");
  });
  it("does not double-count an unstreamed result in its labeled estimate", async () => {
    const { prompt, send } = peer();
    const { response } = await run();
    send({ id: await prompt, result: { text: "abcd", stopReason: "end_turn" } });
    const { usage } = events(await response.text()).at(-1);
    expect(usage).toMatchObject({ estimated: true, completion_tokens: 1 });
    expect(usage.total_tokens).toBe(usage.prompt_tokens + 1);
  });
  it("preserves a verified in-band restriction and usage, never stdout diagnostics or stderr", async () => {
    const log = { info: vi.fn(), debug: vi.fn() };
    const { prompt, child, send } = peer();
    const { response } = await run({ log });
    await prompt;
    child.stderr.emit("data", Buffer.from("private stderr"));
    send({ method: "_cognition.ai/agent_stopped", params: { cause: "error", error: { code: "account_suspended", message: "private user" },
      usage: { total_tokens: 8, prompt_tokens_details: { private: "private detail" } } } });
    const text = await response.text();
    expect(text + JSON.stringify(log.debug.mock.calls)).not.toContain("private");
    const failure = extractResponseError(events(text)[0], "devin-cli");
    expect(failure.error[ACCESS_DECISION]).toBe("account_suspended");
    expect(failure.usage).toMatchObject({ total_tokens: 8, token_counts_partial: true });
  });
  it("treats malformed UTF-8 inside an ACP record as an error, never runnable tool arguments", async () => {
    const { prompt, child } = peer();
    const { response } = await run({ body: withTool });
    await prompt;
    child.stdout.emit("data", Buffer.concat([Buffer.from('{"bad":"'), Buffer.from([255]), Buffer.from('"}\n')]));
    expect(events(await response.text())).toMatchObject([{ error: { code: "agent_protocol_error" } }]);
  });
  it("does not reuse an earlier result for a later call to the same MCP tool", async () => {
    const { spawnSync } = await vi.importActual("node:child_process");
    const { prompt, update } = peer();
    const body = { ...withTool, messages: [
      { role: "assistant", tool_calls: [{ id: "prior", function: { name: "mcp_weather", arguments: '{"city":"Paris"}' } }] },
      { role: "tool", tool_call_id: "prior", content: "prior-result" },
      { role: "user", content: "How about London?" },
    ] };
    const { response } = await run({ body });
    await prompt;
    const config = path.join(spawn.mock.calls[0][2].env.XDG_CONFIG_HOME, "devin", "config.json");
    const { clientTools } = JSON.parse(readFileSync(config, "utf8")).mcpServers;
    // Execute only the generated, inert stdio bridge, never the local agent.
    const reply = spawnSync(process.execPath, ["--no-env-file", ...clientTools.args], {
      env: clientTools.env, cwd: workspace, timeout: 2000, encoding: "utf8",
      input: JSON.stringify({ jsonrpc: "2.0", method: "tools/call", id: 41, params: { name: "mcp_weather", arguments: { city: "London" } } }) + "\n",
    });
    update({ sessionUpdate: "tool_call", toolCallId: "new", title: "Calling mcp_weather from clientTools", rawInput: { city: "London" } });
    const text = await response.text();
    expect(reply.status).toBe(0);
    expect(JSON.parse(reply.stdout)).toMatchObject({ id: 41, result: { isError: true } });
    expect(reply.stdout + text).not.toContain("prior-result");
    expect(events(text)[0].choices[0].delta.tool_calls[0]).toMatchObject({ id: "new", function: { name: "mcp_weather", arguments: '{"city":"London"}' } });
  });
  it("does not pair a client result to the wrong call ID", async () => {
    const messages = [
      { role: "assistant", tool_calls: [{ id: "first", function: { name: "mcp_weather", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "other", content: "mispaired" },
    ];
    await expect(run({ body: { ...withTool, messages } })).rejects.toMatchObject({ code: "unsupported_parameter", param: "messages" });
    expect(spawn).not.toHaveBeenCalled();
  });
  it.each(["unbound", "changed title"])("refuses a tool update with %s rather than handing off its arguments", async kind => {
    const { prompt, update, send } = peer();
    const { response } = await run({ body: withTool });
    await prompt;
    update({ sessionUpdate: "tool_call", toolCallId: "id", title: "Calling mcp_weather from clientTools" });
    const input = { sessionUpdate: "tool_call_update", toolCallId: "id", rawInput: { city: "London" } };
    if (kind === "unbound") send({ method: "session/update", params: { update: input } });
    else update({ ...input, title: "Other tool" });
    const text = await response.text();
    expect(events(text)[0].error.code).toBe("agent_protocol_error");
    expect(text).not.toMatch(/London|tool_calls/);
  });
  it.each(["valid", "undeclared", "invalid", "disabled"])("ties a %s client-tool handoff to the declared name and the live session", async kind => {
    const { prompt, update } = peer();
    const body = kind === "disabled" ? { ...withTool, tool_choice: "none" } : withTool;
    const { response } = await run({ body });
    await prompt;
    const name = kind === "undeclared" ? "mcp_unavailable" : "mcp_weather";
    update({ sessionUpdate: "tool_call", toolCallId: "id", title: `Calling ${name} from clientTools` });
    update({ sessionUpdate: "tool_call_update", toolCallId: "id", rawInput: kind === "invalid" ? "{" : { city: "London" } });
    const text = await response.text();
    if (kind === "valid") {
      expect(events(text)[0].choices[0].delta.tool_calls[0]).toMatchObject({ id: "id", function: { name: "mcp_weather", arguments: '{"city":"London"}' } });
      expect(events(text).at(-1).choices[0].finish_reason).toBe("tool_calls");
    } else {
      expect(text).not.toContain("tool_calls");
      expect(events(text)[0].error.code).toBe("agent_protocol_error");
    }
  });
});
