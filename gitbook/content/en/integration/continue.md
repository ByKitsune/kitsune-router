# Continue Integration

Continue configuration formats differ across versions. Use your installed version's documented OpenAI-compatible model settings rather than copying a stale JSON/YAML schema over existing configuration.

## Required values

```text
API base: http://localhost:20128/v1
API key: an issued Kitsune Router gateway key
Model: exact enabled model ID or a combo you created
```

Start Kitsune Router, connect a permitted upstream and copy an issued gateway key first. In Continue versions using `config.yaml`, merge the entry under `models` with `provider: openai` and `apiBase` set to the URL above. Follow the [installed configuration reference](https://docs.continue.dev/reference) for roles and secret storage.

- **Chat:** choose an exact route from authenticated `/v1/models`. Configure autocomplete separately; a working chat request does not establish autocomplete support.
- **Indexing:** open **Media providers → Embedding** and inspect `/v1/models/embedding`. Choose an embedding model for `/v1/embeddings`, not a chat combo. Before switching embedding models, check whether your index needs rebuilding.

The custom provider identifier, when needed, is **`kitsunerouter`**. The executable is **`kitsune-router`**. Review any dashboard-generated preset and preserve other providers, context sources and editor settings. Store keys privately, never in committed examples.

## Check failures

If chat works but indexing fails, check the embedding model's exact ID and connection. Try one small input before restarting a batch. `/api/health` checks gateway/storage health only. A 429 on a batch is a reason to pause and respect `Retry-After`, not to restart the whole index in parallel. See [quota tracking](/en/features/quota-tracking/).

For example, on post-1.1.2 source, `nvidia/nvidia/nemotron-3.5-embed-8b` needs `input_type: "passage"` when indexing files and `input_type: "query"` when searching. Keep both `nvidia/` segments: the first selects the gateway provider. If your Continue adapter cannot set a different value for each operation, choose a compatible embedding model rather than using the same role for both.

For remote access use your own authenticated HTTPS `/v1` service. No ByKitsune account or hosted provider order is required. See [integration reference](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md) and [troubleshooting](/en/troubleshooting/).
