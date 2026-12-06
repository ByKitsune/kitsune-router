"use server";

import { NextResponse } from "next/server";
import { assertNotCloudMetadata, assertPublicUrl, fetchPublic, fetchTrustedLocal } from "@/shared/utils/ssrfGuard.js";
import { isLocalRequest } from "@/dashboardGuard";
import { APP_CONFIG, BRAND } from "@/shared/constants/config.js";
import { createSSEParser } from "open-sse/utils/sse.js";
import { mediaBodyChunks, readMediaBody } from "open-sse/utils/mediaBody.js";

// https://modelcontextprotocol.io/specification/2026-07-28/basic/transports/streamable-http
const MODERN_VERSION = "2026-07-28";
const LEGACY_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"];
const CLIENT_INFO = { name: BRAND.binary, version: APP_CONFIG.version };
const TIMEOUT_MS = 8000;
const MAX_REPLY_BYTES = 4 * 1024 * 1024;

async function readRpcReply(response, id, signal) {
  const limits = { signal, maxBytes: MAX_REPLY_BYTES, timeoutMs: TIMEOUT_MS };
  const matches = (message) => message?.jsonrpc === "2.0" &&
    (message.id === id || (response.status === 400 && message.id == null && message.error));
  const type = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (type === "text/event-stream") {
    const parser = createSSEParser({ maxEventChars: MAX_REPLY_BYTES });
    const match = (events) => {
      for (const event of events) {
        if (!event.data.trim()) continue;
        const message = JSON.parse(event.data);
        if (matches(message)) return message;
      }
    };
    for await (const chunk of mediaBodyChunks(response, limits)) {
      const reply = match(parser.feed(chunk));
      if (reply) return reply;
    }
    return match(parser.end());
  }
  const bytes = await readMediaBody(response, limits);
  try {
    const message = JSON.parse(bytes.toString("utf8"));
    if (matches(message)) return message;
  } catch (error) {
    // Legacy servers may reject stateless requests with an empty/plain HTTP 400.
    if (response.status !== 400) throw error;
  }
}

function requireResult(response, reply, method) {
  if (!response.ok || reply?.error || !reply?.result) {
    throw new Error(reply?.error?.message || `${method} returned HTTP ${response.status} without a valid result`);
  }
  return reply.result;
}

function toolList(result) {
  if (result.resultType === "input_required") throw new Error("MCP server requires additional input to list tools");
  if (!Array.isArray(result.tools)) throw new Error("Invalid MCP tool list");
  return { tools: result.tools.map((tool) => ({ name: tool.name, description: tool.description || "" })) };
}

// The July 2026 transport lists tools directly; earlier revisions negotiate a session.
async function probeMcp(url, local, callerSignal) {
  const requestMcp = local ? fetchTrustedLocal : fetchPublic;
  const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(TIMEOUT_MS)]);
  const headers = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
  let sessionId;
  let endpoint = url;
  const post = async (message, protocolHeaders = {}) => {
    const response = await requestMcp(endpoint, {
      method: "POST", signal, headers: { ...headers, ...protocolHeaders },
      body: JSON.stringify({ jsonrpc: "2.0", ...message }),
    });
    if (response.status === 401 || response.status === 403) {
      await response.body?.cancel();
      throw Object.assign(new Error("MCP authorization required"), { requiresAuth: true });
    }
    if (!response.ok && response.status !== 400) {
      await response.body?.cancel();
      throw new Error(`${message.method} returned HTTP ${response.status}`);
    }
    return response;
  };
  try {
    const method = "tools/list";
    const response = await post({
      id: 1, method, params: { _meta: {
        "io.modelcontextprotocol/protocolVersion": MODERN_VERSION,
        "io.modelcontextprotocol/clientCapabilities": {},
        "io.modelcontextprotocol/clientInfo": CLIENT_INFO,
      } },
    }, { "MCP-Protocol-Version": MODERN_VERSION, "Mcp-Method": method });
    const reply = await readRpcReply(response, 1, signal);
    if (response.status !== 400) return toolList(requireResult(response, reply, method));

    let requested = LEGACY_VERSIONS[0];
    const error = reply?.error;
    if (error?.code === -32022) {
      requested = LEGACY_VERSIONS.find((version) => Array.isArray(error.data?.supported) && error.data.supported.includes(version));
      if (!requested) throw new Error("No mutually supported MCP protocol version");
    } else if (error?.code === -32020 || error?.code === -32021) {
      throw new Error(error.message || "MCP server rejected request metadata");
    }

    const init = await post({
      id: 2, method: "initialize", params: { protocolVersion: requested, capabilities: {}, clientInfo: CLIENT_INFO },
    });
    const initialized = requireResult(init, await readRpcReply(init, 2, signal), "initialize");
    const version = initialized.protocolVersion;
    if (!LEGACY_VERSIONS.includes(version)) throw new Error("Unsupported MCP initialize protocol version");
    // March 2025 negotiates its version only in the initialize message.
    if (version !== "2025-03-26") headers["MCP-Protocol-Version"] = version;
    // Bind session-bearing requests to the exact endpoint that issued the ID.
    // Even a redirect that changes POST into GET must not transfer session ownership.
    const issuingEndpoint = new URL(init.url);
    if (issuingEndpoint.origin !== new URL(url).origin) throw new Error("MCP initialize resolved to another origin");
    endpoint = issuingEndpoint.href;
    sessionId = init.headers.get("mcp-session-id");
    if (sessionId) headers["mcp-session-id"] = sessionId;

    const notification = await post({ method: "notifications/initialized" });
    await notification.body?.cancel();
    if (!notification.ok) throw new Error(`MCP initialized notification returned HTTP ${notification.status}`);
    const list = await post({ id: 3, method, params: {} });
    return toolList(requireResult(list, await readRpcReply(list, 3, signal), method));
  } catch (error) {
    if (error.requiresAuth) return { requiresAuth: true, tools: [] };
    return { error: signal.aborted ? (callerSignal.aborted ? "cancelled" : "timeout") : error.message, tools: [] };
  } finally {
    // Only an established legacy session uses DELETE. Servers can decline with 405.
    if (sessionId && !signal.aborted) {
      try {
        const closed = await requestMcp(endpoint, { method: "DELETE", headers, signal }, { maxRedirects: 0 });
        await closed.body?.cancel();
      } catch { /* Cleanup is best effort within the probe deadline. */ }
    }
  }
}

export async function POST(request) {
  try {
    const { url } = await request.json();
    if (!url || typeof url !== "string") {
      return NextResponse.json({ error: "url required" }, { status: 400 });
    }
    const local = isLocalRequest(request);
    // Local peers keep private self-hosted MCP access, but never metadata.
    // Remote calls use DNS-pinned validation on every handshake and redirect.
    try {
      assertNotCloudMetadata(url);
      if (!local) assertPublicUrl(url);
    } catch {
      return NextResponse.json({ error: "URL not allowed" }, { status: 400 });
    }
    const result = await probeMcp(url, local, request.signal);
    return NextResponse.json(result);
  } catch (e) {
    return NextResponse.json({ error: e.message, tools: [] }, { status: 500 });
  }
}
