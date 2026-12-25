import { randomUUID } from "node:crypto";
import { UPDATER_CONFIG } from "@/shared/constants/config";
import { isShuttingDown } from "./shutdownLifecycle.js";

const HANDOFF_TIMEOUT_MS = 5000;
let preparing = false;

export function requestAppShutdown() {
  const managed = process.env.KITSUNE_ROUTER_MANAGED_SHUTDOWN === "1";
  if (isShuttingDown() || (!managed && process.env.NODE_ENV === "production")) return false;
  // Deliver to this process's own handlers. OS-level SIGTERM bypasses the
  // lifecycle on Windows. The wrapper drains this request before exiting.
  try {
    if (!process.emit("SIGTERM", "SIGTERM") || (managed && !isShuttingDown())) return false;
  } catch { return false; }
  // A failed intentional drain must not enter the launcher's crash-retry loop.
  if (managed && process.connected && typeof process.send === "function") {
    try { process.send({ type: "kitsune-router:stopping", port: Number(process.env.PORT) }, () => {}); }
    catch { /* Parent disconnected; the wrapper already owns shutdown. */ }
  }
  return true;
}

// The launcher owns the server handle and can see its real exit status. Do
// not send the server environment, an install command or a path over IPC.
export async function requestAppUpdate(signal) {
  const port = Number(process.env.PORT);
  if (preparing || signal?.aborted || isShuttingDown() || !process.connected ||
      typeof process.send !== "function" || process.env.KITSUNE_ROUTER_MANAGED_SHUTDOWN !== "1" ||
      !Number.isInteger(port) || port < 1 || port > 65535) return null;

  const id = randomUUID();
  const statusPort = UPDATER_CONFIG.statusPort;
  preparing = true;
  try {
    return await new Promise(resolve => {
      let done = false;
      let stopping = false;
      const timer = setTimeout(cancel, HANDOFF_TIMEOUT_MS);
      function finish(result) {
        done = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", cancel);
        process.off("disconnect", cancel);
        process.off("message", receive);
        resolve(result);
      }
      function cancel() {
        if (done) return;
        finish(null);
        if (process.connected) {
          try { process.send({ type: "kitsune-router:update-cancel", id, port }, () => {}); }
          catch { /* The launcher also expires unanswered requests. */ }
        }
      }
      function send(type, fields) {
        try { process.send({ type, id, port, ...fields }, error => { if (error) cancel(); }); }
        catch { cancel(); }
      }
      function receive(message) {
        if (done || message?.id !== id || message.port !== port) return;
        if (message.type === "kitsune-router:update-rejected") return cancel();
        if (message.type === "kitsune-router:update-ready" && !stopping) {
          if (!requestAppShutdown()) return cancel();
          stopping = true;
          signal?.removeEventListener("abort", cancel);
          send("kitsune-router:update-commit");
        } else if (message.type === "kitsune-router:update-accepted" && stopping) {
          finish({ statusPort, statusToken: id });
        }
      }
      process.on("message", receive);
      process.once("disconnect", cancel);
      signal?.addEventListener("abort", cancel, { once: true });
      send("kitsune-router:update", {
        packageName: UPDATER_CONFIG.npmPackageName,
        statusPort,
        lingerMs: UPDATER_CONFIG.lingerAfterDoneMs,
      });
    });
  } finally { preparing = false; }
}
