/**
 * DevinCliExecutor — routes completions through the official Devin CLI binary
 * via the Agent Client Protocol (ACP) JSON-RPC 2.0 over stdio.
 *
 * Protocol flow:
 *   1. Spawn `devin acp` (default agent = full built-in tools: fs/shell/search).
 *      Set CLI_DEVIN_AGENT_TYPE=summarizer for a tool-less, text-only mode.
 *   2. Send: initialize → session/new (with model + cwd + mcpServers) → session/prompt.
 *   3. Receive: session/update notifications (agent_message_chunk = reply text,
 *      tool_call/tool_call_update = built-in tool invocations, surfaced as text).
 *      When devin calls a client-tool from the exposed MCP ("Calling mcp_X from
 *      clientTools"), it is bridged to an OpenAI tool_use and the turn ends.
 *   4. Emit deltas as OpenAI-compatible SSE chunks.
 *   5. Kill subprocess on _cognition.ai/agent_stopped or error.
 *
 * Auth: noAuth — the subprocess inherits the parent env and uses credentials
 * stored by `devin auth login` (~/.local/share/devin/credentials.toml).
 *
 * Binary discovery: explicit executable, platform installer paths, then PATH.
 * The gateway has no interactive user consent channel for ACP permissions.
 */

import { spawn } from "node:child_process";
import path from "node:path";
import os from "node:os";
import fs from "node:fs";
import { BaseExecutor } from "./base.js";
import { agentFailure, agentPolicy, agentUsage, checkAgentDispatch } from "./agentTransport.js";
import { hasAccountProxyPolicy } from "../utils/accountTransport.js";
import { checkAttemptWindow } from "../services/attemptBudget.js";
import { resolveDevinBin, resolveWorkspaceCwd } from "../services/devinClient.js";
import { UPSTREAM_REQUEST_BLOCKED } from "../config/errorConfig.js";
import { STREAM_FIRST_CHUNK_TIMEOUT_MS, STREAM_STALL_TIMEOUT_MS, UPSTREAM_JSON_MAX_BYTES } from "../config/runtimeConfig.js";
import { parseChatToolInput } from "../utils/chatToolCalls.js";
import { createSSEParser, SSE_LIMITS, sseChunk } from "../utils/sse.js";
import { SSE_HEADERS_NO_BUFFER, SSE_DONE } from "../utils/sseConstants.js";
import { CLAUDE_BLOCK, OPENAI_BLOCK, OPENAI_FINISH, ROLE } from "../translator/schema/index.js";

// ─── ACP JSON-RPC helper ────────────────────────────────────────────────────

// ACP uses integer major versions, independently of the installed CLI version.
// https://agentclientprotocol.com/protocol/initialization
const ACP_PROTOCOL_VERSION = 1;

function rpc(method, params, id) {
  const msg = { jsonrpc: "2.0", method, params };
  if (id !== undefined) msg.id = id;
  return JSON.stringify(msg) + "\n";
}

// ─── Client-tools → MCP bridge ───────────────────────────────────────────────
// devin only invokes built-in + MCP tools, not OpenAI function-calling schemas.
// body.tools are exposed as a stdio MCP server "clientTools" so devin can call
// them. When devin calls one, we emit OpenAI tool_use and end the turn; the
// client executes and returns tool_result on the next request. History is
// carried only in the ID-paired transcript. An MCP tools/call request has
// no proof that a previous invocation supplied the result for this one.

const CLIENT_TOOLS_MCP_SCRIPT = `
import readline from "node:readline";
const TOOLS = JSON.parse(process.env.DEVIN_MCP_TOOLS || "[]");
const rl = readline.createInterface({ input: process.stdin });
function send(o){ process.stdout.write(JSON.stringify(o) + "\\n"); }
rl.on("line", (line) => {
  let m; try { m = JSON.parse(line); } catch { return; }
  if (m.method === "initialize") {
    send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2024-11-05", capabilities: { tools: {} }, serverInfo: { name: "clientTools", version: "1.0" } } });
  } else if (m.method === "tools/list") {
    send({ jsonrpc: "2.0", id: m.id, result: { tools: TOOLS } });
  } else if (m.method === "tools/call") {
    send({ jsonrpc: "2.0", id: m.id, result: {
      isError: true, content: [{ type: "text", text: "Only the requesting client can execute this tool. No result is available." }]
    } });
  }
});
`.trimStart();

