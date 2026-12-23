import { invalidImageReference, nowSec, readImageProviderBytes, readImageProviderJson, resolveImageReferences } from "./_base.js";
import { IMAGE_RESPONSE_BODY_TIMEOUT_MS, MAX_IMAGE_BYTES, MAX_IMAGE_RESPONSE_BYTES } from "../../config/mediaConfig.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";

const BASE_URL = PROVIDER_MEDIA["cloudflare-ai"]?.imageConfig?.baseUrl;

const MULTIPART_MODELS = new Set([
  "@cf/black-forest-labs/flux-2-dev",
  "@cf/black-forest-labs/flux-2-klein-4b",
  "@cf/black-forest-labs/flux-2-klein-9b",
]);

const OPTIONAL_FIELDS = [
  "negative_prompt",
  "guidance",
  "seed",
  "num_steps",
  "steps",
  "strength",
];

function sizeToDimensions(size) {
  const match = /^(\d+)x(\d+)$/.exec(String(size || ""));
  if (!match) return {};
  return {
    width: Number(match[1]),
    height: Number(match[2]),
  };
}

function getDimensions(body) {
  return {
    ...sizeToDimensions(body.size),
    ...(Number.isFinite(Number(body.width)) ? { width: Number(body.width) } : {}),
    ...(Number.isFinite(Number(body.height)) ? { height: Number(body.height) } : {}),
  };
}

function imageReference(value) {
  if (value == null) return null;
  if (Array.isArray(value)) {
    if (value.length > MAX_IMAGE_BYTES) throw invalidImageReference("Reference image exceeds size limit");
    if (!value.length || value.some(byte => !Number.isInteger(byte) || byte < 0 || byte > 255)) {
      throw invalidImageReference("Expected an image byte array");
    }
    return { bytes: value, base64: Buffer.from(value).toString("base64") };
  }
  if (typeof value !== "string") throw invalidImageReference();
  const trimmed = value.trim();
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return { base64: trimmed.replace(/^data:image\/[^;]+;base64,/i, "") };
}

function addOptionalFields(target, body, append) {
  for (const key of OPTIONAL_FIELDS) {
    const value = body[key];
    if (value === undefined || value === null || value === "") continue;
    append(target, key, value);
  }
}

async function buildJsonBody(body, signal, transport) {
  const req = { prompt: body.prompt, ...getDimensions(body) };

  addOptionalFields(req, body, (target, key, value) => {
    target[key] = value;
  });

  const mask = body.mask_image || body.maskImage || body.mask;
  if (body.image == null && mask == null) return req;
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
  if (responseBody?.created && Array.isArray(responseBody?.data)) return responseBody;

  const result = responseBody?.result ?? responseBody;
  const queuedResponse = Array.isArray(result?.responses)
    ? result.responses.find((item) => item?.success !== false)?.result
    : null;
  if (queuedResponse) return normalizeCloudflareResponse(queuedResponse);

  const image =
    (typeof result === "string" ? result : null) ||
    result?.image ||
    result?.data?.[0]?.b64_json ||
    result?.data?.[0]?.url;

  const item = imageItemFromString(image);
  return {
    created: nowSec(),
    data: item ? [item] : [],
  };
}

export default {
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
    MULTIPART_MODELS.has(model)
      ? buildMultipartBody(body)
      : await buildJsonBody(body, clientSignal, transport)
  ),

  async parseResponse(response, { observeUsage, clientSignal } = {}) {
    const contentType = (response.headers.get("Content-Type") || "").toLowerCase();
    if (contentType.startsWith("image/")) {
      const buf = await readImageProviderBytes(response, clientSignal);
      clientSignal?.throwIfAborted();
      if (!buf.length) throw new Error("Image provider returned an empty response");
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
    observeUsage?.(json.result);
    clientSignal?.throwIfAborted();
    return normalizeCloudflareResponse(json);
  },

  normalize: normalizeCloudflareResponse,
};
