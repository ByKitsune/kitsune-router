---
name: kitsune-router-video
description: Submit and monitor user-authorized asynchronous video jobs through Kitsune Router. Discover a supported video route, retain the request ID and creating connection, poll within a deadline, and validate the completed download without duplicate billable submissions or assumed subscription entitlement.
---

# Kitsune Router — Asynchronous video generation

Read the [entry skill](https://raw.githubusercontent.com/ByKitsune/kitsune-router/refs/heads/master/skills/kitsune-router/SKILL.md) for setup. Choose **one** video workflow before submitting. **xAI** creates an account-scoped job. On `master` after 1.1.2, **direct Gemini** also supports a separate paid, stateless text-to-video request. Its original response contains the MP4; there is no job to poll. Video combos are unsupported.

## Establish access and scope

- `KITSUNE_ROUTER_URL` is the configured gateway origin without `/v1`; use HTTPS remotely. Supply the existing gateway `KITSUNE_ROUTER_KEY` securely when API-key enforcement is enabled. This is separate from the upstream credentials in the dashboard.
- A configured xAI connection can use a direct xAI API key or supported Grok Build OAuth credentials. These represent different upstream account/billing types. A subscription login, model listing or ready health probe does **not** establish video entitlement/quota. Upstream 403/permission errors must remain explicit.
- Gemini requires a direct Gemini Developer API **API-key connection** on the gateway, not Gemini CLI or Antigravity OAuth, Vertex or a relay. Never send that provider key from the client. Do not switch providers or billing types to get around a denial.
- Agree the requested prompt/input, approximate duration/options and output destination from user intent. Do not increase cost by creating alternate drafts, longer clips, edits/extensions or higher resolution without that intent. Never log bearer values or include credentials in query strings.

Bash discovery (curl and jq required):

```bash
set -euo pipefail
: "${KITSUNE_ROUTER_URL:?Set the gateway origin first}"
kr_base="${KITSUNE_ROUTER_URL%/}"
kr_auth=()
if [ -n "${KITSUNE_ROUTER_KEY:-}" ]; then
  kr_auth=(-H "Authorization: Bearer ${KITSUNE_ROUTER_KEY}")
fi
curl --fail-with-body --silent --show-error --connect-timeout 10 --max-time 30 \
  "${kr_auth[@]}" "$kr_base/v1/models/video" | jq '.data[] | {id, name, owned_by}'
```

Set `KITSUNE_VIDEO_MODEL` to an advertised supported video ID; do not copy a stale example or a chat/image model. Inspect metadata before choosing model-specific options:

```bash
: "${KITSUNE_VIDEO_MODEL:?Select an advertised video model}"
curl --fail-with-body --silent --show-error --connect-timeout 10 --max-time 30 \
  "${kr_auth[@]}" --get "$kr_base/v1/models/info" \
  --data-urlencode "id=$KITSUNE_VIDEO_MODEL" --data-urlencode 'kind=video'
```

## Direct Gemini: one inline clip

Select `gemini/gemini-omni-1.2-flash` only if discovered and authorized. The retired Gemini Developer API Veo 3.1 preview IDs return 410 `model_retired`; they do not select Omni. Do not spend on a replacement without approval.

- Send one uncompressed JSON `POST /v1/videos/generations` with `model` and a nonblank text `prompt` of at most 8 KiB in UTF-8. Optional controls are integer `duration` in seconds (3–10), `aspect_ratio` (`16:9` or `9:16`) and `resolution` (`360p` or `720p`).
- Do not send `Idempotency-Key`, files, image references, storage controls or callbacks. Edits, extensions, streaming and polling are not supported. The gateway requests `store:false`; that is not a guarantee about provider retention.
- Require a complete JSON response with `status:"completed"`, `store:false` and one `data[0].url` beginning `data:video/mp4;base64,`. The upstream JSON limit is 6 MiB; the decoded MP4 limit is 4 MiB. Decode it locally, not with an HTTP GET. A timeout, invalid clip, missing receipt or `x-should-retry: false` is never a reason to repeat the POST.

## Job protocol

| Endpoint | Purpose |
|---|---|
| `POST /v1/videos/generations` | Create an xAI text/image-to-video job. For Gemini, use the inline contract above instead. |
| `POST /v1/videos/edits` | Create an xAI edit job using supported video inputs. |
| `POST /v1/videos/extensions` | Create an xAI extension job using supported video inputs. |
| `GET /v1/videos/{request_id}` | Poll an existing xAI job only. |

For xAI, use the full discovered JSON `model` ID; the gateway strips the routing prefix. For generation, `image` specifies a first frame and `reference_images` is an ordered array of guides. Use one supported URL, inline image or existing provider `file_id` per reference, not conflicting fields. Do not attach reference images to edits or extensions. An exact `size` such as `720x1280` maps to `aspect_ratio:"9:16"` and `resolution:"720p"`; contradictory controls fail.

Check duration, resolution, reference limits and video inputs against the selected model's metadata and [xAI video API documentation](https://docs.x.ai/developers/rest-api-reference/inference/videos). Preserving multipart bytes does not establish an upload schema or a gateway Files API.

Submit xAI creation once. Keep these identifiers distinct:

- The success body's **`request_id`** is the upstream job ID. The gateway's `x-request-id` or an error's `request_id` is for diagnostics, not polling.
- Save the **`x-kitsune-router-connection-id`** response header privately, and send its value as **`x-connection-id`** on each poll to the same gateway with the same gateway key. A worker-local binding can be lost after restart or a worker change. With several configured xAI accounts the gateway then requires the creating connection, even if some accounts are paused. Never guess another account.
- A slow creation can send HTTP 200 and leading JSON whitespace before the result. In that case the connection header may be absent. Read the complete body, reject an `error` envelope, and keep any job ID even if you need operator help to identify the creating connection. Never repeat creation just to recover a header.

## Submit once and retain a receipt

Use this **one** prompt-only generation example for either workflow if the model defaults are authorized. Export `KITSUNE_ROUTER_URL`, `KITSUNE_VIDEO_MODEL`, `KITSUNE_VIDEO_PROMPT` and the existing `KITSUNE_ROUTER_KEY` if required. Run the ES module with Bun or Node 22+ in a fresh private directory. The client reserves a receipt before sending. A failed or ambiguous attempt leaves it in place to prevent a second submission on rerun.

```js
import { open, writeFile } from "node:fs/promises";
const base = process.env.KITSUNE_ROUTER_URL?.replace(/\/+$/, "");
const model = process.env.KITSUNE_VIDEO_MODEL;
const prompt = process.env.KITSUNE_VIDEO_PROMPT;
if (!base || !model || !prompt?.trim()) throw new Error("Set gateway, video model and authorized prompt");
const headers = { "Content-Type": "application/json" };
if (process.env.KITSUNE_ROUTER_KEY) headers.Authorization = `Bearer ${process.env.KITSUNE_ROUTER_KEY}`;
const receipt = await open("video-job.json", "wx", 0o600);
try {
  await receipt.writeFile(JSON.stringify({ base, state: "submission-started" }));
  const response = await fetch(`${base}/v1/videos/generations`, {
    method: "POST", headers, body: JSON.stringify({ model, prompt }), redirect: "error",
    signal: AbortSignal.timeout(130_000),
  });
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
    await response.body?.cancel();
    throw new Error(`Unconfirmed video submission: HTTP ${response.status}; retain the receipt`);
  }
  const result = await response.json();
  if (result?.error) throw new Error("Video request failed; retain the receipt");
  const state = { base, model };
  const exclusive = { mode: 0o600, flag: "wx" };
  if (result?.status === "completed" && result.store === false && result.model === model && result.request_id == null) {
    const prefix = "data:video/mp4;base64,";
    const url = result.data?.[0]?.url;
    if (!Array.isArray(result.data) || result.data.length !== 1 || typeof url !== "string" || !url.startsWith(prefix)) {
      throw new Error("Expected one inline MP4");
    }
    const encoded = url.slice(prefix.length);
    const bytes = Buffer.from(encoded, "base64");
    if (bytes.length < 24 || bytes.length > 4 * 1024 * 1024 || bytes.toString("latin1", 4, 8) !== "ftyp" ||
        bytes.toString("base64") !== encoded) throw new Error("Invalid inline MP4");
    await writeFile("video.mp4.part", bytes, exclusive);
    state.state = "inline";
    state.usage = result.usage;
  } else {
    if (typeof result?.request_id !== "string" || !result.request_id.trim()) {
      throw new Error("No confirmed job ID; inspect the submission outcome");
    }
    state.requestId = result.request_id;
    state.connectionId = response.headers.get("x-kitsune-router-connection-id");
    state.state = "accepted";
    if (["done", "completed"].includes(result.status)) {
      await writeFile("video-result.json", JSON.stringify(result, null, 2), exclusive);
      state.state = "completed";
    }
  }
  await receipt.truncate(0);
  await receipt.write(JSON.stringify(state, null, 2), 0, "utf8");
  if (state.state === "accepted" && !state.connectionId) throw new Error("Job ID retained; resolve the creating connection before polling");
} finally {
  await receipt.close();
}
```

Do not delete or overwrite the receipt to make a retry succeed. If its state is `inline` or `completed`, skip polling. A timeout, truncated response, malformed metadata, `usage_acceptance_failed` or ambiguous 5xx can follow paid work. Stop and reconcile with the operator or provider.

For xAI, the gateway requires complete UTF-8 JSON metadata bounded to 1 MiB. It may refresh OAuth or use another account after an eligible pre-creation rejection. It forwards `Idempotency-Key` when supplied, but does not guarantee deduplication. These xAI behaviors do not apply to Gemini.

## Poll the same job within a deadline

For an **accepted xAI job only**, resume from the receipt instead of re-running creation. This example polls every five seconds for at most ten minutes. Tune the deadline to the user's task and upstream guidance:

```js
import { readFile, writeFile } from "node:fs/promises";
const base = process.env.KITSUNE_ROUTER_URL?.replace(/\/+$/, "");
const job = JSON.parse(await readFile("video-job.json", "utf8"));
if (!base || job.base !== base || job.state !== "accepted" || !job.requestId || !job.connectionId) {
  throw new Error("A complete accepted job receipt from this gateway is required");
}
const headers = { "x-connection-id": job.connectionId };
if (process.env.KITSUNE_ROUTER_KEY) headers.Authorization = `Bearer ${process.env.KITSUNE_ROUTER_KEY}`;
const deadline = Date.now() + 600_000;
let completed = false;
while (true) {
  const remaining = deadline - Date.now();
  if (remaining <= 0) break;
  const response = await fetch(`${base}/v1/videos/${encodeURIComponent(job.requestId)}`, {
    headers, redirect: "error", signal: AbortSignal.timeout(Math.min(30_000, remaining)),
  });
  if (!response.ok || !response.headers.get("content-type")?.includes("application/json")) {
    await response.body?.cancel();
    throw new Error(`Video poll failed: HTTP ${response.status}; retain the receipt`);
  }
  const result = await response.json();
  if (result?.error || ["failed", "expired", "cancelled", "canceled", "error"].includes(result?.status)) {
    throw new Error("Upstream video job failed; retain the receipt");
  }
  if (["done", "completed"].includes(result?.status)) {
    const file = result.video?.file_output;
    if (![result.video?.url, file?.public_url, file?.file_id].some(value => typeof value === "string" && value.trim())) {
      throw new Error("Completed job has no video asset");
    }
    await writeFile("video-result.json", JSON.stringify(result, null, 2), { mode: 0o600, flag: "wx" });
    completed = true;
    break;
  }
  if (!["pending", "processing", "queued", "in_progress", "running"].includes(result?.status) ||
      response.headers.get("x-should-retry") === "false") throw new Error("Stop polling; retain the receipt");
  await new Promise(resolve => setTimeout(resolve, Math.min(5_000, Math.max(0, deadline - Date.now()))));
}
if (!completed) throw new Error("Polling deadline exceeded; job may still be running. Keep the receipt to resume later.");
```

A queued or running job is not complete. Do not invent a percentage when none is supplied. On a transient poll failure, retain the receipt and retry the **GET only** within a deadline, respecting `Retry-After` and any `x-should-retry: false`. A 400/404 can indicate an invalid or expired ID. A 409 can mean the creating connection is missing or no longer matches. Resolve ownership, proxy or permission failures with the operator, not by dropping `x-connection-id`. Ctrl+C or client abort stops waiting; it is **not** an upstream job-cancellation API.

## Download and report

- **Gemini:** validate the local `video.mp4.part` as a complete playable clip before renaming it to an unused user-approved destination. The signature check alone does not prove playback. Never log the data URL. Keep measured video, text and reasoning tokens distinct. Neither a duration nor an undivided output count establishes a video price.
- **xAI:** treat `video.url` or `video.file_output.public_url` as an untrusted, potentially signed/expiring address. Validate expected HTTPS destinations and redirects. Never forward gateway Authorization to a different host. Download to a private `.part` file with a timeout/size bound, require successful status and recognizable video bytes, then atomically rename to an unused user-approved destination. A `video.file_output.file_id` alone is a stored asset reference, not a URL. Retain it privately for authorized retrieval; do not claim delivery or resubmit the job.

Do not execute downloaded content, save a JSON error as MP4, or expose signed URLs/inputs in logs. Preserve receipt/result metadata if a download or save fails. Report the actual delivery state and any measured charge; missing usage is unknown.

The installed CLI may offer `kitsune-router xai video --prompt ... --output ...` with bounded polling and a `.part` download flow. Check `kitsune-router xai video --help` for that version before use; a source checkout does not guarantee the executable is globally installed. A delivered video proves that job completed, not broad subscription entitlement or free usage.
