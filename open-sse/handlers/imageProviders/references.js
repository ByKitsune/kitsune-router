import { IMAGE_BASE64_PATTERN, MAX_IMAGE_BYTES, MAX_IMAGE_REFERENCES, MAX_IMAGE_REFERENCE_BYTES } from "../../config/mediaConfig.js";
import { detectImageMime } from "../../translator/concerns/image.js";
import { invalidImageReference, resolveImageReferences } from "./_base.js";

const unsupportedFields = [
  "reference_images", "reference_image", "referenceImages", "referenceImage", "input_image", "input_images",
  "image_urls", "imageUrl", "images[]", "image_b64", "image_base64", "image_prompt", "promptImage", "init_image",
  "input_image_mask", "mask_url", "mask_b64", "file_id", "reference_image_urls", "referenceImageUrls",
  "image_url[]", "imageUrls", "image_urls[]", "image_data", "source_image", "source_images", "inputImages", "inputImage",
];

function imageValue(input, allowFileId = false) {
  if (typeof input === "string" && input.trim()) return input;
  if (!input || typeof input !== "object" || Array.isArray(input)) throw invalidImageReference();
  if (input.file_id != null) {
    if (!allowFileId || input.image_url != null || input.url != null || typeof input.file_id !== "string" || !input.file_id.trim()) {
      throw invalidImageReference("Invalid reference image: supply one supported image_url or file_id");
    }
    return { file_id: input.file_id };
  }
  if (input.url != null && (input.type !== "image_url" || input.image_url != null)) throw invalidImageReference();
  const url = input.image_url?.url ?? input.image_url ?? input.url;
  if (typeof url !== "string" || !url.trim()) throw invalidImageReference();
  return url;
}

export function imageReferences(body, max = MAX_IMAGE_REFERENCES) {
  const images = body.images ?? [];
  if (!Array.isArray(images)) throw invalidImageReference("images must be an array");
  const additional = body.image == null ? [] : Array.isArray(body.image) ? body.image : [body.image];
  if ((body.images != null && !images.length) || (body.image != null && !additional.length)) throw invalidImageReference();
  if (images.length + additional.length > max) throw invalidImageReference("Too many reference images");
  return images.length ? (additional.length ? [...images, ...additional] : images) : additional;
}

function optionalMask(value) {
  // Typed SDKs may serialize an omitted mask as {image_url: null, file_id: null}.
  if (value && typeof value === "object" && !Array.isArray(value) &&
      (Object.hasOwn(value, "image_url") || Object.hasOwn(value, "file_id")) &&
      Object.keys(value).every(key => (key === "image_url" || key === "file_id") && value[key] == null)) return null;
  return value;
}

// Reject unsupported inputs before a prompt-only POST. A provider that accepts
// one reference never gets a truncated list, and the caller's body is borrowed.
export function prepareImageRequest(body, provider, model) {
  if (unsupportedFields.some(field => body[field] != null)) throw invalidImageReference("Use image or images for reference images");
  if (body.image_url?.file_id != null) throw invalidImageReference();
  const aliases = [body.image, body.image_url?.url ?? body.image_url, body["image[]"]].filter(value => value != null);
  if (aliases.length > 1) throw invalidImageReference("Use only one of image, image_url or image[]");
  const masks = [optionalMask(body.mask), body.mask_image, body.maskImage].filter(value => value != null);
  if (masks.length > 1) throw invalidImageReference("Use only one mask");
  if (!aliases.length && body.images == null) {
    if (masks.length || body.input_fidelity != null) throw invalidImageReference("Image edits require a reference image");
    return body.mask == null ? body : { ...body, mask: undefined };
  }
  const request = { ...body, image: aliases[0], mask: masks[0] };
  const openaiEdit = provider === "openai" && model.startsWith("gpt-image-");
  if (masks.length && !openaiEdit && provider !== "cloudflare-ai") throw invalidImageReference("Masks are not supported by this image model");
  if (body.input_fidelity != null && !openaiEdit) throw invalidImageReference("input_fidelity is not supported by this image model");
  if (openaiEdit || provider === "codex" || provider === "gemini" || provider === "antigravity" || provider === "xai") return request;
  if (provider === "cloudflare-ai" && Array.isArray(request.image) && typeof request.image[0] === "number") {
    if (request.images != null) throw invalidImageReference("This model accepts only one reference image");
    return request;
  }
  if (!["cloudflare-ai", "black-forest-labs", "runwayml", "nanobanana"].includes(provider)) {
    throw invalidImageReference("This image model does not support reference images");
  }
  const list = imageReferences(request, provider === "nanobanana" ? MAX_IMAGE_REFERENCES : 1).map(value => imageValue(value));
  if (provider !== "cloudflare-ai") {
    // These APIs consume the URL themselves. Validate the representation, but
    // do not download an asset on a different route or pass arbitrary strings.
    let total = 0;
    for (const value of list) {
      const ref = rasterReference(value);
      if (typeof ref !== "string") total += Buffer.byteLength(ref.base64, "base64");
    }
    if (total > MAX_IMAGE_REFERENCE_BYTES) throw invalidImageReference("Reference images exceed size limit");
  }
  if (provider === "nanobanana") return { ...request, image: undefined, images: list };
  return { ...request, image: list[0], images: undefined };
}

export function rasterReference(value, { allowRemote = true, strict = false } = {}) {
  const input = imageValue(value);
  if (/^https?:\/\//i.test(input)) {
    if (!allowRemote) throw invalidImageReference("Remote reference images are not supported here; supply base64 image data");
    let url;
    try { url = new URL(input); } catch { throw invalidImageReference(); }
    if (url.username || url.password) throw invalidImageReference();
    return input;
  }
  const header = /^data:(image\/[a-z0-9.+-]+);base64,/i.exec(input);
  const base64 = header ? input.slice(header[0].length) : input;
  if (base64.length > 4 * Math.ceil(MAX_IMAGE_BYTES / 3)) throw invalidImageReference("Reference image exceeds size limit");
  // Validate canonical padding without decoding and re-encoding the whole image.
  if (base64.length % 4 || !IMAGE_BASE64_PATTERN.test(base64) ||
      (base64.endsWith("=") && Buffer.from(base64.slice(-4), "base64").toString("base64") !== base64.slice(-4))) {
    throw invalidImageReference("Invalid inline reference image");
  }
  const mimeType = detectImageMime(Buffer.from(base64.slice(0, 16), "base64"));
  const declared = header?.[1].toLowerCase().replace("image/jpg", "image/jpeg");
  if (!mimeType || (strict && (Buffer.byteLength(base64, "base64") < 12 || (declared && declared !== mimeType)))) {
    throw invalidImageReference("Invalid inline reference image");
  }
  return { mimeType, base64 };
}

export async function nativeEditBody(request, body, { clientSignal, transport } = {}, max) {
  const inputs = imageReferences(body, max);
  if (!inputs.length) return request;
  const slots = inputs.map(input => {
    const value = imageValue(input, true);
    return typeof value === "string" ? rasterReference(value, { strict: true }) : value;
  });
  if (body.mask != null) slots.push(rasterReference(body.mask, { strict: true }));
  await resolveImageReferences(slots, clientSignal, transport);
  const wire = image => image.file_id ? image : { image_url: `data:${image.mimeType};base64,${image.base64}` };
  if (body.mask != null) {
    const mask = slots.pop();
    if (mask.mimeType !== "image/png") throw invalidImageReference("The image edit mask must be a PNG");
    request.mask = wire(mask);
  }
  request.images = slots.map(wire);
  return request;
}
