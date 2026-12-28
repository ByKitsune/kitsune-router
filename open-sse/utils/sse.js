export const SSE_LIMITS = Object.freeze({ eventChars: 64 * 1024 * 1024, outputItems: 65536 });
export const SSE_COMPLETION_GRACE_MS = 3000;

export function createSSEParser({ mode = "sse", maxEventChars = SSE_LIMITS.eventChars, allowIndentedData = false, responses = false, emptyEvents, onUnknownField } = {}) {
  if (mode !== "sse" && mode !== "ndjson") throw new TypeError("Unsupported stream framing");
  // Replacement decoding can silently change tool arguments or make a
  // malformed denial look like trustworthy provider JSON.
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const lineEnding = /[\r\n]/g;
  let lineParts = [];
  let lineBlocks = [];
  let lineLength = 0;
  let eventLength = 0;
  let firstData = null;
  let dataParts = null;
  let dataBlocks = null;
  let eventName = null;
  let trailingName;
  let skipLF = false;
  let ended = false;
  let scannedChars = 0;

  const resetEvent = () => { firstData = null; dataParts = null; dataBlocks = null; eventName = null; trailingName = undefined; eventLength = 0; };
  const dispatch = () => {
    let event = null;
    if (firstData !== null) {
      let data = firstData;
      if (dataBlocks) {
        if (dataParts.length) dataBlocks.push(dataParts.join("\n"));
        data = dataBlocks.join("\n");
      } else if (dataParts) data = dataParts.join("\n");
      // A relay can concatenate two sentinels without the SSE delimiter.
      // Never split a JSON value merely because its text contains "data:".
      if (data.length >= 17 && data.trimStart().startsWith("[DONE]") && /^\s*\[DONE\](?:\s*data:\s*\[DONE\])+\s*$/.test(data)) data = "[DONE]";
      event = { event: trailingName === undefined ? eventName : trailingName, data };
    } else if (eventName && emptyEvents?.has(eventName)) {
      // Only adapters with an explicit data-less control event opt in.
      event = { event: eventName, data: "" };
    }
    resetEvent();
    return event;
  };
  const appendLine = part => {
    lineParts.push(part);
    lineLength += part.length;
    if (lineParts.length === 1024) { lineBlocks.push(lineParts.join("")); lineParts = []; }
  };
  const takeLine = part => {
    if (part) appendLine(part);
    lineBlocks.push(lineParts.join(""));
    const value = lineBlocks.join("");
    lineParts = []; lineBlocks = []; lineLength = 0;
    return value;
  };
  const line = (value) => {
    if (mode === "ndjson") return value.trim() ? { event: null, data: value } : null;
    if (allowIndentedData && (value[0] === " " || value[0] === "\t")) {
      const trimmed = value.trimStart();
      if (!trimmed || trimmed.startsWith("data:")) value = trimmed;
    }
    if (value === "") return dispatch();
    if (value[0] === ":") return null;
    const colon = value.indexOf(":");
    const field = colon < 0 ? value : value.slice(0, colon);
    let content = colon < 0 ? "" : value.slice(colon + 1);
    if (content[0] === " ") content = content.slice(1);
    // Some Responses relays omit blank lines between complete JSON records.
    // Split only at real field boundaries, never at a transport chunk split
    // inside a JSON string or between two lines of a pretty-printed object.
    let previous = null;
    if (responses && field === "data" && firstData !== null && !dataParts &&
        firstData.trimEnd().endsWith("}") && /^(?:\{|\[DONE\])/.test(content.trimStart())) {
      const nextName = trailingName;
      trailingName = undefined;
      previous = dispatch();
      eventName = nextName || null;
      eventLength = value.length + 1 + (eventName?.length || 0);
    }
    if (field === "data") {
      // A single data line can dispatch directly. Allocate the multiline
      // accumulator only when a second field arrives, including empty fields.
      if (firstData === null) firstData = content;
      else {
        (dataParts ??= [firstData]).push(content);
        if (dataParts.length === 1024) {
          (dataBlocks ??= []).push(dataParts.join("\n"));
          dataParts = [];
        }
      }
    } else if (field === "event") {
      // A field after data is valid SSE. Assign it to the next record only
      // if another complete JSON record actually follows without a separator.
      if (responses && firstData !== null) trailingName = content || null;
      else eventName = content || null;
    } else if (onUnknownField && field !== "id" && field !== "retry" && value.trim()) {
      onUnknownField();
    }
    return previous;
  };
  function* scan(text) {
    if (text.length === 1) {
      // Byte-fragmented transports otherwise pay the bulk scanner setup once
      // per character, even though there is no delimiter search to perform.
      const code = text.charCodeAt(0);
      scannedChars++;
      if (skipLF) { skipLF = false; if (code === 10) return; }
      if (++eventLength > maxEventChars) throw new RangeError("Upstream stream event exceeds limit");
      if (code !== 10 && code !== 13) { appendLine(text); return; }
      skipLF = code === 13;
      const event = line(lineLength ? takeLine("") : "");
      if (mode === "ndjson") eventLength = 0;
      if (event) yield event;
      return;
    }
    let start = 0;
    if (skipLF && text.length) {
      skipLF = false;
      if (text.charCodeAt(0) === 10) { scannedChars++; start = 1; }
    }
    while (start < text.length) {
      // Search only through the next line ending. A generator paused after one
      // event must not scan/allocate the unused suffix of a large network chunk.
      let cursor;
      if (text.length - start <= 8) {
        // Tiny transport fragments cost less to inspect inline than invoking
        // the delimiter search; bulk text still stays out of the JS loop.
        for (cursor = start; cursor < text.length; cursor++) {
          const code = text.charCodeAt(cursor);
          if (code === 10 || code === 13) break;
        }
      } else {
        lineEnding.lastIndex = start;
        const ending = lineEnding.exec(text);
        cursor = ending ? ending.index : text.length;
      }
      const hasEnding = cursor < text.length;
      const consumed = cursor - start + (hasEnding ? 1 : 0);
      if (eventLength + consumed > maxEventChars) {
        const throughLimit = Math.max(1, Math.floor(maxEventChars - eventLength) + 1);
        scannedChars += throughLimit;
        eventLength += throughLimit;
        throw new RangeError("Upstream stream event exceeds limit");
      }
      scannedChars += consumed;
      eventLength += consumed;
      if (!hasEnding) { appendLine(text.slice(start)); break; }
      const part = text.slice(start, cursor);
      const value = lineLength ? takeLine(part) : part;
      start = cursor + 1;
      skipLF = text.charCodeAt(cursor) === 13;
      const event = line(value);
      if (mode === "ndjson") eventLength = 0;
      if (event) yield event;
      if (skipLF && start < text.length) {
        skipLF = false;
        if (text.charCodeAt(start) === 10) { scannedChars++; start++; }
      }
    }
  }

  return {
    *feed(chunk) {
      if (ended) return;
      yield* scan(typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true }));
    },
    *end() {
      if (ended) return;
      ended = true;
      yield* scan(decoder.decode());
      if (lineLength) {
        const event = line(takeLine(""));
        if (event) yield event;
      }
      if (mode === "sse") {
        const event = dispatch();
        if (event) yield event;
      }
      eventLength = 0;
    },
    reset() { ended = true; lineParts = []; lineBlocks = []; lineLength = 0; resetEvent(); },
    getStats: () => ({ scannedChars, pendingChars: eventLength, pendingLineChars: lineLength }),
  };
}

