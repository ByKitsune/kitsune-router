// SD WebUI (AUTOMATIC1111) — local, noAuth
import { nowSec } from "./_base.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";

const BASE_URL = PROVIDER_MEDIA["sdwebui"]?.imageConfig?.baseUrl;

export default {
  noAuth: true,
  responseFormat: "b64_json",
  buildUrl: () => BASE_URL,
  buildHeaders: () => ({ "Content-Type": "application/json" }),
  buildBody: (_model, body) => {
    const size = body.size == null || body.size === "auto" ? "1024x1024" : body.size;
    if (!/^[1-9]\d{1,4}x[1-9]\d{1,4}$/.test(size)) throw new Error("Invalid image size");
    const [width, height] = size.split("x").map(Number);
    return { prompt: body.prompt, width, height, steps: 20, batch_size: body.n ?? 1 };
  },
  normalize: (responseBody) => {
    const images = Array.isArray(responseBody.images) ? responseBody.images.map((img) => ({ b64_json: img })) : [];
    return { created: nowSec(), data: images };
  },
};