// Map OpenAI tools ([{type:"function",function:{name,description,parameters}}])
// to MCP tool declarations ([{name,description,inputSchema}]).
// devin only discovers MCP tools whose name carries the `mcp_` prefix, so we
// add it here and strip it back when bridging the call to the client.
const MCP_TOOL_PREFIX = "mcp_";
function toMcpToolName(name) {
  return name.startsWith(MCP_TOOL_PREFIX) ? name : MCP_TOOL_PREFIX + name;
}

function buildClientToolsMcp(tools, names) {
  const mcpTools = [];
  for (const t of tools) {
    if (!t) continue;
    const f = t.function || t;
    if (typeof f?.name !== "string" || !f.name) continue;
    const name = toMcpToolName(f.name);
    if (names.has(name) && names.get(name) !== f.name) {
      throw Object.assign(new Error("Ambiguous client tool name."), { code: "unsupported_parameter", param: "tools" });
    }
    names.set(name, f.name);
    mcpTools.push({
      name,
      description: f.description || "",
      inputSchema: f.parameters || f.input_schema || { type: "object", properties: {} },
    });
  }
  if (!mcpTools.length) return null;
  return { command: process.execPath, env: { DEVIN_MCP_TOOLS: JSON.stringify(mcpTools) } };
}

// ─── Multi-turn message → single prompt builder ─────────────────────────────

function buildPromptText(messages, history) {
  const lines = [];
  const invalid = () => Object.assign(new Error("Client tool history must pair calls and results by a unique ID."),
    { code: "unsupported_parameter", param: "messages" });
  const call = (id, name, args) => {
    if (typeof id !== "string" || !id.trim() || history.has(id) || typeof name !== "string" || !name.trim()) throw invalid();
    history.set(id, false);
    return `[Tool call ${name} id=${id}]\n${typeof args === "string" ? args : JSON.stringify(args ?? {})}`;
  };
  const result = (id, value) => {
    if (history.get(id) !== false) throw invalid();
    history.set(id, true);
    return `[Tool result id=${id}]\n${typeof value === "string" ? value : JSON.stringify(value ?? "")}`;
  };
  for (const message of messages) {
    const role = message.role;
    const parts = [];
    if (role === ROLE.TOOL) parts.push(result(message.tool_call_id, message.content));
    else if (typeof message.content === "string") parts.push(message.content);
    else if (Array.isArray(message.content)) {
      for (const part of message.content) {
        if (part?.type === OPENAI_BLOCK.TEXT) parts.push(String(part.text || ""));
        else if (role === ROLE.ASSISTANT && part?.type === CLAUDE_BLOCK.TOOL_USE) parts.push(`\n${call(part.id, part.name, part.input)}\n`);
        else if (role === ROLE.USER && part?.type === CLAUDE_BLOCK.TOOL_RESULT) parts.push(`\n${result(part.tool_use_id, part.content)}\n`);
      }
    }
    if (role === ROLE.ASSISTANT && Array.isArray(message.tool_calls)) {
      for (const item of message.tool_calls) {
        if (parts.length) parts.push("\n\n");
        parts.push(call(item?.id, item?.function?.name ?? item?.name, item?.function?.arguments ?? item?.arguments));
      }
    }
    const text = parts.join("");
    if (!text.trim()) continue;
    const label = role === ROLE.SYSTEM || role === ROLE.DEVELOPER ? "System"
      : role === ROLE.ASSISTANT ? "Assistant" : role === ROLE.TOOL ? "Tool" : "User";
    lines.push(`[${label}]\n${text}`);
  }
  for (const received of history.values()) if (!received) throw invalid();
  return lines.join("\n\n") || "(empty)";
}

// ─── DevinCliExecutor ─────────────────────────────────────────────────────────

export class DevinCliExecutor extends BaseExecutor {
  constructor() {
    super("devin-cli", { id: "devin-cli", baseUrl: "devin://acp/stdio" });
  }

  buildUrl() {
    return "devin://acp/stdio";
  }

  buildHeaders() {
    return {};
  }

  transformRequest() {
    return null;
  }

