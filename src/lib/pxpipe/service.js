import { getSettings, updateSettings } from "@/lib/db/index.js";
import { getInstallInfo } from "./install.js";
import { repairPxpipe, runHealthCheck, runtime, unloadPxpipe } from "./loader.js";
import { publicFailure, pxpipeError } from "./errors.js";

async function inspectActive() {
  const before = runtime.loaded;
  const info = await getInstallInfo();
  if (before && before === runtime.loaded && before.key !== info.key) runtime.loaded = null;
  const loaded = info.installed && runtime.loaded?.key === info.key ? runtime.loaded : null;
  return { info, loaded };
}

export async function getPxpipeStatus(settings) {
  const [{ info, loaded }, saved] = await Promise.all([inspectActive(), settings ?? getSettings()]);
  return {
    installed: info.installed,
    installing: Boolean(runtime.installing),
    version: info.version,
    running: Boolean(loaded),
    loadedAt: loaded?.loadedAt ?? null,
    uptimeMs: loaded ? Math.max(0, Date.now() - loaded.loadedAt) : 0,
    mode: "library",
    enabled: saved.pxpipeEnabled === true,
    autoInstall: saved.pxpipeAutoInstall === true,
    minChars: Number.isSafeInteger(saved.pxpipeMinChars) ? saved.pxpipeMinChars : null,
    timeoutMs: Number.isSafeInteger(saved.pxpipeTimeoutMs) ? saved.pxpipeTimeoutMs : null,
  };
}

// GET is passive, including when an operator has stopped a previously healthy
// library. POST is the explicit synthetic self-test.
export async function getLastHealth() {
  const { info, loaded } = await inspectActive();
  return loaded?.health ?? {
    healthy: false, checks: [], ...publicFailure({ code: info.installed ? "NOT_RUNNING" : "NOT_INSTALLED" }),
  };
}

export function managePxpipe(action) {
  if (runtime.stopping) throw pxpipeError("CHANGED");
  if (action !== "start") return activate(action);
  // Cover the settings read as well as the actual install. A slower concurrent
  // reader must not install again once the first starter has finished.
  if (!runtime.starting) {
    const start = activate(action).finally(() => {
      if (runtime.starting === start) runtime.starting = null;
    });
    runtime.starting = start;
  }
  return runtime.starting;
}

async function activate(action) {
  const signal = runtime.lifetime.signal;
  let health = await (action === "install" ? repairPxpipe() : runtime.installing ?? runHealthCheck(action === "restart"));
  if (action === "start" && health.code === "NOT_INSTALLED") {
    const settings = await getSettings();
    signal.throwIfAborted();
    if (settings.pxpipeAutoInstall === true) health = await (runtime.loaded?.health ?? repairPxpipe());
  }
  if (!health.healthy) throw pxpipeError(health.code);
  const status = await getPxpipeStatus();
  signal.throwIfAborted();
  if (!status.running || runtime.loaded?.health !== health) throw pxpipeError("CHANGED");
  return { ...status, health };
}

async function disablePxpipe() {
  let settings;
  try {
    settings = await updateSettings({ pxpipeEnabled: false });
  } catch {
    throw pxpipeError("STOP_FAILED");
  }
  if (settings.pxpipeEnabled !== false) throw pxpipeError("STOP_FAILED");
  const stopped = unloadPxpipe();
  return { stopped, ...await getPxpipeStatus(settings) };
}

export function stopPxpipe() {
  // A failed settings write must not pretend the next request can't auto-load.
  return runtime.stopping ??= disablePxpipe().finally(() => { runtime.stopping = null; });
}
