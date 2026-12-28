import { rasterReference } from "../imageProviders/references.js";

// https://docs.x.ai/developers/rest-api-reference/inference/videos
// An image pins the first frame. Reference images guide the render instead;
// never choose one of those modes by truncating or splitting a caller's list.
function imageReference(value) {
  if (typeof value === "string") value = { url: value };
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  if (value.file_id != null) {
    return typeof value.file_id === "string" && value.file_id.trim() && value.url == null && value.image_url == null ? value : null;
  }
  if (value.url != null && value.image_url != null) return null;
  const url = value.url ?? value.image_url?.url ?? value.image_url;
  if (typeof url !== "string" || !/^(?:https?:\/\/|data:image\/(?:png|jpeg|webp);base64,)/i.test(url)) return null;
  try { rasterReference(url, { strict: true }); } catch { return null; }
  return value.url === url ? value : { url };
}

// Only translate sizes that have an exact aspect ratio and a native short
// edge. Never approximate an unsupported size or override a conflicting field.
const videoRatios = ["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3", "21:9", "5:2"];
function applyVideoSize(body) {
  const size = typeof body.size === "string" && /^(\d{1,4})x(\d{1,4})$/.exec(body.size);
  if (!size) return false;
  const width = Number(size[1]), height = Number(size[2]);
  const resolution = `${Math.min(width, height)}p`;
  if (!["480p", "720p", "1080p"].includes(resolution) || (body.resolution != null && body.resolution !== resolution)) return false;
  const ratio = videoRatios.find(value => {
    const [x, y] = value.split(":");
    return width * y === height * x;
  });
  if (!ratio || (body.aspect_ratio != null && body.aspect_ratio !== ratio)) return false;
  delete body.size;
  body.resolution = resolution;
  body.aspect_ratio = ratio;
  return true;
}

// The parsed JSON belongs to this request. Leave the original bytes untouched
// unless there is a compatibility field to lower or a route prefix to strip.
export function prepareVideoInput(body, action) {
  const first = ["image", "image_url", "input_reference"].filter(key => body[key] != null);
  const references = ["reference_images", "reference_image_urls"].filter(key => body[key] != null);
  if (body.images != null || body.image_urls != null || body.reference_image != null || body.reference_image_url != null) {
    return { error: "Use image for a first frame or reference_images for reference images" };
  }
  if (action !== "generations" && (first.length || references.length || body.last_frame != null || body.keyframes != null)) {
    return { error: "Video edits and extensions do not accept reference images" };
  }
  if (first.length > 1 || references.length > 1) return { error: "Conflicting video image fields" };
  let changed = false;
  if (body.size != null) {
    if (action !== "generations" || !applyVideoSize(body)) return { error: "Unsupported or conflicting video size; use aspect_ratio and resolution" };
    changed = true;
  }
  if (first.length) {
    const field = first[0];
    const image = imageReference(body[field]);
    if (!image) return { error: "Invalid video first frame; supply an image URL, data URL or file_id" };
    if (field !== "image" || image !== body.image) {
      delete body[field];
      body.image = image;
      changed = true;
    }
  }
  if (references.length) {
    const field = references[0];
    const list = body[field];
    if (!Array.isArray(list) || !list.length) return { error: "Video reference images must be a nonempty array" };
    for (let i = 0; i < list.length; i++) {
      const image = imageReference(list[i]);
      if (!image) return { error: "Invalid video reference image" };
      if (image !== list[i]) { list[i] = image; changed = true; }
    }
    if (field !== "reference_images") {
      delete body[field];
      body.reference_images = list;
      changed = true;
    }
  }
  return { changed };
}

function assetUrl(value) {
  if (typeof value !== "string" || !/^https?:\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password;
  } catch { return false; }
}

export function hasVideoAsset(video) {
  const file = video?.file_output;
  if (video?.respect_moderation != null && video.respect_moderation !== true) return false;
  if (video?.url && !assetUrl(video.url)) return false;
  if (file?.public_url && !assetUrl(file.public_url)) return false;
  // Stored Files API assets can be private and have no public URL.
  return Boolean(video?.url || file?.public_url || (typeof file?.file_id === "string" && file.file_id.trim()));
}
