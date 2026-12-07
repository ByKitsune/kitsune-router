import { registerSession, unregisterSession, findPlugin } from "@/lib/mcp/stdioSseBridge";
import { hasValidCliToken } from "@/dashboardGuard";
import { registerManagementStream } from "@/lib/shutdownLifecycle.js";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request, { params }) {
  // Require CLI token for MCP plugin SSE endpoint
  if (!(await hasValidCliToken(request))) {
    return new Response("Unauthorized: CLI token required", { status: 401 });
  }

  const { plugin } = await params;
  if (!findPlugin(plugin)) {
    return new Response(`Unknown plugin: ${plugin}`, { status: 404 });
  }

  const encoder = new TextEncoder();
  let streamController;
  let sid;
  let released = false;
  let releaseShutdown;

  // Idempotent: request.signal abort and cancel() can both fire, and releasing twice
  // would run the bridge's "last session leaves" branch a second time.
  const release = () => {
    if (released) return;
    released = true;
    request.signal?.removeEventListener("abort", closeStream);
    releaseShutdown?.();
    if (sid) unregisterSession(plugin, sid);
  };
  const closeStream = () => {
    if (released) return;
    release();
    streamController.close();
  };

  const stream = new ReadableStream({
    start(controller) {
      streamController = controller;
      if (request.signal?.aborted) { closeStream(); return; }
      // Next can signal a disconnect without calling ReadableStream.cancel().
      request.signal?.addEventListener("abort", closeStream, { once: true });
      releaseShutdown = registerManagementStream(closeStream);
      if (released) return;
      const send = (chunk) => controller.enqueue(encoder.encode(chunk));
      try {
        sid = registerSession(plugin, send);
        // MCP SSE handshake: tell client where to POST messages.
        send(`event: endpoint\ndata: /api/mcp/${plugin}/message?sessionId=${sid}\n\n`);
      } catch (error) {
        release();
        throw error;
      }
    },
    cancel() {
      release();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
