import { pathToFileURL } from "node:url";
import { getInstallInfo, installPxpipe } from "./install.js";
import { PXPIPE_DIR } from "./storage.js";
import { publicFailure, pxpipeError } from "./errors.js";

// Next may bundle the chat handler and each management route separately.
const KEY = Symbol.for("kitsunerouter.pxpipe.control");
if (globalThis[KEY]?.directory !== PXPIPE_DIR) {
  globalThis[KEY] = { directory: PXPIPE_DIR, lifetime: new AbortController(), loaded: null,
    checking: null, installing: null, starting: null, stopping: null };
}
export const runtime = globalThis[KEY];

export function unloadPxpipe() {
  const wasLoaded = Boolean(runtime.loaded);
  runtime.lifetime.abort(pxpipeError("CHANGED"));
  runtime.lifetime = new AbortController();
  runtime.checking = null;
  runtime.starting = null;
  runtime.loaded = null;
  return wasLoaded;
}

async function bounded(operation, signal) {
  signal.throwIfAborted();
  let timer, cancel;
  try {
    const deadline = new Promise((_, reject) => {
      cancel = () => reject(signal.reason);
      signal.addEventListener("abort", cancel, { once: true });
      timer = setTimeout(() => reject(pxpipeError("CHECK_TIMEOUT")), 5000);
    });
    return await Promise.race([operation(), deadline]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", cancel);
  }
}

async function importLibrary(info) {
  const url = pathToFileURL(info.entry);
  url.searchParams.set("v", info.key);
  const mod = await import(/* webpackIgnore: true */ url.href);
  if (typeof mod.transformAnthropicMessages !== "function") throw pxpipeError("LOAD_FAILED");
  return { key: info.key, transform: mod.transformAnthropicMessages, loadedAt: Date.now() };
}

async function verify(info, signal, existing) {
  const checks = [{ id: "installed", label: "PXPIPE installed", ok: info.installed, detail: info.installed ? `v${info.version}` : null }];
  const fail = code => ({ health: { healthy: false, checks, ...publicFailure({ code }) } });
  if (!info.installed) return fail("NOT_INSTALLED");
  let check = { id: "module", label: "Transform module loads", ok: false };
  checks.push(check);
  try {
    const library = existing?.key === info.key ? existing : await bounded(() => importLibrary(info), signal);
    check.ok = true;
    check = { id: "transform", label: "Test request transforms", ok: false };
    checks.push(check);
    const start = Date.now();
    const model = "claude-fable-5";
    const body = new TextEncoder().encode(JSON.stringify({ model, max_tokens: 16, messages: [{ role: "user", content: "ping" }] }));
    const result = await bounded(() => library.transform({ body, model }), signal);
    if (typeof result?.applied !== "boolean" || !(result.body instanceof Uint8Array)
      || result.reason === "transform_error" || result.reason === "timeout") return fail("CHECK_FAILED");
    check.ok = true;
    check.detail = `${Date.now() - start}ms`;
    const health = { healthy: true, checks, error: null };
    return { library: { ...library, health }, health };
  } catch (error) {
    signal.throwIfAborted();
    if (error?.code === "CHECK_TIMEOUT") return fail("CHECK_TIMEOUT");
    return fail(check.id === "module" ? "LOAD_FAILED" : "CHECK_FAILED");
  }
}

async function checkInstalled(restart, signal) {
  const before = runtime.loaded;
  const info = await getInstallInfo();
  signal.throwIfAborted();
  const { health, library } = await verify(info, signal, restart ? null : before);
  const latest = info.installed ? await getInstallInfo() : info;
  signal.throwIfAborted();
  // A concurrent repair or a disk replacement invalidates old results, even
  // when both packages declare the same version.
  if (before !== runtime.loaded) throw pxpipeError("CHANGED");
  if (latest.key !== info.key) {
    runtime.loaded = null;
    throw pxpipeError("CHANGED");
  }
  runtime.loaded = library ?? null;
  return health;
}

export function runHealthCheck(restart = false) {
  if (runtime.stopping) throw pxpipeError("CHANGED");
  if (runtime.checking) return runtime.checking;
  const check = checkInstalled(restart, runtime.lifetime.signal).finally(() => {
    if (runtime.checking === check) runtime.checking = null;
  });
  runtime.checking = check;
  return check;
}

export function repairPxpipe() {
  if (runtime.stopping) throw pxpipeError("CHANGED");
  if (runtime.installing) return runtime.installing;
  const signal = runtime.lifetime.signal;
  runtime.installing = installPxpipe(signal, async info => {
    const { health, library } = await verify(info, signal);
    if (!health.healthy) throw pxpipeError(health.code);
    return library;
  }).then(library => {
    signal.throwIfAborted();
    runtime.loaded = library;
    return library.health;
  }).finally(() => { runtime.installing = null; });
  return runtime.installing;
}

// Chat calls this only for enabled requests. It never installs a package or
// waits for a pending repair; an already verified library remains usable.
export async function getTransform({ autoLoad = true } = {}) {
  if (runtime.stopping) return null;
  if (!runtime.loaded && autoLoad && !runtime.installing) {
    try { await runHealthCheck(); }
    catch { return null; }
  }
  return runtime.stopping ? null : runtime.loaded?.transform ?? null;
}
