// Fal.ai — async submit + queue polling
import { nowSec, sizeToAspectRatio, assertImagePollingUrl } from "./_base.js";
import { pollImageJob } from "./jobs.js";
import { missingImage } from "./results.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";

const BASE_URL = PROVIDER_MEDIA["fal-ai"]?.imageConfig?.baseUrl;

export default {
  responseFormat: "url",
  buildUrl: (model) => `${BASE_URL}/${model}`,
  buildHeaders: (creds) => {
    const key = creds?.apiKey || creds?.accessToken;
    return { "Content-Type": "application/json", "Authorization": `Key ${key}` };
  },
  buildBody: (_model, body) => {
    const req = { prompt: body.prompt, num_images: body.n || 1 };
    if (body.size) req.image_size = sizeToAspectRatio(body.size);
    return req;
  },
  parseResponse: (response, options) => pollImageJob(response, options, data => {
    const status = assertImagePollingUrl(data.status_url, "fal-ai");
    const result = assertImagePollingUrl(data.response_url, "fal-ai");
    return {
      url: status,
      result(value, read) {
        if (value.status === "COMPLETED") return read(result);
        if (!["IN_QUEUE", "IN_PROGRESS"].includes(value.status)) throw missingImage();
      },
    };
  }),
  normalize: (responseBody) => {
    const images = Array.isArray(responseBody.images)
      ? responseBody.images
      : (responseBody.image ? [responseBody.image] : []);
    return { created: nowSec(), data: images.map((img) => ({ url: img.url || img })) };
  },
};
