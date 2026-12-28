import { STATUS_CODES } from "node:http";
import { REQUEST_LOG_STREAM_MAX_BYTES } from "../config/logging.js";
import { formatLogValue, isSensitiveLogKey } from "./logSanitizer.js";
import { redactCredentialSecrets } from "./credentialRedaction.js";
import { requestLogContext } from "./requestLogContext.js";

const isNode = typeof process !== "undefined" && process.versions?.node && typeof window === "undefined";
const LOGGING_ENABLED = typeof process !== "undefined" && process.env?.ENABLE_REQUEST_LOGS === "true";
const OMIT_PRIVATE_HEADERS = typeof process !== "undefined" && process.env?.KITSUNE_ROUTER_LOG_OMIT_SENSITIVE_HEADERS === "1";
const configuredBytes = isNode && process.env.KITSUNE_ROUTER_REQUEST_LOG_MAX_BYTES?.trim();
const MAX_DISK_BYTES = !configuredBytes ? Infinity
  : /^\d+$/.test(configuredBytes) && Number.isSafeInteger(Number(configuredBytes)) ? Number(configuredBytes) : 0;
const MEDIA_TYPE = /^(?:\*\/\*|application\/(?:json|problem\+json|x-ndjson|octet-stream|grpc|x-www-form-urlencoded)|multipart\/form-data|text\/(?:event-stream|plain))$/i;
const API_PATH = /^\/(?:api\/)?(?:(?:v\d+[a-z]*|backend-api\/codex)\/)?(?:chat(?:\/completions)?|completions|responses(?:\/compact)?|messages(?:\/count_tokens)?|embeddings|images\/(?:generations|edits)|audio\/(?:speech|transcriptions))\/?$/i;
const REDACTED = "[REDACTED]";
const MAX_ITEMS = 1000;
const MAX_BYTES = 2 * 1024 * 1024;
const MAX_RECORD_BYTES = 16 * 1024;
const state = globalThis[Symbol.for("kitsunerouter.requestLogQueue")] ||= {
  items: [], bytes: 0, pending: null, modules: null, scheduled: false, stopped: false,
  accepted: 0, written: 0, dropped: 0, errors: 0, budgetDrops: 0,
};

async function modules() {
  // Don't keep a settled promise (and its initiating async context) globally.
  return state.modules ||= Promise.all([import("node:fs/promises"), import("node:path"), import("../../cli/hooks/dataDirectory.js")])
    .then(loaded => state.modules = loaded);
}

async function logRoot() {
  if (state.directory) return state.directory;
  const [, path, dataDirectory] = await modules();
  return state.directory = path.join(dataDirectory.default.resolveDataDirectory(), "logs");
}

function safeSegment(value) {
  if (typeof value !== "string" || !value || value.length > 200 ||
    !/^[\w.():/[\]-]+$/.test(value) || formatLogValue(value) !== value) return "unknown";
  return value.slice(0, 60).replace(/[^a-zA-Z0-9_-]/g, "-");
}

