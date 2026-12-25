// Black Forest Labs (FLUX) — async submit + polling_url
import { nowSec, parseMediaError, readImageProviderJson, assertImagePollingUrl, fetchImageProvider, POLL_INTERVAL_MS, POLL_TIMEOUT_MS } from "./_base.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { createAccountTransport } from "../../utils/accountTransport.js";

const BASE_URL = PROVIDER_MEDIA["black-forest-labs"]?.imageConfig?.baseUrl;

export default {
  async: true,
  buildUrl: (model) => `${BASE_URL}/${model}`,
  buildHeaders: (creds) => {
    const key = creds?.apiKey || creds?.accessToken;
    return { "Content-Type": "application/json", "x-key": key };
  },
  buildBody: (_model, body) => {
    const req = { prompt: body.prompt };
    if (body.size) {
      const [w, h] = body.size.split("x").map(Number);
      if (w) req.width = w;
      if (h) req.height = h;
    }
    if (body.image) req.image_prompt = body.image;
    return req;
  },
  async parseResponse(response, { headers, clientSignal, observeUsage, transport = createAccountTransport(null, { signal: clientSignal }) }) {
    const data = await readImageProviderJson(response, clientSignal);
    observeUsage?.(data);
    const pollingUrl = assertImagePollingUrl(data.polling_url, "black-forest-labs");
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await transport.sleep(POLL_INTERVAL_MS);
      const r = await fetchImageProvider(transport, pollingUrl, { headers: { "x-key": headers["x-key"], "Accept": "application/json" }, signal: clientSignal });
      if (!r.ok) {
        const diagnostics = await parseMediaError(r, observeUsage, clientSignal);
        throw Object.assign(new Error(diagnostics.message || `BFL status ${r.status}`), { upstreamStatus: r.status });
      }
      const s = await readImageProviderJson(r, clientSignal);
      observeUsage?.(s);
      clientSignal?.throwIfAborted();
      if (s.status === "Ready") return s;
      if (s.status === "Error" || s.status === "Failed") throw new Error(s.error || "BFL generation failed");
    }
    throw new Error("BFL polling timeout");
  },
  normalize: (responseBody) => {
    const sample = responseBody.result?.sample;
    if (sample) return { created: nowSec(), data: [{ url: sample }] };
    return { created: nowSec(), data: [] };
  },
};
