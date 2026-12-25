// Central config for remote-media fetching security limits.

// Max bytes accepted from a remote image fetch (reject larger to prevent memory DoS).
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10MB
// Per generation or chat remote-image prefetch. Count each occurrence (not
// just distinct URLs) against the byte limit before expanding images on wire.
// These are gateway resource limits, not model entitlements.
export const IMAGE_REFERENCE_CONCURRENCY = 3;
export const MAX_IMAGE_REFERENCES = 16;
export const MAX_IMAGE_REFERENCE_BYTES = 32 * 1024 * 1024;
export const ANTIGRAVITY_REFERENCE_TIMEOUT_MS = 15000;
export const MAX_INLINE_TEXT_BYTES = 1024 * 1024;
// Includes base64 JSON for a multi-image response; individual remote assets
// still use the smaller MAX_IMAGE_BYTES guard.
export const MAX_IMAGE_RESPONSE_BYTES = 64 * 1024 * 1024;
export const IMAGE_RESPONSE_BODY_TIMEOUT_MS = 120000;
// One wall-clock budget for admission, reference preparation and every attempt.
export const IMAGE_REQUEST_TIMEOUT_MS = 5 * 60 * 1000;
export const IMAGE_CANCEL_GRACE_MS = 150;
export const CLOUDFLARE_FIXED_IMAGE_MODEL = "@cf/black-forest-labs/flux-1-schnell";
export const CLOUDFLARE_MULTIPART_IMAGE_MODELS = new Set([
  "@cf/black-forest-labs/flux-2-dev",
  "@cf/black-forest-labs/flux-2-klein-4b",
  "@cf/black-forest-labs/flux-2-klein-9b",
]);
export const MAX_AUDIO_UPLOAD_BYTES = 32 * 1024 * 1024;
export const MAX_TRANSCRIPTION_RESPONSE_BYTES = 8 * 1024 * 1024;
// JSON search results and extracted web documents, measured after decoding.
export const WEB_RESPONSE_MAX_BYTES = 8 * 1024 * 1024;
export const MAX_BUFFERED_TTS_BYTES = 64 * 1024 * 1024;
export const OPENAI_SPEECH_MIME_TYPES = Object.freeze({
  mp3: "audio/mpeg", opus: "audio/opus", aac: "audio/aac", flac: "audio/flac", wav: "audio/wav", pcm: "audio/pcm",
});
export const AUDIO_RESPONSE_BODY_TIMEOUT_MS = 120000;
export const MEDIA_ERROR_BODY_TIMEOUT_MS = 10000;
export const IMAGE_RESPONSE_CHUNK_BATCH = 256;
// Check the block length separately: repeating groups can overflow the regexp
// stack on a multi-megabyte upload.
export const IMAGE_BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
export const MAX_OPENAI_IMAGE_COUNT = 10;
export const IMAGE_OUTPUT_MIME_TYPES = {
  png: "image/png", jpeg: "image/jpeg", jpg: "image/jpeg", webp: "image/webp", gif: "image/gif",
};

// Fetch timeout for remote media.
export const FETCH_TIMEOUT_MS = 10000;

// Non-public destinations for unauthenticated remote image retrieval. Mapped
// IPv4 and the well-known NAT64 prefix are checked against the IPv4 policy.
export const BLOCKED_IMAGE_IPV4_RANGES = [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8",
  "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.2.0/24",
  "192.168.0.0/16", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24",
  "224.0.0.0/4", "240.0.0.0/4",
];
export const BLOCKED_IMAGE_IPV6_RANGES = [
  "::/96", "::ffff:0:0:0/96", "64:ff9b:1::/48", "100::/64",
  "2001:2::/48", "2001:db8::/32", "fc00::/7", "fe80::/10", "fec0::/10", "ff00::/8",
];
export const IMAGE_EMBEDDED_IPV4_PREFIXES = ["::ffff:0:0", "64:ff9b::"];

// Magic-byte signatures -> mime. Each entry: { sig:[bytes], offset, mime }.
// offset>0 for containers where the signature is not at byte 0 (e.g. webp).
export const IMAGE_SIGNATURES = [
  { sig: [0x89, 0x50, 0x4e, 0x47], offset: 0, mime: "image/png" },
  { sig: [0xff, 0xd8, 0xff], offset: 0, mime: "image/jpeg" },
  { sig: [0x47, 0x49, 0x46, 0x38], offset: 0, mime: "image/gif" },
  { sig: [0x52, 0x49, 0x46, 0x46], offset: 0, mime: "image/webp", verifyWebp: true },
  { sig: [0x42, 0x4d], offset: 0, mime: "image/bmp" },
];

// Hostnames/IPs that must never be fetched (SSRF guard for loopback + cloud metadata).
export const BLOCKED_HOSTS = new Set([
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "::1",
  "169.254.169.254", // AWS/GCP/Azure IMDS
  "metadata.google.internal",
]);
