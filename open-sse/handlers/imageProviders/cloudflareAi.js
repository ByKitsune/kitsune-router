import { invalidImageReference, nowSec, readImageProviderBytes, readImageProviderJson, resolveImageReferences } from "./_base.js";
import {
  CLOUDFLARE_FIXED_IMAGE_MODEL, CLOUDFLARE_MULTIPART_IMAGE_MODELS,
  IMAGE_RESPONSE_BODY_TIMEOUT_MS, MAX_IMAGE_BYTES, MAX_IMAGE_RESPONSE_BYTES,
} from "../../config/mediaConfig.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { rasterReference } from "./references.js";
import { detectImageMime } from "../../translator/concerns/image.js";
import { getProviderModels } from "../../config/providerModels.js";
import { failedImageState, missingImage } from "./results.js";

const BASE_URL = PROVIDER_MEDIA["cloudflare-ai"]?.imageConfig?.baseUrl;

const OPTIONAL_FIELDS = [
  "negative_prompt",
  "guidance",
  "seed",
  "num_steps",
  "steps",
  "strength",
];

function getDimensions(body) {
  const dimensions = {};
  if (body.size != null && body.size !== "auto") {
    if (!/^[1-9]\d{1,4}x[1-9]\d{1,4}$/.test(body.size)) throw new Error("Invalid image size");
    [dimensions.width, dimensions.height] = body.size.split("x").map(Number);
  }
  for (const key of ["width", "height"]) {
    if (body[key] == null) continue;
    const value = body[key];
    if (!Number.isSafeInteger(value) || value <= 0 || (dimensions[key] !== undefined && dimensions[key] !== value)) {
      throw new Error(`Invalid or conflicting image ${key}`);
    }
    dimensions[key] = value;
  }
  return dimensions;
}

function imageReference(value) {
  if (value == null) return null;
  if (Array.isArray(value)) {
    if (value.length > MAX_IMAGE_BYTES) throw invalidImageReference("Reference image exceeds size limit");
    if (!value.length || value.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
      throw invalidImageReference("Expected an image byte array");
    }
    if (!detectImageMime(value)) throw invalidImageReference();
    return { bytes: value, base64: Buffer.from(value).toString("base64") };
  }
  return rasterReference(value);
}

function addOptionalFields(target, body, append) {
  for (const key of OPTIONAL_FIELDS) {
    const value = body[key];
    if (value === undefined || value === null || value === "") continue;
    append(target, key, value);
  }
}

async function buildJsonBody(model, body, signal, transport) {
  const req = { prompt: body.prompt };
  if (model === CLOUDFLARE_FIXED_IMAGE_MODEL) {
    // The model's fixed-size schema rejects width and height, even for 1024².
    if (Object.values(getDimensions(body)).some(value => value !== 1024)) throw new Error("This image model supports only 1024x1024");
    for (const field of OPTIONAL_FIELDS) {
      if (field !== "steps" && field !== "seed" && body[field] != null) throw new Error(`Unsupported image parameter: ${field}`);
    }
  } else Object.assign(req, getDimensions(body));

  addOptionalFields(req, body, (target, key, value) => {
    target[key] = value;
  });

  const mask = body.mask_image ?? body.maskImage ?? body.mask;
  if (body.image == null && mask == null) return req;
  const row = getProviderModels("cloudflare-ai").find(entry => entry.id === model);
  if (!row?.capabilities?.includes("edit") || (mask != null && !row.capabilities.includes("mask"))) {
    throw invalidImageReference("This image model does not support the requested edit");
  }
  const [imageData, maskData] = await resolveImageReferences(
    [imageReference(body.image), imageReference(mask)], signal, transport,
  );
  signal?.throwIfAborted();
  // Expand to the provider's byte arrays only after every download succeeds.
  if (imageData) {
    req.image_b64 = imageData.base64;
    req.image = imageData.bytes ?? Array.from(Buffer.from(imageData.base64, "base64"));
  }
  if (maskData) {
    req.mask_b64 = maskData.base64;
    req.mask = maskData.bytes ?? Array.from(Buffer.from(maskData.base64, "base64"));
    req.mask_image = req.mask;
  }

  return req;
}

function buildMultipartBody(body) {
  if (body.image != null || body.mask_image != null || body.maskImage != null || body.mask != null) {
    throw invalidImageReference("Reference images are not supported for this multipart image model");
  }
  const form = new FormData();
  form.append("prompt", body.prompt);

  const dimensions = getDimensions(body);
  for (const [key, value] of Object.entries(dimensions)) {
    form.append(key, String(value));
  }

  addOptionalFields(form, body, (target, key, value) => {
    target.append(key, String(value));
  });

  return form;
}

function imageItemFromString(value) {
  if (typeof value !== "string" || !value) return null;
  if (/^data:image\/[^;]+;base64,/i.test(value)) {
    return { b64_json: value.replace(/^data:image\/[^;]+;base64,/i, "") };
  }
  if (/^https?:\/\//i.test(value)) return { url: value };
  return { b64_json: value };
}

function normalizeCloudflareResponse(responseBody) {
  let result = responseBody?.result ?? responseBody;
  if (failedImageState(result)) throw missingImage();
  if (Array.isArray(result?.responses)) {
    if (result.responses.length !== 1 || failedImageState(result.responses[0])) throw missingImage();
    result = result.responses[0]?.result;
    if (failedImageState(result)) throw missingImage();
  }
  if (Array.isArray(result?.data)) return result.created == null ? { created: nowSec(), data: result.data } : result;
  const item = imageItemFromString(typeof result === "string" ? result : result?.image);
  return {
    created: nowSec(),
    data: item ? [item] : [],
  };
}

export default {
  singleImage: true,
  buildUrl: (model, creds) => {
    const accountId = creds?.providerSpecificData?.accountId;
    if (!accountId) throw new Error("cloudflare-ai requires accountId in providerSpecificData");
    return `${BASE_URL}/${accountId}/ai/run/${model}`;
  },

  buildHeaders: (creds, requestBody) => {
    const headers = {};
    const isMultipart = typeof FormData !== "undefined" && requestBody instanceof FormData;
    if (!isMultipart) {
      headers["Content-Type"] = "application/json";
    }
    const key = creds?.apiKey || creds?.accessToken;
    if (key) headers.Authorization = `Bearer ${key}`;
    return headers;
  },

  buildBody: async (model, body, { clientSignal, transport } = {}) => (
    CLOUDFLARE_MULTIPART_IMAGE_MODELS.has(model)
      ? buildMultipartBody(body)
      : await buildJsonBody(model, body, clientSignal, transport)
  ),

  async parseResponse(response, { observeUsage, clientSignal, binaryOutput } = {}) {
    const contentType = (response.headers.get("Content-Type") || "").toLowerCase();
    if (contentType.startsWith("image/") || contentType.startsWith("application/octet-stream")) {
      const buf = await readImageProviderBytes(response, clientSignal);
      clientSignal?.throwIfAborted();
      if (binaryOutput) return buf;
      if (!detectImageMime(buf)) throw missingImage();
      return {
        created: nowSec(),
        data: [{ b64_json: buf.toString("base64") }],
      };
    }

    // Workers AI also returns bare JSON strings containing base64 or a URL.
    const json = await readImageProviderJson(
      response, clientSignal, MAX_IMAGE_RESPONSE_BYTES, IMAGE_RESPONSE_BODY_TIMEOUT_MS, { allowString: true },
    );
    observeUsage?.(json);
    clientSignal?.throwIfAborted();
    return json;
  },

  normalize: normalizeCloudflareResponse,
};
