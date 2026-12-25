import { requestLogContext, requestLogPrefix } from "open-sse/utils/requestLogContext.js";

// An exception's message, cause and first stack line can contain the entire
// upstream response or a caller's prompt. Keep only a bounded local location.
export function logRequestFailure(surface, requestId, error) {
  const kind = error instanceof TypeError ? "TypeError" : error instanceof RangeError ? "RangeError"
    : error instanceof SyntaxError ? "SyntaxError" : "Error";
  let location;
  try {
    const stack = error && Object.getOwnPropertyDescriptor(error, "stack")?.value;
    if (typeof stack === "string") {
      location = /\n\s*at [^\r\n]*?[/\\]((?:src|open-sse)[/\\][\w./()\[\]\\-]{1,120}\.m?js:\d+:\d+)\)?(?:\r?\n|$)/.exec(stack.slice(0, 4096))?.[1];
    }
  } catch { /* Foreign error objects need not expose a stack. */ }
  const prefix = requestLogContext.getStore() && globalThis._consoleLogBufferState?.patched
    ? "" : `${requestLogPrefix({ requestId })} `;
  console.error(`${prefix}[${surface}] unhandled failure: ${kind}${location ? ` at ${location}` : ""}`);
}
