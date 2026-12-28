---
name: kitsune-router-image
description: Generate images through a configured Kitsune Router gateway. Discover the installation's image models and options, submit a user-authorized prompt, validate JSON or binary output, and save the result without assuming provider access or retrying ambiguous billable requests.
---

# Kitsune Router — Image generation

Use this skill to create an image or edit an authorized reference. Choose **one** operation: an edit is not a generation followed by a second paid call. The `/v1/images/edits` route below is a post-1.1.2 source change; confirm support on the running gateway and selected model. Setup and other capabilities are indexed in the [entry skill](https://raw.githubusercontent.com/ByKitsune/kitsune-router/refs/heads/master/skills/kitsune-router/SKILL.md).

## Establish the route

- `KITSUNE_ROUTER_URL` is the configured gateway origin, for example `http://localhost:20128`, **without** a trailing `/v1`. Use HTTPS for remote credentials.
- Use an existing `KITSUNE_ROUTER_KEY` from the gateway's Endpoint & key page when API-key enforcement is enabled. This gateway key is separate from provider credentials stored in the dashboard. Do not ask for keys in chat, print their values, put them in URLs, or enable shell tracing.
- A healthy `/api/health` proves local database readiness; an advertised model does not prove upstream entitlement, available quota, or permission to generate many images. Keep the prompt, count and paid options within the user's request.

The examples use Bash, curl and jq. Every `/v1` request, including discovery, carries the same optional gateway authentication:

```bash
set -euo pipefail
: "${KITSUNE_ROUTER_URL:?Set the gateway origin first}"
kr_base="${KITSUNE_ROUTER_URL%/}"
kr_auth=()
if [ -n "${KITSUNE_ROUTER_KEY:-}" ]; then
  kr_auth=(-H "Authorization: Bearer ${KITSUNE_ROUTER_KEY}")
fi
curl --fail-with-body --silent --show-error --connect-timeout 10 --max-time 30 \
  "${kr_auth[@]}" "$kr_base/v1/models/image" | jq '.data[] | {id, name, owned_by}'
```

Choose a full `data[].id` from that response; do not substitute an old example or a chat/vision model. Store the chosen ID in `KITSUNE_IMAGE_MODEL`, then inspect provider-specific metadata:

```bash
: "${KITSUNE_IMAGE_MODEL:?Select an advertised image model}"
curl --fail-with-body --silent --show-error --connect-timeout 10 --max-time 30 \
  "${kr_auth[@]}" --get "$kr_base/v1/models/info" \
  --data-urlencode "id=$KITSUNE_IMAGE_MODEL" --data-urlencode 'kind=image'
```

Use the returned `params`, `options` and capabilities when present. Missing metadata is unknown support, not permission to invent a size, quality tier or editing feature. If no suitable route exists, explain which connection/capability the operator must configure before generating.

On current source, the retired direct Stability AI image service returns 410 `model_retired`. Do not substitute another service or a similarly named model. A Gemini API-key image route does not establish Antigravity access to the same model. Use an exact supported selector and respect any authorization or safety denial.

## Submit one request

For a **new image**, `POST /v1/images/generations` accepts JSON. `model` and a nonempty `prompt` are required. `n`, `size`, `quality`, `style`, and `response_format` are adapter/model-dependent. Start with `n: 1`; do not increase count or select more expensive options without user intent. Run the chosen example in a fresh private directory so request and response files cannot overwrite existing work.

```bash
: "${KITSUNE_IMAGE_PROMPT:?Set the user-authorized image description}"
(umask 077
  jq -n --arg model "$KITSUNE_IMAGE_MODEL" --arg prompt "$KITSUNE_IMAGE_PROMPT" \
    '{model: $model, prompt: $prompt, n: 1}' > image-request.json
  curl --fail-with-body --silent --show-error --connect-timeout 10 --max-time 300 \
    "${kr_auth[@]}" -H 'Content-Type: application/json' \
    --data-binary @image-request.json "$kr_base/v1/images/generations" \
    --output image-response.json
)
```

For an **edit instead**, `POST /v1/images/edits` requires the model, nonempty edit prompt and at least one supported reference. For a local PNG, set `KITSUNE_IMAGE_FILE` to the authorized file and `KITSUNE_IMAGE_PROMPT` to the requested change. This example uploads bytes from stdin; it never sends a client filesystem path as an image URL.

```bash
: "${KITSUNE_IMAGE_FILE:?Select the authorized PNG file}"
: "${KITSUNE_IMAGE_PROMPT:?Set the requested edit}"
(umask 077
  curl --fail-with-body --silent --show-error --connect-timeout 10 --max-time 300 \
    "${kr_auth[@]}" --form-string "model=$KITSUNE_IMAGE_MODEL" \
    --form-string "prompt=$KITSUNE_IMAGE_PROMPT" \
    --form 'image=@-;filename=reference.png;type=image/png' \
    "$kr_base/v1/images/edits" --output image-response.json < "$KITSUNE_IMAGE_FILE"
)
```

- Let curl/FormData set the multipart boundary. For multiple supported references, repeat `image` or `image[]` in order. Do not repeat scalar fields such as `prompt`.
- For JSON, use `image` for a single reference or `images` for an ordered array where supported. An inline reference can be a `data:image/png;base64,` URL followed by the actual encoded PNG. Native OpenAI GPT Image edits can accept a PNG mask, not a mask `file_id`. Codex Images does not accept masks. Registered xAI edit routes accept **one** reference, without a mask, via JSON or multipart. Never drop a rejected reference or mask to force a prompt-only submission.
- For gateway-side inline conversion, budget at most 16 references, 10 MiB per image and 32 MiB decoded in total. Model limits may be lower. The separate 32 MiB request limit includes multipart overhead or base64 expansion. Remote downloads use at most three concurrent slots; required account proxies can prevent guarded downloads. Use authorized inline bytes when available, never disable network protections.

A timeout bounds the client wait, not upstream billing or cancellation. Do not retry either POST automatically. A lost response, failed asset download, late stream error or ambiguous 5xx can follow accepted work. Preserve the request ID and any returned generation ID privately, then check the existing outcome. A single client request can already involve several account or combo attempts.

## Validate and deliver

A normalized JSON success generally has this shape; URLs and embedded bytes depend on the adapter:

```json
{"created":1735000000,"data":[{"url":"https://example.invalid/generated-image.png"}]}
```

Alternatively an item contains `b64_json`, and may include `revised_prompt`. A slow JSON request can send HTTP 200 and leading whitespace before the result. Wait for the complete document: a late timeout can carry `error.status: 504` inside that 200 response. Reject errors, nonfinal states, empty `data`, duplicate generation IDs and items with both a URL and embedded bytes. Validate each artifact. Never log base64, private prompts or signed URLs.

- For `b64_json`, decode to a private temporary file, validate recognizable image magic bytes/MIME, then atomically rename to a user-approved unused destination with the matching extension.
- For `url`, treat it as an untrusted, potentially expiring download address. Download only an expected HTTPS image destination; do not attach the gateway Authorization header to that different host. Reject unexpected schemes, private/local targets and unsafe redirects. Check the downloaded bytes before presenting a file.
- Query `?response_format=binary` asks for one image as raw bytes. A requested `n > 1` is rejected before dispatch, and a provider returning multiple images is an error rather than silently truncating the result. A rejected remote-image download is also an error; inspect HTTP status and `Content-Type` before saving any body as an image. Actual PNG/JPEG/WebP/GIF content and MIME must agree. This query is separate from an adapter's JSON-body `response_format` option.
- Request `Accept: text/event-stream` only for adapters that implement it. Native Codex Images can wrap a final JSON result in `event: done` or report `event: error`. A partial event, interrupted body or HTTP 200 alone is not a completed image.

Report the saved artifact(s), requested model and any material limitation. A valid result does not prove how the model interpreted a reference. Report measured charges separately from estimates or subscription credits. Missing token splits do not imply a free image; xAI can report a charge even on failure. Stop on `x-should-retry: false` or `usage_acceptance_failed` rather than repeating generation to recover a receipt.

## Provider boundaries and recovery

Reference fields such as `image` and `images`, and output controls such as `output_format` and `background`, exist only for particular adapters. On the native Codex Images route, `cx/gpt-image-2` is canonical; registered `cx/gpt-5.5-image`, `cx/gpt-5.4-image` and `cx/gpt-5.3-image` aliases map to it without granting account access. Old `image_detail` is an accepted unused compatibility hint. GIF output is accepted, but non-null `frame_count` and `frame_duration_ms` controls are unsupported and rejected before image submission. Invalid supplied reference values fail rather than silently switching editing to generation. Client SSE can wrap the final native JSON result; binary delivery takes precedence when explicitly requested. OpenAI GPT image JSON routes reject `stream: true` and `partial_images` before dispatch. Remote image inputs can be rejected by the gateway's media-fetch policy. SDWebUI/ComfyUI routes require their configured local service to be reachable from the **gateway**, not from the client machine. A provider's noAuth mode does not disable gateway API-key enforcement.

For 400, correct the model/options/input; for gateway 401, verify the gateway key; for upstream 401/403, repair the dashboard connection/entitlement rather than sending a provider key to the public request. For 429/503, inspect the error and bounded `Retry-After` guidance without blindly resubmitting billable work. Preserve useful status/code information while redacting credentials. A rejected or interrupted request is not a successful artifact.
