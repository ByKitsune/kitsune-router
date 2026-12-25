const { spawnSync } = require("node:child_process");
const path = require("node:path");

const pending = new WeakMap();

function shutdownGraceMs(env = process.env) {
  const raw = String(env.KITSUNE_ROUTER_SHUTDOWN_DEADLINE_MS || "").trim();
  const value = /^\d+$/.test(raw) ? Number(raw) : 0;
  // Match custom-server's decimal bounds. Overflowing setTimeout would turn
  // a long drain into an immediate forced kill.
  const deadline = value > 0 && value <= 2_147_483_647 ? value : 15000;
  return Math.min(deadline + 1000, 2_147_483_647);
}

// Only accepts the ChildProcess returned by this launcher's spawn. Never discover
// processes by name/port or retain an old pid after the child's exit event.
function stopOwnedServer(child, {
  graceMs = shutdownGraceMs(), forceWaitMs = 2000, platform = process.platform, managed = platform === "win32",
} = {}) {
  if (!child || !Number.isSafeInteger(child.pid) || child.pid < 2 || child.pid === process.pid || child.pid === process.ppid) {
    return Promise.resolve({ code: 1, forced: false });
  }
  if (pending.has(child)) return pending.get(child);
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode ?? 1, forced: false });
  }
  const promise = new Promise(resolve => {
    let timer, forceTimer, forced = false, done = false;
    const finish = (code) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearTimeout(forceTimer);
      child.removeListener("exit", onExit);
      resolve({ code, forced });
    };
    const onExit = (code, signal) => {
      // If managed shutdown failed, its root may exit before our deadline while
      // an unresponsive helper remains. Its detached group is still ours.
      if (platform !== "win32" && code !== 0) {
        try { process.kill(-child.pid, "SIGKILL"); } catch {}
      }
      finish(forced ? 1 : code ?? (signal === "SIGTERM" ? 0 : 1));
    };
    child.once("exit", onExit);
    timer = setTimeout(() => {
      if (child.exitCode !== null || child.signalCode !== null) {
        onExit(child.exitCode, child.signalCode);
        return;
      }
      forced = true;
      if (platform === "win32") {
        // /T is scoped to this still-live child, including its helper tree.
        const taskkill = path.win32.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
        let stopped = false;
        try {
          stopped = spawnSync(taskkill, ["/PID", String(child.pid), "/T", "/F"], {
            stdio: "ignore", windowsHide: true, timeout: forceWaitMs,
          }).status === 0;
        } catch { /* fall back to the child handle */ }
        if (!stopped && child.exitCode === null && child.signalCode === null) {
          try { child.kill("SIGKILL"); } catch { /* the force deadline still applies */ }
        }
      } else {
        // The launcher spawns a detached group; escalation must include owned
        // descendants so a non-cooperative server cannot orphan helpers.
        try { process.kill(-child.pid, "SIGKILL"); }
        catch { try { child.kill("SIGKILL"); } catch {} }
      }
      forceTimer = setTimeout(() => finish(1), forceWaitMs);
    }, graceMs);
    if (managed) {
      // A service manager can also signal the worker directly. Private IPC
      // avoids delivering SIGTERM twice, and on Windows SIGTERM would skip
      // the drain altogether. Disconnect is itself a managed stop.
      if (child.connected) {
        const disconnect = () => {
          try { if (child.connected) child.disconnect(); } catch { /* deadline still applies */ }
        };
        try { child.send({ type: "kitsune-router:shutdown" }, error => { if (error) disconnect(); }); }
        catch { disconnect(); }
      }
    } else {
      try { child.kill("SIGTERM"); } catch { /* deadline still bounds teardown */ }
    }
  });
  pending.set(child, promise);
  return promise;
}

module.exports = { shutdownGraceMs, stopOwnedServer };
