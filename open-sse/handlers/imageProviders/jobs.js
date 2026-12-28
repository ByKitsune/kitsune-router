import { createAccountTransport } from "../../utils/accountTransport.js";
import { fetchImageProvider, imageProviderDenial, parseMediaError, POLL_INTERVAL_MS, POLL_TIMEOUT_MS, readImageProviderJson, sleep } from "./_base.js";
import { missingImage } from "./results.js";

// A job, its status polls and its optional result GET are one paid attempt.
// The poll budget includes waits, transport and body reads, not just the time
// at which a new poll starts. A timeout never authorizes another submission.
export async function pollImageJob(response, { provider, headers, clientSignal, observeUsage, transport }, prepare) {
  async function document(response, signal) {
    if (!response.ok) {
      const diagnostic = await parseMediaError(response, observeUsage, signal, provider);
      throw Object.assign(new Error(diagnostic.message), diagnostic, { upstreamStatus: diagnostic.statusCode, noReplay: true });
    }
    const value = await readImageProviderJson(response, signal);
    observeUsage?.(value);
    signal?.throwIfAborted();
    const denied = imageProviderDenial(provider, value);
    if (denied) throw Object.assign(new Error(denied.message), denied);
    if (value.success === false || value.error != null || value.errors?.length ||
        /^(?:failed|failure|error|canceled|cancelled|incomplete|expired)$/i.test(value.status)) throw missingImage();
    return value;
  }

  const job = prepare(await document(response, clientSignal));
  transport ??= createAccountTransport(null, { signal: clientSignal });
  const timer = new AbortController();
  const signal = clientSignal ? AbortSignal.any([clientSignal, timer.signal]) : timer.signal;
  const timeout = setTimeout(() => timer.abort(new DOMException("Image job timed out", "TimeoutError")), POLL_TIMEOUT_MS);
  timeout.unref?.();
  const read = async url => document(await fetchImageProvider(transport, url, { headers: job.headers ?? headers, signal }), signal);
  try {
    for (;;) {
      await sleep(POLL_INTERVAL_MS, signal);
      const value = await read(job.url);
      const result = await job.result(value, read);
      if (result != null) return result;
    }
  } catch (error) {
    signal.throwIfAborted();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
