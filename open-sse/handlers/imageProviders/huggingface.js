// HuggingFace Inference API — returns binary image
import { nowSec, readImageProviderBytes, readImageProviderJson } from "./_base.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";

const BASE_URL = PROVIDER_MEDIA["huggingface"]?.imageConfig?.baseUrl;

export default {
  singleImage: true,
  responseFormat: "b64_json",
  buildUrl: (model) => `${BASE_URL}/${model}`,
  buildHeaders: (creds) => {
    const headers = { "Content-Type": "application/json" };
    const key = creds?.apiKey || creds?.accessToken;
    if (key) headers["Authorization"] = `Bearer ${key}`;
    return headers;
  },
  buildBody: (_model, body) => ({ inputs: body.prompt }),
  async parseResponse(response, { clientSignal, binaryOutput } = {}) {
    if (response.headers.get("content-type")?.toLowerCase().includes("application/json")) {
      return readImageProviderJson(response, clientSignal);
    }
    const buf = await readImageProviderBytes(response, clientSignal);
    return binaryOutput ? buf : { created: nowSec(), data: [{ b64_json: buf.toString("base64") }] };
  },
  normalize: (responseBody) => responseBody,
};
