// NanoBanana API — async submit + poll record-info
import { nowSec, sizeToAspectRatio } from "./_base.js";
import { pollImageJob } from "./jobs.js";
import { missingImage } from "./results.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { getReviewedModelMetadata } from "../../providers/metadata/reviewed.js";

const IMG_CFG = PROVIDER_MEDIA["nanobanana"]?.imageConfig || {};
const SUBMIT_URL = IMG_CFG.baseUrl;
const POLL_BASE = IMG_CFG.pollUrl;

export default {
  responseFormat: "url",
  buildUrl: model => {
    // The legacy endpoint selects Flash implicitly. Pro has a different
    // endpoint and request format; do not bill a Flash job as another model.
    if (getReviewedModelMetadata("nanobanana", model)?.limits?.routeSupported !== true) {
      throw Object.assign(new Error("Unsupported image model on this route"), { code: "model_not_supported" });
    }
    return SUBMIT_URL;
  },
  buildHeaders: (creds) => {
    const headers = { "Content-Type": "application/json" };
    const key = creds?.apiKey || creds?.accessToken;
    if (key) headers["Authorization"] = `Bearer ${key}`;
    return headers;
  },
  buildBody: (_model, body) => {
    const ratio = sizeToAspectRatio(body.size);
    const isEdit = !!body.images?.length;
    const req = {
      prompt: body.prompt,
      type: isEdit ? "IMAGETOIAMGE" : "TEXTTOIAMGE",
      numImages: body.n || 1,
      image_size: ratio,
      // API requires callBackUrl; we poll instead so a dummy URL is fine.
      callBackUrl: "https://localhost/callback",
    };
    if (isEdit) req.imageUrls = body.images;
    return req;
  },
  parseResponse: (response, options) => pollImageJob(response, options, data => {
    const id = data.data?.taskId;
    if (data.code !== 200 || typeof id !== "string" || !id.trim()) throw missingImage();
    return {
      url: `${POLL_BASE}?taskId=${encodeURIComponent(id)}`,
      result(value) {
        if (value.code != null && value.code !== 200) throw missingImage();
        const flag = value.data?.successFlag;
        if (flag === 1) return value.data;
        if (flag !== 0) throw missingImage();
      },
    };
  }),
  normalize: responseBody => {
    const url = responseBody.response?.resultImageUrl;
    return { created: nowSec(), data: url ? [{ url }] : [] };
  },
};
