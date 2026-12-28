// Black Forest Labs (FLUX) — async submit + polling_url
import { nowSec, assertImagePollingUrl } from "./_base.js";
import { pollImageJob } from "./jobs.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { getProviderModels } from "../../config/providerModels.js";
import { missingImage } from "./results.js";

const BASE_URL = PROVIDER_MEDIA["black-forest-labs"]?.imageConfig?.baseUrl;

export default {
  singleImage: true,
  responseFormat: "url",
  buildUrl: (model) => `${BASE_URL}/${model}`,
  buildHeaders: (creds) => {
    const key = creds?.apiKey || creds?.accessToken;
    return { "Content-Type": "application/json", "x-key": key };
  },
  buildBody: (model, body) => {
    const req = { prompt: body.prompt };
    if (body.size && body.size !== "auto") {
      if (!/^[1-9]\d{1,4}x[1-9]\d{1,4}$/.test(body.size)) throw new Error("Invalid image size");
      [req.width, req.height] = body.size.split("x").map(Number);
    }
    if (body.image) {
      const row = getProviderModels("black-forest-labs").find(entry => entry.id === model);
      if (!row?.capabilities?.includes("edit")) throw new Error("This model does not support image edits");
      req.input_image = body.image;
    }
    return req;
  },
  parseResponse: (response, options) => pollImageJob(response, options, data => ({
    url: assertImagePollingUrl(data.polling_url, "black-forest-labs"),
    headers: { "x-key": options.headers["x-key"], "Accept": "application/json" },
    result(value) {
      if (value.status === "Ready") return value;
      if (value.status !== "Pending") throw missingImage();
    },
  })),
  normalize: (responseBody) => {
    const sample = responseBody.result?.sample;
    if (sample) return { created: nowSec(), data: [{ url: sample }] };
    return { created: nowSec(), data: [] };
  },
};
