---
name: kitsune-router-embeddings
description: Generate authorized text embeddings through Kitsune Router /v1/embeddings for retrieval or similarity. Discover configured embedding models, verify dimensions/encoding and batch limits, preserve input ordering and avoid mixing incompatible vector spaces or leaking source documents.
---

# Kitsune Router — Embeddings

Use for user-authorized embedding/RAG tasks. Setup and shared errors: https://raw.githubusercontent.com/ByKitsune/kitsune-router/refs/heads/master/skills/kitsune-router/SKILL.md. Keep the gateway key in a secure binding; do not echo credentials or send unrelated documents upstream.

## Initialize and discover

```bash
# Bash; URL is the gateway origin, without a trailing /v1.
: "${KITSUNE_ROUTER_URL:=http://127.0.0.1:20128}"
KITSUNE_ROUTER_URL="${KITSUNE_ROUTER_URL%/}"
AUTH_HEADERS=()
if [[ -n "${KITSUNE_ROUTER_KEY:-}" ]]; then
  AUTH_HEADERS=(-H "Authorization: Bearer ${KITSUNE_ROUTER_KEY}")
fi
```

```bash
set -o pipefail
curl --fail-with-body --silent --show-error --connect-timeout 10 --max-time 60 \
  "${AUTH_HEADERS[@]}" "${KITSUNE_ROUTER_URL}/v1/models/embedding" | jq '.data[] | {id, owned_by}'
```

Select an advertised embedding ID in `KITSUNE_ROUTER_MODEL`. Inspect its metadata with the same bounded authenticated curl options, `--get "${KITSUNE_ROUTER_URL}/v1/models/info" --data-urlencode "id=${KITSUNE_ROUTER_MODEL}" --data-urlencode "kind=embedding"`. Missing `dimensions` or limits mean unknown, not permission to guess.

Use a single embedding route, not a chat combo. Preserve the complete ID, including namespaces and model tags. For Ollama Local, confirm that the exact tag is installed on the configured server. A catalog entry is not an installation check. Do not put an upstream URL or credentials in the inference body or move a private corpus to a different provider when its route is unavailable.

## Request contract

`POST /v1/embeddings` accepts OpenAI-shaped JSON:

| Field | Requirement |
|---|---|
| `model` | Exact discovered embedding route ID. Do not assume a chat combo supports embeddings. |
| `input` | A nonempty string or array of nonempty strings. Keep a stable mapping from each input to its result. |
| `encoding_format` | Prefer `float`; `base64` only if the selected provider supports it and the client decodes it correctly. |
| `dimensions` | Optional positive integer only when supported by this model/provider. It is not limited to one provider family; for Gemini the gateway maps it to `outputDimensionality`. |

Batch and per-input token limits vary. Bound batch size and input length to verified provider limits; never truncate documents silently. Record the embedding model, dimensions, encoding and preprocessing with the index. Keep document/query task settings compatible with that model. A different model can return the same vector length but a different vector space: use a separate index or deliberately re-embed.

```bash
: "${KITSUNE_ROUTER_MODEL:?Choose a discovered embedding model}"
jq -n --arg model "$KITSUNE_ROUTER_MODEL" \
  '{model:$model,input:["An API gateway routes requests.","Embeddings support semantic retrieval."],encoding_format:"float"}' | \
  curl --fail-with-body --silent --show-error --connect-timeout 10 --max-time 120 \
    "${AUTH_HEADERS[@]}" -H "Content-Type: application/json" \
    "${KITSUNE_ROUTER_URL}/v1/embeddings" --data-binary @-
```

Expected structural shape (illustrative vector lengths only):

```json
{
  "object": "list",
  "model": "selected-provider/selected-embedding-model",
  "data": [
    {"object": "embedding", "index": 0, "embedding": [0.0123, -0.045]},
    {"object": "embedding", "index": 1, "embedding": [0.031, 0.004]}
  ],
  "usage": {"prompt_tokens": 12, "total_tokens": 12}
}
```

## Validate before indexing

1. Check HTTP success, JSON content type and a complete body without `error`. Require exactly one `data` row for each input. Each `index` must be an integer in `[0, input count)` and occur once. Reorder by index rather than trusting response order.
2. For `float`, require finite numbers and a consistent, nonzero dimension matching the index schema. Never index an error, empty vector, missing row or base64 string as a numeric vector.
3. Only then commit the batch and advance the checkpoint. Retain the requested route and returned `model` for provenance. Missing or zero normalized usage is not proof of free work or precise measurement. Cache only within the user's privacy policy.

On 400/404 correct the input, model or dimensions; on 401/403 stop and diagnose access. On 429/503 reduce concurrency and inspect `Retry-After`. Do not replay on `x-should-retry: false` or `usage_acceptance_failed`; accounting can fail after computation. After an abort or timeout, mark that batch unconfirmed. Never resend the whole corpus automatically.

## Native Gemini is a different contract

Only use the native route when the caller needs Gemini JSON and the installed gateway includes the post-1.1.2 source changes. It requires an eligible Gemini Developer API **API-key connection** and an enabled registered embedding model, not a Gemini CLI OAuth session, Workspace or Vertex route. Authenticate to the gateway with the gateway key.

- `POST /v1beta/models/{model}:embedContent` accepts `content.parts[]` and returns `embedding.values`.
- `POST /v1beta/models/{model}:batchEmbedContents` accepts 1–100 `requests`, each with its own `content`. Any supplied model must match the path. Match `embeddings[].values` to request order, not to OpenAI-style `index` fields.
- Use native `outputDimensionality` where supported. These batch and response rules do **not** apply to `/v1/embeddings`. Do not call both endpoints for the same batch.