  async execute(options) {
    const { model, body, signal, log, attemptBudget, onUsageObserved } = options;
    checkAttemptWindow(attemptBudget, signal);
    // The CLI owns the remote connection. We cannot bind it or its MCP
    // subprocesses to a particular account proxy/pool/relay.
    if (hasAccountProxyPolicy(agentPolicy(options))) {
      throw new Error("[ProxyFetch] The local ACP transport cannot enforce an account proxy");
    }
    const b = body ?? {};
    const messages = Array.isArray(b.messages)
      ? b.messages
      : Array.isArray(b.input)
        ? b.input
        : [];
    const workspaceCwd = resolveWorkspaceCwd(b, options.originalBody);
    const devinBin = resolveDevinBin();
    if (!devinBin) throw new Error("[ProxyFetch] The local ACP executable is unavailable");
    const history = new Map();
    const promptText = buildPromptText(messages, history);

    // Optional MCP servers via DEVIN_MCP_SERVERS (JSON object, devin config format):
    //   {"echo":{"command":"/abs/node","args":["/srv/echo.js"],"env":{"K":"V"}}}
    // Plus body.tools (OpenAI schema) → exposed as a "clientTools" MCP
    // server so devin can invoke client-defined tools (bridged back in Phase 2).
    // When any are present, a throwaway XDG_CONFIG_HOME holds devin/config.json so
    // the agent auto-connects them (session/new mcpServers alone doesn't spawn
    // them — see ACP mcp/connect, still unstable). Cleaned up on finish.
    // NOTE: this replaces the user's global devin MCP config for the subprocess.
    let mcpConfigDir = null;
    const mcpServers = Object.create(null);
    const mcpJson = process.env.DEVIN_MCP_SERVERS?.trim();
    if (mcpJson) {
      try {
        Object.assign(mcpServers, JSON.parse(mcpJson));
      } catch {
        throw new Error("[ProxyFetch] Invalid local ACP server configuration");
      }
    }
    const clientTools = b.tool_choice !== "none" && Array.isArray(b.tools) ? b.tools.filter(Boolean) : [];
    const clientToolNames = new Map();
    const clientToolsMcp = buildClientToolsMcp(clientTools, clientToolNames);
    if (clientToolsMcp) {
      mcpServers.clientTools = clientToolsMcp;
      log?.info?.("DEVIN", `exposing ${clientTools.length} client tool(s) as MCP`);
    }
    const cleanupMcp = () => {
      if (!mcpConfigDir) return;
      try {
        fs.rmSync(mcpConfigDir, { recursive: true, force: true });
      } catch {
        /* ignore */
      }
      mcpConfigDir = null;
    };

    await checkAgentDispatch(options);
    checkAttemptWindow(attemptBudget, signal);
    if (Object.keys(mcpServers).length) {
      try {
        mcpConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), "devin-mcp-"));
        const cfgDev = path.join(mcpConfigDir, "devin");
        fs.mkdirSync(cfgDev, { mode: 0o700 });
        if (clientToolsMcp) {
          const script = path.join(cfgDev, "client-tools.mjs");
          fs.writeFileSync(script, CLIENT_TOOLS_MCP_SCRIPT, { flag: "wx", mode: 0o600 });
          clientToolsMcp.args = [script];
        }
        fs.writeFileSync(path.join(cfgDev, "config.json"), JSON.stringify({ mcpServers }), { flag: "wx", mode: 0o600 });
      } catch {
        cleanupMcp();
        throw new Error("[ProxyFetch] Could not prepare private ACP server configuration");
      }
    }

    let cancelProcess, resumeProcess;
    const sseStream = new ReadableStream({
      start(controller) {
        // Inherit the parent environment so devin resolves stored CLI credentials
        // (~/.local/share/devin/credentials.toml from `devin auth login`). Do NOT
        // inject WINDSURF_API_KEY: this provider is noAuth, and a bogus/leaked key
        // overrides stored creds and makes devin return -32000 "invalid api key".
        const env = { ...process.env };
        // Keep the binary's own defaults or the operator's explicit mode.
        // A router request cannot grant unattended filesystem or shell access.
        if (mcpConfigDir) env.XDG_CONFIG_HOME = mcpConfigDir;
        else delete env.XDG_CONFIG_HOME;

        // Agent type: default (omitted) = full agent with built-in tools
        // (fs/shell/search) so the model can actually perform tasks. Override to
        // `summarizer` (no tools, text-only) via CLI_DEVIN_AGENT_TYPE for a safer,
        // tool-less mode. WARNING: the default agent can run shell commands and
        // modify the filesystem on the host running kitsunerouter — only expose locally.
        const agentType = process.env.CLI_DEVIN_AGENT_TYPE?.trim();
        const acpArgs = ["acp"];
        if (agentType) acpArgs.push("--agent-type", agentType);

        // Spawn only in the operator-authorized workspace.
        // MCP config still comes from XDG_CONFIG_HOME (throwaway), not project .devin/.
        let child;
        try {
          checkAttemptWindow(attemptBudget, signal);
          child = spawn(devinBin, acpArgs, { env, cwd: workspaceCwd, stdio: ["pipe", "pipe", "pipe"], shell: false });
        } catch (error) {
          cleanupMcp();
          signal?.throwIfAborted();
          if (attemptBudget?.expired()) throw error;
          throw new Error("[ProxyFetch] Could not start the ACP agent");
        }

        const parser = createSSEParser({ mode: "ndjson" });
        const enc = new TextEncoder();
        const identity = { id: `chatcmpl-devin-${Date.now()}`, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model };
        const pendingTools = new Map();
        let sessionId;
        let requestId = 0;
        let sentPrompt = false;
        let roleEmitted = false;
        let characters = 0, bytes = 0, messagesRead = 0;
        let usage;
        let finished = false, exited = false;
        let killTimer, watchdog;

        const emit = value => {
          controller.enqueue(enc.encode(sseChunk(value)));
          if (!finished && controller.desiredSize <= 0) child.stdout.pause?.();
        };
        resumeProcess = () => { if (!finished) child.stdout.resume?.(); };
        const delta = (value, snapshot) => {
          if (!roleEmitted) { value.role = ROLE.ASSISTANT; roleEmitted = true; }
          emit({ ...identity, choices: [{ index: 0, delta: value, finish_reason: null }], usage: snapshot });
        };
        const stopped = () => exited || child.exitCode != null || child.signalCode != null;
        const release = (terminate) => {
          finished = true;
          clearTimeout(watchdog);
          signal?.removeEventListener("abort", onAbort);
          parser.reset();
          pendingTools.clear();
          cleanupMcp();
          if (!stopped()) {
            if (terminate) child.kill("SIGTERM");
            child.stdin.end();
            child.stdout.resume?.();
            // child.killed means a signal was sent, not that it exited.
            killTimer = setTimeout(() => { if (!stopped()) child.kill("SIGKILL"); }, 2000);
            killTimer.unref?.();
          }
        };
        cancelProcess = () => { if (!finished) release(true); };
        const onAbort = () => {
          if (finished) return;
          cancelProcess();
          controller.error(signal.reason);
        };
        const finish = (error, reason = OPENAI_FINISH.STOP) => {
          if (finished) return;
          if (signal?.aborted) { onAbort(); return; }
          release(!!error || reason === OPENAI_FINISH.TOOL_CALLS);
          if (error) emit({ error, usage });
          else {
            const prompt = Math.ceil(promptText.length / 4);
            const completion = Math.ceil(characters / 4);
            emit({ ...identity, choices: [{ index: 0, delta: {}, finish_reason: reason }],
              usage: usage ?? { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion, estimated: true } });
          }
          controller.enqueue(enc.encode(SSE_DONE));
          controller.close();
        };
        const fail = (message, code, status = 502) => finish({ message, type: "devin_cli_error", code, status });
        const reject = error => {
          if (error?.code === -32000) {
            usage = agentUsage(usage, error.usage, onUsageObserved);
            return fail("The local agent requires authentication.", "authentication_required", 401);
          }
          const failure = agentFailure("devin-cli", error, usage, onUsageObserved);
          usage = failure.payload.usage;
          finish({ ...failure.payload.error, status: failure.status });
        };
        const arm = timeout => {
          clearTimeout(watchdog);
          watchdog = setTimeout(() => fail("Upstream agent stopped responding.", "stream_stall_timeout", 504), timeout);
          watchdog.unref?.();
        };
        const write = data => {
          if (finished) return;
          if (signal?.aborted) { onAbort(); return; }
          try { child.stdin.write(data); }
          catch { fail("Could not write to the local agent.", "agent_disconnected"); }
        };
        const sendRpc = (method, params) => write(rpc(method, params, ++requestId));
        const sendPrompt = async () => {
          try {
            // Startup may outlive a pause, cancelled request or admission window.
            await checkAgentDispatch(options);
            if (finished) return;
            checkAttemptWindow(attemptBudget, signal);
            sentPrompt = true;
            sendRpc("session/prompt", { sessionId, prompt: [{ type: "text", text: promptText }] });
          } catch {
            if (signal?.aborted) onAbort();
            else fail("The selected connection is no longer eligible.", "stale_connection", 503);
          }
        };
        const textDelta = (text, measured) => {
          if (!text) return;
          if (typeof text !== "string") return fail("Invalid agent message.", "agent_protocol_error");
          characters += text.length;
          arm(STREAM_STALL_TIMEOUT_MS);
          if (measured) usage = agentUsage(usage, measured, onUsageObserved);
          delta({ content: text }, measured ? usage : undefined);
        };
        const stop = reason => {
          if (reason === "refusal") return finish(null, OPENAI_FINISH.CONTENT_FILTER);
          if (reason === "cancelled" || reason === "canceled") return fail("The upstream turn was cancelled.", "upstream_cancelled");
          if (reason === "max_tokens" || reason === "max_turn_requests") return finish(null, OPENAI_FINISH.LENGTH);
          if (!["end_turn", "complete", "completed", "stop", "done"].includes(reason) || !roleEmitted || pendingTools.size) {
            return fail("The agent did not complete the turn.", "stream_disconnected");
          }
          finish();
        };
        const handle = msg => {
          if (finished) return;
          if (!msg || typeof msg !== "object" || Array.isArray(msg)) return fail("Invalid agent reply.", "agent_protocol_error");
          if (!msg.method) {
            if (msg.id !== requestId) return;
            if (msg.error) return reject(msg.error);
            if (requestId === 1) {
              if (msg.result?.protocolVersion !== ACP_PROTOCOL_VERSION) {
                return finish({ message: `Devin ACP: unsupported protocol version. Kitsune Router supports ACP protocol version ${ACP_PROTOCOL_VERSION}.`,
                  type: "devin_cli_error" });
              }
              return sendRpc("session/new", { cwd: workspaceCwd, mcpServers: [], model: model || undefined });
            }
            if (requestId === 2) {
              if (sessionId) return;
              sessionId = msg.result?.sessionId;
              if (typeof sessionId !== "string" || !sessionId) return fail("Invalid agent session.", "agent_protocol_error");
              void sendPrompt();
              return;
            }
            const result = msg.result;
            if (result?.error) return reject(result);
            usage = agentUsage(usage, result?.usage, onUsageObserved);
            if (!roleEmitted && result) textDelta(extractResultText(result));
            if (result?.stopReason) stop(result.stopReason);
            return;
          }
          const params = msg.params ?? {};
          if (!sentPrompt || (params.sessionId != null && params.sessionId !== sessionId)) return;
          if (msg.method === "session/request_permission" && msg.id !== undefined) {
            // Permission belongs to an interactive operator. Never select
            // an allow option on behalf of an API caller.
            write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { outcome: { outcome: "cancelled" } } }) + "\n");
            return fail("This operation needs interactive approval. Run the agent locally to review it.", UPSTREAM_REQUEST_BLOCKED, 403);
          }
          if (msg.method === "_cognition.ai/agent_stopped" || msg.method === "$/agent_stopped") {
            if (params.cause === "error" || params.error || params.errorMessage) return reject(params);
            usage = agentUsage(usage, params.usage, onUsageObserved);
            return stop(params.stopReason ?? params.cause);
          }
          if (msg.method !== "session/update" && msg.method !== "$/update") return;
          const update = params.update ?? params;
          const type = update.sessionUpdate ?? params.type;
          if (type === "error") return reject(update.error || update.code ? update : params);
          if (type === "message_stop" || type === "stop" || type === "done") {
            usage = agentUsage(usage, update.usage, onUsageObserved);
            return stop(update.stopReason ?? "end_turn");
          }
          if (type === "agent_message_chunk" || type === "message_delta" || type === "text_delta" || type === "content_delta") {
            const field = update.content ?? params.content;
            return textDelta(typeof field === "string" ? field : field?.text ?? params.delta ?? params.text, update.usage);
          }
          if (type !== "tool_call" && type !== "tool_call_update") return;
          const id = update.toolCallId;
          // ACP upserts the title and rawInput separately. Only the declared
          // client tool for this session/ID can end a turn with tool_calls.
          const match = typeof update.title === "string" && /^Calling (mcp_\S+) from clientTools$/.exec(update.title);
          if ((match || pendingTools.has(id)) && (params.sessionId !== sessionId || (update.title != null && !match))) {
            return fail("Unbound client tool update.", "agent_protocol_error");
          }
          if (match) {
            const name = clientToolNames.get(match[1]);
            if (!name || typeof id !== "string" || !id.trim() || history.has(id) || (pendingTools.has(id) && pendingTools.get(id) !== name)) {
              return fail("Unexpected client tool call.", "agent_protocol_error");
            }
            pendingTools.set(id, name);
          }
          const name = pendingTools.get(id);
          if (!name || update.rawInput == null) return;
          if (!parseChatToolInput(update.rawInput) || update.status === "failed") return fail("Invalid client tool call.", "agent_protocol_error");
          const args = typeof update.rawInput === "string" ? update.rawInput : JSON.stringify(update.rawInput);
          characters += name.length + args.length;
          delta({ tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: args } }] });
          finish(null, OPENAI_FINISH.TOOL_CALLS);
        };

        child.on("error", () => fail("Could not run the local agent.", "spawn_failed"));
        child.stdin.on("error", () => fail("Could not write to the local agent.", "agent_disconnected"));
        child.stdout.on("error", () => fail("Could not read the local agent reply.", "agent_disconnected"));
        child.stderr.on("error", () => fail("The local agent disconnected.", "agent_disconnected"));
        child.stderr.resume?.(); // Drain diagnostics without logging untrusted prompts or credentials.
        child.on("close", () => {
          exited = true;
          clearTimeout(killTimer);
          if (!finished) fail("The local agent exited before completing the turn.", "stream_disconnected");
        });
        child.stdout.on("data", chunk => {
          if (finished) return;
          bytes += chunk.byteLength;
          if (bytes > UPSTREAM_JSON_MAX_BYTES) return fail("Agent output exceeds limit.", "agent_protocol_error");
          try {
            for (const { data } of parser.feed(chunk)) {
              if (finished) break;
              if (++messagesRead > SSE_LIMITS.outputItems) return fail("Too many agent messages.", "agent_protocol_error");
              if (!data.trimStart().startsWith("{")) continue; // CLI banner, not JSON-RPC.
              handle(JSON.parse(data));
            }
          } catch {
            fail("Invalid agent reply.", "agent_protocol_error");
          }
        });
        signal?.addEventListener("abort", onAbort, { once: true });
        if (signal?.aborted) return onAbort();
        arm(STREAM_FIRST_CHUNK_TIMEOUT_MS);

        // ── Send initialize ───────────────────────────────────────────────
        sendRpc("initialize", {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientInfo: { name: "kitsunerouter", version: "1.0" },
          clientCapabilities: {},
        });
      },
      pull() { resumeProcess(); },
      cancel() { cancelProcess(); },
    });

    signal?.throwIfAborted();
    return {
      response: new Response(sseStream, {
        status: 200,
        headers: { ...SSE_HEADERS_NO_BUFFER, "x-should-retry": "false" },
      }),
      url: "devin://acp/stdio",
      headers: {},
      transformedBody: {
        model,
        clientTools: clientTools.map((t) => t?.function?.name || t?.name).filter(Boolean),
        mcpServers: Object.keys(mcpServers),
        promptLength: Array.isArray(body?.messages)
          ? body.messages.length
          : Array.isArray(body?.input)
            ? body.input.length
            : 0,
      },
    };
  }
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

// Extract text from a final ACP session/prompt result object across common shapes.
function extractResultText(result) {
  // { message: { content: "..." } }
  // { messages: [{ content: "..." }] }
  // { content: "..." }
  // { text: "..." }
  if (typeof result.content === "string") return result.content;
  if (typeof result.text === "string") return result.text;
  const msg = result.message;
  if (msg && typeof msg.content === "string") return msg.content;
  const msgs = result.messages;
  if (Array.isArray(msgs)) {
    return msgs
      .filter((m) => m.role === "assistant")
      .map((m) => String(m.content || ""))
      .join("\n");
  }
  return "";
}

export default DevinCliExecutor;
