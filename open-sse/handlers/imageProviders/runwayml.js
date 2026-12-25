// Runway ML — async submit + /tasks/{id} polling
import { nowSec, parseMediaError, readImageProviderJson, sizeToAspectRatio, fetchImageProvider, POLL_INTERVAL_MS, POLL_TIMEOUT_MS } from "./_base.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { createAccountTransport } from "../../utils/accountTransport.js";

const BASE_URL = PROVIDER_MEDIA["runwayml"]?.imageConfig?.baseUrl;

export default {
  async: true,
  buildUrl: (model) => {
    // Image models (gen4_image*) → text_to_image; video models → image_to_video
    return `${BASE_URL}/${model.includes("image") ? "text_to_image" : "image_to_video"}`;
  },
  buildHeaders: (creds) => {
    const key = creds?.apiKey || creds?.accessToken;
    return {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${key}`,
      "X-Runway-Version": "2024-11-06",
    };
  },
  buildBody: (model, body) => {
    const isVideo = !model.includes("image");
    const ratio = sizeToAspectRatio(body.size);
    if (isVideo) {
      return { promptText: body.prompt, model, ratio, duration: 5, ...(body.image ? { promptImage: body.image } : {}) };
    }
    return { promptText: body.prompt, model, ratio, ...(body.image ? { referenceImages: [{ uri: body.image }] } : {}) };
  },
  async parseResponse(response, { headers, clientSignal, observeUsage, transport = createAccountTransport(null, { signal: clientSignal }) }) {
    const data = await readImageProviderJson(response, clientSignal);
    observeUsage?.(data);
    const { id } = data;
    if (!id) throw new Error("Runway: no task id returned");
    const taskUrl = `${BASE_URL}/tasks/${encodeURIComponent(id)}`;
    const deadline = Date.now() + POLL_TIMEOUT_MS;
    while (Date.now() < deadline) {
      await transport.sleep(POLL_INTERVAL_MS);
      const r = await fetchImageProvider(transport, taskUrl, { headers, signal: clientSignal });
      if (!r.ok) {
        const diagnostics = await parseMediaError(r, observeUsage, clientSignal);
        throw Object.assign(new Error(diagnostics.message || `Runway status ${r.status}`), { upstreamStatus: r.status });
      }
      const s = await readImageProviderJson(r, clientSignal);
      observeUsage?.(s);
      clientSignal?.throwIfAborted();
      if (s.status === "SUCCEEDED") return s;
      if (s.status === "FAILED" || s.status === "CANCELLED") throw new Error(s.failure || "Runway task failed");
    }
    throw new Error("Runway polling timeout");
  },
  normalize: (responseBody) => {
    const outputs = Array.isArray(responseBody.output) ? responseBody.output : [];
    return { created: nowSec(), data: outputs.map((url) => ({ url })) };
  },
};