export function parseSSEEvent(event, options) {
  if (event.data.trim() === "[DONE]") return { done: true };
  const value = JSON.parse(event.data);
  if (options?.allowGoogleBatch) {
    const batch = Array.isArray(value) ? value : value?.data;
    if (Array.isArray(batch)) {
      if (batch.length > SSE_LIMITS.outputItems) throw new RangeError("Upstream Google stream batch exceeds limit");
      for (const entry of batch) validateStreamEvent(entry);
      if (batch === value) return value;
    }
  }
  validateStreamEvent(value);
  return value;
}

export function validateStreamEvent(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("Invalid upstream stream event");
  for (const field of ["output_index", "content_index", "summary_index", "index"]) {
    if (value[field] !== undefined && !isValidStreamIndex(value[field])) throw new RangeError("Invalid upstream stream index");
  }
  if (Array.isArray(value.choices)) for (const choice of value.choices) {
    if (choice?.index !== undefined && !isValidStreamIndex(choice.index)) throw new RangeError("Invalid upstream choice index");
    if (Array.isArray(choice?.delta?.tool_calls)) for (const call of choice.delta.tool_calls) {
      if (call?.index !== undefined && !isValidStreamIndex(call.index)) throw new RangeError("Invalid upstream tool index");
    }
  }
  for (const output of [value.response?.output, value.output]) {
    if (Array.isArray(output) && output.length > SSE_LIMITS.outputItems) throw new RangeError("Upstream Responses output exceeds limit");
    if (Array.isArray(output)) for (const item of output) {
      if ((Array.isArray(item?.content) && item.content.length > SSE_LIMITS.outputItems) ||
          (Array.isArray(item?.summary) && item.summary.length > SSE_LIMITS.outputItems)) throw new RangeError("Upstream Responses content exceeds limit");
    }
  }
}

export function streamEventPayload(event, value) {
  return event.event === "error" && !value.type && !value.error && !Array.isArray(value) && !Array.isArray(value?.data)
    ? { ...value, type: "error" } : value;
}

export function isValidStreamIndex(index) {
  return Number.isSafeInteger(index) && index >= 0 && index < SSE_LIMITS.outputItems;
}

