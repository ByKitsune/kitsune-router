import { AUDIO_RESPONSE_BODY_TIMEOUT_MS, MAX_TRANSCRIPTION_RESPONSE_BYTES } from "../../config/mediaConfig.js";
import { createSSEParser, parseSSEEvent, streamEventPayload } from "../../utils/sse.js";
import { MediaBodyError } from "../../utils/mediaBody.js";
import { invalidTranscript, validDiarizedSegment } from "./transcripts.js";
import { AudioProviderError, observeAudioDocument } from "../audioTransport.js";

// File transcripts end in transcript.text.done, not a chat [DONE] sentinel.
// Own exactly one reader. A downstream cancel, a stalled or broken body and
// a native error are not evidence of successful account recovery.
export function streamTranscript(response, signal, audio, format) {
  if (!response.body) throw invalidTranscript();
  const reader = response.body.getReader();
  const parser = createSSEParser({
    maxEventChars: MAX_TRANSCRIPTION_RESPONSE_BYTES,
    emptyEvents: new Set(["error", "transcript.text.done", "transcript.text.segment"]),
  });
  const encoder = new TextEncoder();
  let bytes = 0;
  let heardSpeech = false;
  let hasSegments = false;
  let events;
  let ended = false;
  let settled = false;
  let controller;
  let settle;
  let timer;
  const transcriptCompleted = new Promise(resolve => { settle = resolve; });
  function finish(success, error, diagnostics) {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
    parser.reset();
    void reader.cancel().catch(() => {});
    reader.releaseLock();
    if (success) {
      controller.close();
      settle(true);
      return;
    }
    const status = signal?.aborted || error === undefined ? "aborted" : "error";
    const finished = () => {
      settle(false);
      if (error !== undefined) controller.error(error);
    };
    // Release the socket immediately. The terminal failure, not a detached
    // second reader, owns any earlier usage and late account decision.
    if (!audio?.complete) return finished();
    const completion = audio.complete(status, diagnostics);
    if (status === "aborted") {
      void completion.catch(() => {}); // The recorder reports late acceptance failures.
      return finished();
    }
    return completion.then(finished, failure => {
      settle(false);
      if (error !== undefined) controller.error(failure);
    });
  }
  const onAbort = () => finish(false, signal.reason ?? new DOMException("Transcription cancelled", "AbortError"));
  const armDeadline = () => {
    clearTimeout(timer);
    timer = setTimeout(() => finish(false, new MediaBodyError("media_body_timeout", "Transcription stream stalled")), AUDIO_RESPONSE_BODY_TIMEOUT_MS);
    timer.unref?.();
  };
  const body = new ReadableStream({
    start(output) {
      controller = output;
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) onAbort();
      else armDeadline();
    },
    async pull() {
      try {
        // A single event may span many reads, or one read may contain many
        // events. Advance only until this pull can supply one complete frame.
        for (;;) {
          const event = events?.next().value;
          if (!event) {
            if (ended) throw invalidTranscript();
            const { done, value } = await reader.read();
            if (settled) return;
            if (done) {
              ended = true;
              events = parser.end();
              continue;
            }
            if (!value.byteLength) {
              await new Promise(resolve => setImmediate(resolve));
              if (settled) return;
              continue;
            }
            bytes += value.byteLength;
            if (bytes > MAX_TRANSCRIPTION_RESPONSE_BYTES) throw invalidTranscript();
            armDeadline();
            events = parser.feed(value);
            continue;
          }
          const frame = streamEventPayload(event, parseSSEEvent(event));
          if (event.event && event.event !== frame.type && !(event.event === "error" && frame.error)) {
            // Retain measurements, not access-policy evidence, from a frame
            // whose SSE event name contradicts its JSON payload.
            audio?.observe(frame);
            throw invalidTranscript();
          }
          observeAudioDocument(frame, audio);
          const terminal = frame.type === "transcript.text.done";
          if (terminal) {
            if (typeof frame.text !== "string" || (heardSpeech && !frame.text.trim())
              || (format === "diarized_json" && frame.text.trim() && !hasSegments)) throw invalidTranscript();
          } else if (frame.type === "transcript.text.delta" && typeof frame.delta === "string") {
            heardSpeech ||= !!frame.delta.trim();
          } else if (frame.type === "transcript.text.segment" && validDiarizedSegment(frame)) {
            hasSegments = true;
            heardSpeech = true;
          } else throw invalidTranscript();
          if (terminal && audio?.complete) {
            clearTimeout(timer);
            await audio.complete("success");
            if (settled) return;
          }
          const name = event.event ? `event: ${event.event}\n` : "";
          controller.enqueue(encoder.encode(`${name}data: ${event.data.replaceAll("\n", "\ndata: ")}\n\n`));
          if (terminal) finish(true);
          return;
        }
      } catch (error) {
        const failure = error instanceof AudioProviderError ? error.result : null;
        const message = failure?.diagnostics?.code ? failure.error : "Invalid or incomplete transcription stream";
        return finish(false, invalidTranscript(message), failure?.diagnostics);
      }
    },
    cancel() { finish(false); },
  }, { highWaterMark: 0 });
  return { success: true, transcriptCompleted, response: new Response(body, { headers: {
    "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform",
    "Access-Control-Allow-Origin": "*", "X-Accel-Buffering": "no", "x-should-retry": "false",
  } }) };
}
