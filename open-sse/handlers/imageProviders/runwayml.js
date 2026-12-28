// Runway ML — async submit + /tasks/{id} polling
import { nowSec } from "./_base.js";
import { pollImageJob } from "./jobs.js";
import { missingImage } from "./results.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { getProviderModels } from "../../config/providerModels.js";

const BASE_URL = PROVIDER_MEDIA["runwayml"]?.imageConfig?.baseUrl;

export default {
  singleImage: true,
  responseFormat: "url",
  buildUrl: model => {
    if (!getProviderModels("runwayml").some(row => row.id === model && row.kind === "image")) {
      throw Object.assign(new Error("Unsupported image model on this route"), { code: "model_not_supported" });
    }
    return `${BASE_URL}/text_to_image`;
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
    const size = body.size == null || body.size === "auto" ? "1024x1024" : body.size;
    if (!/^[1-9]\d{2,4}x[1-9]\d{2,4}$/.test(size)) throw new Error("Invalid image size");
    return { promptText: body.prompt, model, ratio: size.replace("x", ":"), ...(body.image ? { referenceImages: [{ uri: body.image }] } : {}) };
  },
  parseResponse: (response, options) => pollImageJob(response, options, data => {
    if (typeof data.id !== "string" || !data.id.trim()) throw missingImage();
    return {
      url: `${BASE_URL}/tasks/${encodeURIComponent(data.id)}`,
      result(value) {
        if (value.status === "SUCCEEDED") return value;
        if (!["PENDING", "RUNNING", "THROTTLED"].includes(value.status)) throw missingImage();
      },
    };
  }),
  normalize: (responseBody) => {
    const outputs = Array.isArray(responseBody.output) ? responseBody.output : [];
    return { created: nowSec(), data: outputs.map((url) => ({ url })) };
  },
};
