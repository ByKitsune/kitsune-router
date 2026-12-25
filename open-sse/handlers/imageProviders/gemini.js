// Google Gemini adapter (Nano Banana models)
import { nowSec, resolveImageReferences } from "./_base.js";
import { imageReferences, rasterReference } from "./references.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { KITSUNE_API_USER_AGENT } from "../../config/clientVersions.js";

const BASE_URL = PROVIDER_MEDIA["gemini"]?.imageConfig?.baseUrl;

export default {
  buildUrl: (model) => {
    const modelId = model.replace(/^models\//, "");
    return `${BASE_URL}/${modelId}:generateContent`;
  },
  buildHeaders: (credentials) => ({
    "Content-Type": "application/json", "User-Agent": KITSUNE_API_USER_AGENT,
    "x-goog-api-key": credentials?.apiKey || credentials?.accessToken,
  }),
  buildBody: (_model, body, { clientSignal, transport } = {}) => {
    const slots = imageReferences(body).map(value => rasterReference(value, { allowRemote: false, strict: true }));
    const build = () => {
      const parts = slots.map(({ mimeType, base64 }) => ({ inlineData: { mimeType, data: base64 } }));
      parts.push({ text: body.prompt });
      return { contents: [{ parts }], generationConfig: { responseModalities: ["TEXT", "IMAGE"] } };
    };
    return slots.length ? resolveImageReferences(slots, clientSignal, transport).then(build) : build();
  },
  normalize: responseBody => {
    const parts = responseBody.candidates?.[0]?.content?.parts || [];
    const images = parts.map(part => part.inlineData || part.inline_data)
      .filter(image => image?.data).map(image => ({ b64_json: image.data }));
    return { created: nowSec(), data: images };
  },
};