export async function consumeSSEStream(stream, onEvent, { mode = "sse", signal, deadline, idleTimeoutMs, onActivity, allowIndentedData, responses } = {}) {
  const parser = createSSEParser({ mode, allowIndentedData, responses });
  const reader = stream.getReader();
  let eof = false;
  let cancelled = false;
  const cancel = reason => {
    if (eof || cancelled) return;
    cancelled = true;
    // A transport can leave its cleanup promise pending after the local read
    // is closed. Returning the parsed result must stay independent of it.
    void reader.cancel(reason).catch(() => {});
  };
  const onAbort = () => { void cancel(signal.reason); };
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    if (signal?.aborted) throw signal.reason || new Error("aborted");
    let idleDeadline = idleTimeoutMs > 0 ? Date.now() + idleTimeoutMs : Infinity;
    for (;;) {
      const until = deadline?.() ?? Infinity;
      const expires = Math.min(until, idleDeadline);
      let result;
      if (expires === Infinity) result = await reader.read();
      else {
        const remaining = expires - Date.now();
        let timer;
        try {
          if (remaining > 0) result = await Promise.race([
            reader.read(), new Promise(resolve => { timer = setTimeout(resolve, remaining); }),
          ]);
        } finally { clearTimeout(timer); }
      }
      if (signal?.aborted) throw signal.reason || new Error("aborted");
      if (!result) {
        if (until <= idleDeadline) break;
        const stallError = new Error(`Upstream stream stalled (no data for ${idleTimeoutMs}ms)`);
        stallError.code = "stream_stall_timeout";
        throw stallError;
      }
      if (result.done) {
        eof = true;
        const tail = parser.end();
        for (const event of tail) if (onEvent(event, tail) === false) break;
        break;
      }
      if (result.value.byteLength === 0 || result.value === "") {
        // Do not let empty transport reads reset the idle budget or starve
        // the abort/deadline tasks of a synchronously producing stream.
        await new Promise(resolve => setImmediate(resolve));
        continue;
      }
      if (idleTimeoutMs > 0) idleDeadline = Date.now() + idleTimeoutMs;
      onActivity?.();
      let stop = false;
      // A terminal consumer may inspect a paired accounting frame from
      // these bytes. Never read the network to look past a failed response.
      const events = parser.feed(result.value);
      for (const event of events) {
        if (onEvent(event, events) === false) { stop = true; break; }
      }
      if (stop) break;
    }
  } finally {
    signal?.removeEventListener("abort", onAbort);
    parser.reset();
    cancel(signal?.reason);
    reader.releaseLock();
  }
}

export function createEventTransform(transformer) {
  let output;
  let input;
  let closed = false;
  let stopped = false;
  let pending = [];
  let waiters = [];
  let failure = null;
  const wake = () => { const current = waiters; waiters = []; for (const resolve of current) resolve(); };
  const drain = () => {
    while (!closed && pending.length && output.desiredSize > 0) output.enqueue(pending.shift());
    if (!closed && stopped && !pending.length) { closed = true; output.close(); }
    wake();
  };
  const controller = {
    enqueue(value) { if (closed || stopped) return; pending.push(value); drain(); },
    error(error) { failure = error; pending = []; if (!closed) { closed = true; output.error(error); } input?.error(error); wake(); },
    terminate() { stopped = true; drain(); },
    async ready() {
      while (!closed && (pending.length || output.desiredSize <= 0)) await new Promise(resolve => waiters.push(resolve));
      if (failure) throw failure;
    },
    get desiredSize() { return output.desiredSize; },
  };
  const readable = new ReadableStream({
    start(value) { output = value; },
    pull() { drain(); },
    cancel(reason) {
      closed = true; stopped = true; pending = [];
      input?.error(reason || new Error("Stream cancelled"));
      wake();
      return transformer.cancel?.(reason);
    },
  }, { highWaterMark: 1 });
  const writable = new WritableStream({
    start(value) { input = value; transformer.start?.(controller); },
    async write(chunk) {
      if (stopped) return;
      try { await transformer.transform(chunk, controller); } catch (error) { controller.error(error); throw error; }
    },
    async close() {
      if (stopped) return;
      try { await transformer.flush?.(controller); controller.terminate(); } catch (error) { controller.error(error); throw error; }
    },
    abort(reason) { controller.error(reason); return transformer.cancel?.(reason); },
  }, { highWaterMark: 1 });
  return {
    readable, writable,
    whenClosed: new Promise(resolve => {
      const check = () => { if (closed) resolve(); else waiters.push(check); };
      check();
    }),
  };
}

export function sseChunk(data) {
  return `data: ${JSON.stringify(data)}\n\n`;
}

// Build OpenAI chat.completion.chunk SSE frame. Key order: id, object, created, model, choices.
export function chatChunkSse({ id, created, model, delta, finishReason = null }) {
  return sseChunk({
    id,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
  });
}
