// Google Gemini adapter (Nano Banana models)
import { nowSec, resolveImageReferences, sizeToAspectRatio } from "./_base.js";
import { googleImageData } from "./results.js";
import { imageReferences, rasterReference } from "./references.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { KITSUNE_API_USER_AGENT } from "../../config/clientVersions.js";

const BASE_URL = PROVIDER_MEDIA["gemini"]?.imageConfig?.baseUrl;

export default {
  singleImage: true,
  responseFormat: "b64_json",
  buildUrl: (model) => {
    const modelId = model.replace(/^models\//, "");
    if (!/^[\w.-]+$/.test(modelId)) throw new Error("Invalid image model");
    return `${BASE_URL}/${modelId}:generateContent`;
  },
  buildHeaders: (credentials) => ({
    "Content-Type": "application/json", "User-Agent": KITSUNE_API_USER_AGENT,
    "x-goog-api-key": credentials?.apiKey || credentials?.accessToken,
  }),
  buildBody: (_model, body, { clientSignal, transport } = {}) => {
    const imageConfig = {};
    if (body.size != null && body.size !== "auto") imageConfig.aspectRatio = sizeToAspectRatio(body.size);
    if (body.aspect_ratio != null) {
      const ratio = sizeToAspectRatio(body.aspect_ratio);
      if (imageConfig.aspectRatio && imageConfig.aspectRatio !== ratio) throw new Error("Conflicting size and aspect_ratio");
      imageConfig.aspectRatio = ratio;
    }
    if (body.resolution != null) {
      if (!/^[1248]k$/i.test(body.resolution)) throw new Error("Invalid image resolution");
      imageConfig.imageSize = body.resolution.toUpperCase();
    }
    const slots = imageReferences(body).map(value => rasterReference(value, { allowRemote: false, strict: true }));
    const build = () => {
      const parts = slots.map(({ mimeType, base64 }) => ({ inlineData: { mimeType, data: base64 } }));
      parts.push({ text: body.prompt });
      const generationConfig = { responseModalities: ["TEXT", "IMAGE"] };
      if (imageConfig.aspectRatio || imageConfig.imageSize) generationConfig.imageConfig = imageConfig;
      return { contents: [{ parts }], generationConfig };
    };
    return slots.length ? resolveImageReferences(slots, clientSignal, transport).then(build) : build();
  },
  normalize: responseBody => {
    const parts = responseBody.candidates?.[0]?.content?.parts || [];
    return { created: nowSec(), data: googleImageData(parts) };
  },
};