function safeEndpoint(value) {
  if (typeof value !== "string") return REDACTED;
  const path = value.slice(0, 256).split(/[?#]/, 1)[0];
  return API_PATH.test(path) ? path : REDACTED;
}

function safeUrl(value) {
  if (typeof value !== "string" || value.length > 4096) return REDACTED;
  try {
    const url = new URL(value);
    if (url.protocol !== "http:" && url.protocol !== "https:") return REDACTED;
    const path = safeEndpoint(url.pathname);
    return formatLogValue(url.origin + (path === REDACTED ? "/[REDACTED]" : path), 512);
  } catch { return REDACTED; }
}

// Header values can include arbitrary account labels, prompts and credentials,
// even under future vendor-specific names. Keep only protocol metadata.
function headerValue(name, value) {
  if (typeof value !== "string" || value.length > 256) return REDACTED;
  switch (name) {
    case "content-type": {
      const type = value.split(";", 1)[0].trim();
      return MEDIA_TYPE.test(type) ? type : REDACTED;
    }
    case "accept": return MEDIA_TYPE.test(value) ? value : REDACTED;
    case "content-encoding":
    case "accept-encoding": return /^(?:gzip|deflate|br|identity|zstd)(?:,\s*(?:gzip|deflate|br|identity|zstd))*$/i.test(value) ? value : REDACTED;
    case "retry-after":
    case "content-length": return /^\d{1,16}$/.test(value) && Number.isSafeInteger(Number(value)) ? value : REDACTED;
    default: return REDACTED;
  }
}

function ownValue(value, key) {
  return value == null ? undefined : Object.getOwnPropertyDescriptor(value, key)?.value;
}

export function maskSensitiveHeaders(headers) {
  if (!headers || typeof headers !== "object" || ArrayBuffer.isView(headers)) return {};
  const masked = Object.create(null);
  const add = (key, value) => {
    if (typeof key !== "string" || !/^[a-z0-9_-]{1,100}$/i.test(key) || redactCredentialSecrets(key) !== key) return;
    const safe = isSensitiveLogKey(key) ? REDACTED : headerValue(key.toLowerCase(), value);
    if (safe !== REDACTED || !OMIT_PRIVATE_HEADERS) masked[key] = safe;
  };
  try {
    if (Array.isArray(headers)) {
      const count = Math.min(40, ownValue(headers, "length"));
      for (let i = 0; i < count; i++) {
        const tuple = ownValue(headers, i);
        if (Array.isArray(tuple)) add(ownValue(tuple, 0), ownValue(tuple, 1));
      }
    } else if (headers instanceof Headers || headers instanceof Map) {
      const entries = headers instanceof Headers ? Headers.prototype.entries : Map.prototype.entries;
      let count = 0;
      for (const [name, value] of entries.call(headers)) {
        add(name, value);
        if (++count >= 40) break;
      }
    } else {
      let count = 0;
      for (const key in headers) {
        if (count++ >= 40) break;
        if (Object.hasOwn(headers, key)) add(key, ownValue(headers, key));
      }
    }
  } catch { /* Headers are optional diagnostic metadata. */ }
  return Object.fromEntries(Object.keys(masked).sort().map(name => [name, masked[name]]));
}

const typedArrayBytes = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(Uint8Array.prototype), "byteLength").get;
const viewBytes = Object.getOwnPropertyDescriptor(DataView.prototype, "byteLength").get;
function payloadSize(value) {
  if (typeof value === "string") return Buffer.byteLength(value);
  if (ArrayBuffer.isView(value)) {
    try { return typedArrayBytes.call(value); }
    catch {
      try { return viewBytes.call(value); } catch { /* Detached view. */ }
    }
  }
}

export function safePayloadMetadata(value) {
  if (value === null || value === undefined) return { present: false };
  const size = payloadSize(value);
  if (size !== undefined) return { present: true, type: "bytes", size };
  try { return { present: true, type: Array.isArray(value) ? "array" : typeof value }; }
  catch { return { present: true, type: "unknown" }; }
}

function errorType(error) {
  try {
    if (error instanceof TypeError) return "TypeError";
    if (error instanceof SyntaxError) return "SyntaxError";
    if (error instanceof RangeError) return "RangeError";
    if (ownValue(error, "name") === "AbortError") return "AbortError";
  } catch { /* Foreign errors may not be inspectable. */ }
  return "Error";
}

function traceIdentity() {
  const context = requestLogContext.getStore();
  if (!context) return;
  const { requestId, attempt } = context;
  if (typeof requestId !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(requestId) ||
      redactCredentialSecrets(requestId) !== requestId) return;
  return { requestId, ...(Number.isSafeInteger(attempt) && attempt > 0 && { attempt }) };
}

function responseMetadata(status, headers) {
  if (!Number.isInteger(status) || status < 100 || status > 599) return;
  const response = { status };
  try {
    if (headers instanceof Headers) {
      for (const key of ["content-type", "content-length", "retry-after"]) {
        const value = headerValue(key, Headers.prototype.get.call(headers, key));
        if (value !== REDACTED) response[key] = value;
      }
    }
  } catch { /* Never inspect the body or an arbitrary header to recover metadata. */ }
  return response;
}

function scheduleDrain() {
  if (state.scheduled || state.pending || !state.items.length) return;
  state.scheduled = true;
  setImmediate(() => { state.scheduled = false; drainBatch(); });
}

function enqueue(session, filename, data, append = false) {
  if (!isNode || !LOGGING_ENABLED || state.stopped) return false;
  let body;
  try { body = typeof data === "string" ? data : JSON.stringify({ timestamp: new Date().toISOString(), ...data }, null, 2); }
  catch { state.errors++; state.dropped++; return false; }
  const bytes = Buffer.byteLength(body);
  if (MAX_DISK_BYTES !== Infinity && bytes > (state.remainingBytes ?? MAX_DISK_BYTES)) {
    state.budgetDrops++; state.dropped++; return false;
  }
  if (bytes > MAX_RECORD_BYTES || state.items.length >= MAX_ITEMS || state.bytes + bytes > MAX_BYTES) { state.dropped++; return false; }
  state.items.push({ session, filename, body, append, bytes });
  state.bytes += bytes;
  state.accepted++;
  scheduleDrain();
  return true;
}

// Optional, non-destructive ceiling: inventory regular files once per process,
// including older nested sessions. Never follow links or load file contents.
// Incomplete inventory withholds new writes until operator cleanup/restart.
// External writers need a filesystem quota; this queue serializes one process.
async function remainingLogBytes(fs, path, root) {
  let remaining = MAX_DISK_BYTES;
  let entries = 0;
  async function visit(directory, depth) {
    for await (const entry of await fs.opendir(directory)) {
      if (++entries > 100_000 || depth > 8) throw new Error("Request log inventory limit");
      const file = path.join(directory, entry.name);
      const info = await fs.lstat(file);
      if (info.isFile()) remaining -= info.size;
      else if (info.isDirectory()) await visit(file, depth + 1);
      if (remaining <= 0) break;
    }
  }
  if (remaining > 0) await visit(root, 0);
  return Math.max(0, remaining);
}

function drainBatch() {
  if (state.pending || !state.items.length) return state.pending;
  // Share the error-handled promise with explicit flushes as well as scheduled
  // drains. A directory failure must not reject racing shutdown waiters.
  state.pending = (async () => {
    const [fs, path] = await modules();
    const root = await logRoot();
    const batch = state.items.slice(0, 50);
    const groups = [];
    const appendGroups = new Map();
    for (const item of batch) {
      const key = `${item.session}/${item.filename}`;
      if (item.append && appendGroups.has(key)) appendGroups.get(key).push(item);
      else {
        const group = [item];
        groups.push(group);
        if (item.append) appendGroups.set(key, group);
      }
    }
    const readyDirectories = new Set();
    await fs.mkdir(root, { recursive: true, mode: 0o700 });
    if (!(await fs.lstat(root)).isDirectory()) throw new Error("Refusing non-directory log root");
    if (MAX_DISK_BYTES !== Infinity && state.remainingBytes === undefined) {
      try { state.remainingBytes = await remainingLogBytes(fs, path, root); }
      catch (error) { state.remainingBytes = 0; throw error; }
    }
    for (const group of groups) {
      const item = group[0];
      if (MAX_DISK_BYTES !== Infinity && item.bytes > state.remainingBytes) {
        state.budgetDrops += group.length;
        state.dropped += group.length;
        continue;
      }
      try {
        const directory = path.join(root, item.session);
        if (!readyDirectories.has(directory)) {
          await fs.mkdir(directory, { recursive: true, mode: 0o700 });
          if (!(await fs.lstat(directory)).isDirectory()) throw new Error("Refusing non-directory log session");
          readyDirectories.add(directory);
        }
        const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | (fs.constants.O_NOFOLLOW || 0)
          | (item.append ? fs.constants.O_APPEND : fs.constants.O_EXCL);
        const file = path.join(directory, item.filename);
        // O_NOFOLLOW is not available on every supported platform.
        try {
          const existing = await fs.lstat(file);
          if (!existing.isFile() || existing.nlink > 1) throw new Error("Refusing non-regular log file");
        } catch (error) { if (error.code !== "ENOENT") throw error; }
        const handle = await fs.open(file, flags, 0o600);
        let writableCount = 0;
        try {
          const info = await handle.stat();
          if (!info.isFile() || info.nlink > 1) throw new Error("Refusing non-regular log file");
          const fileAvailable = item.append ? REQUEST_LOG_STREAM_MAX_BYTES - info.size : MAX_RECORD_BYTES;
          let bytes = 0;
          for (const part of group) {
            if (bytes + part.bytes > fileAvailable) break;
            if (MAX_DISK_BYTES !== Infinity && bytes + part.bytes > state.remainingBytes) {
              state.budgetDrops += group.length - writableCount;
              break;
            }
            bytes += part.bytes;
            writableCount++;
          }
          if (writableCount) {
            if (process.platform !== "win32" && (info.mode & 0o777) !== 0o600) await handle.chmod(0o600);
            // Reserve before writing: a failed write can still consume bytes.
            if (MAX_DISK_BYTES !== Infinity) state.remainingBytes -= bytes;
            await handle.writeFile(writableCount === 1 ? item.body : group.slice(0, writableCount).map(part => part.body).join(""));
          }
        } finally { await handle.close(); }
        state.dropped += group.length - writableCount;
        state.written += writableCount;
      } catch { state.errors++; state.dropped += group.length; }
    }
    state.items.splice(0, batch.length);
    state.bytes -= batch.reduce((sum, item) => sum + item.bytes, 0);
  })().catch(() => {
    state.errors++;
    state.dropped += state.items.length;
    state.items = [];
    state.bytes = 0;
    state.modules = null;
  }).finally(() => {
    state.pending = null;
    scheduleDrain();
  });
  return state.pending;
}

export function getRequestLogQueueMetrics() {
  return { depth: state.items.length, bytes: state.bytes, accepted: state.accepted, written: state.written, dropped: state.dropped, errors: state.errors,
    ...(MAX_DISK_BYTES !== Infinity && { budget_drops: state.budgetDrops, budget_remaining_bytes: state.remainingBytes }) };
}

export async function flushRequestLogs({ deadline = Date.now() + 5000, stop = false } = {}) {
  if (stop) state.stopped = true;
  while (state.items.length && Date.now() < deadline) {
    const wait = Math.max(0, deadline - Date.now());
    let timer;
    await Promise.race([drainBatch(), new Promise(resolve => { timer = setTimeout(resolve, wait); })]);
    clearTimeout(timer);
  }
  return { ...getRequestLogQueueMetrics(), drained: state.items.length === 0 };
}

const disabledLogger = Object.freeze({
  sessionPath: null, logClientRawRequest() {}, logRawRequest() {}, logOpenAIRequest() {}, logTargetRequest() {},
  logProviderResponse() {}, appendProviderChunk() {}, appendOpenAIChunk() {}, logConvertedResponse() {}, appendConvertedChunk() {}, logError() {},
});

export async function createRequestLogger(sourceFormat, targetFormat, model) {
  if (!isNode || !LOGGING_ENABLED || state.stopped) return disabledLogger;
  const identity = traceIdentity();
  let directory;
  try { directory = await logRoot(); } catch { state.errors++; return disabledLogger; }
  const session = `${safeSegment(sourceFormat)}_${safeSegment(targetFormat)}_${safeSegment(model)}_${Date.now()}_${crypto.randomUUID()}`;
  const json = (file, data) => enqueue(session, file, identity ? Object.assign(data, identity) : data);
  let dispatch = 0;
  const streamBytes = new Map();
  const chunk = (file, value) => {
    const accepted = streamBytes.get(file) || 0;
    if (state.stopped || state.items.length >= MAX_ITEMS || accepted >= REQUEST_LOG_STREAM_MAX_BYTES) { state.dropped++; return; }
    const body = JSON.stringify({ size: payloadSize(value) ?? 0 }) + "\n";
    const bytes = Buffer.byteLength(body);
    if (accepted + bytes > REQUEST_LOG_STREAM_MAX_BYTES) { state.dropped++; return; }
    if (enqueue(session, file, body, true)) streamBytes.set(file, accepted + bytes);
  };
  return {
    sessionPath: `${directory}/${session}`,
    logClientRawRequest(endpoint, body, headers = {}) { json("1_req_client.json", { endpoint: safeEndpoint(endpoint), headers: maskSensitiveHeaders(headers), body: safePayloadMetadata(body) }); },
    logRawRequest(body, headers = {}) { json("2_req_source.json", { headers: maskSensitiveHeaders(headers), body: safePayloadMetadata(body) }); },
    logOpenAIRequest(body) { json("3_req_openai.json", { body: safePayloadMetadata(body) }); },
    logTargetRequest(url, headers, body, status, responseHeaders, startedAt) {
      // The executor may return an HTTP failure, forced SSE or an immediate
      // success. Record the handoff before any body reader or credential retry.
      dispatch++;
      json(dispatch === 1 ? "4_req_target.json" : `4_req_target_${dispatch}.json`, {
        dispatch, url: safeUrl(url), headers: maskSensitiveHeaders(headers), body: safePayloadMetadata(body),
        ...(Number.isSafeInteger(startedAt) && startedAt >= 0 && startedAt <= 8.64e15 && { attemptStartedAt: new Date(startedAt).toISOString() }),
        response: responseMetadata(status, responseHeaders),
      });
    },
    logProviderResponse(status, statusText, headers, body) {
      const code = responseMetadata(status)?.status;
      json("5_res_provider.json", { status: code, statusText: code && statusText === STATUS_CODES[code] ? statusText : "",
        headers: maskSensitiveHeaders(headers), body: safePayloadMetadata(body) });
    },
    appendProviderChunk(value) { chunk("5_res_provider.txt", value); },
    appendOpenAIChunk(value) { chunk("6_res_openai.txt", value); },
    logConvertedResponse(body) { json("7_res_client.json", { body: safePayloadMetadata(body) }); },
    appendConvertedChunk(value) { chunk("7_res_client.txt", value); },
    logError(error) { json("6_error.json", { errorType: errorType(error) }); },
  };
}

export function logRequest() {}
export function logResponse() {}
export function logError(provider, detail) {
  if (!isNode || !LOGGING_ENABLED || state.stopped) return;
  try {
    const timestamp = new Date().toISOString();
    const source = safeSegment(provider);
    enqueue("errors", `${source}-${timestamp.slice(0, 10)}.log`, JSON.stringify({
      timestamp, ...traceIdentity(), type: "error", provider: source, model: safeSegment(ownValue(detail, "model")),
      url: safeUrl(ownValue(detail, "url")), errorType: errorType(ownValue(detail, "error")),
    }) + "\n", true);
  } catch { state.errors++; state.dropped++; }
}
