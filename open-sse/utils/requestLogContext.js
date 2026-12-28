import { AsyncLocalStorage } from "node:async_hooks";

// The Next server, instrumentation and the engine can load separate bundles.
// Store only server-owned identifiers, never requests, credentials or prompts.
export const requestLogContext = globalThis[Symbol.for("kitsunerouter.requestLogContext")] ??= new AsyncLocalStorage();

// A downstream reader can drive a stream after the handler's async scope has
// returned. Restore only the diagnostic scope, not the caller's entire context.
export function bindRequestLogContext(callback) {
  const context = requestLogContext.getStore();
  // An unscoped stream can also be consumed inside a different request.
  // Explicitly restore the absence of a scope rather than borrowing that ID.
  return callback && ((...args) => requestLogContext.run(context, callback, ...args));
}

export function requestLogPrefix(context) {
  return `[request_id=${context.requestId}]${context.attempt ? ` [attempt=${context.attempt}]` : ""}`;
}
