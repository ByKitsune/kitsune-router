# Other Tools and SDKs

Use an OpenAI-compatible client with base `http://localhost:20128/v1`. Set `KITSUNE_ROUTER_API_KEY` to an issued **gateway** key and `KITSUNE_ROUTER_MODEL` to an exact ID from `/v1/models` or a combo you created. These are private client variables, not server settings that create credentials. Never substitute upstream refresh tokens.

Use the OpenAI SDK in your existing Python or JavaScript environment. Bun runs the gateway, not necessarily your client. These text examples disable SDK retries so they don't multiply gateway attempts. Both send a real request that may be billed.

## Python

```python
import os
from openai import OpenAI

client = OpenAI(
    base_url="http://localhost:20128/v1",
    api_key=os.environ["KITSUNE_ROUTER_API_KEY"],
    max_retries=0,
)
response = client.chat.completions.create(
    model=os.environ["KITSUNE_ROUTER_MODEL"],
    messages=[{"role": "user", "content": "Hello"}],
)
print(response.choices[0].message.content)
```

## JavaScript

```javascript
import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "http://localhost:20128/v1",
  apiKey: process.env.KITSUNE_ROUTER_API_KEY,
  maxRetries: 0,
});
const stream = await client.chat.completions.create({
  model: process.env.KITSUNE_ROUTER_MODEL,
  messages: [{ role: "user", content: "Hello" }],
  stream: true,
});
for await (const chunk of stream) {
  process.stdout.write(chunk.choices[0]?.delta?.content ?? "");
}
```

This loop prints text only. A tool-aware client must assemble argument fragments separately for each call, wait for a complete call and return the real result under the matching ID. Handle errors and refusals explicitly. An interrupted stream is not permission to resend work or execute a partial call.

## Other protocols on post-1.1.2 source

- **Ollama Chat:** send a gateway key and the exact route to `POST /v1/api/chat`. Read one JSON object per line through the final `done: true` record, or set `"stream": false` for one JSON response. There is no root `/api/chat` alias.
- **Token counting:** `POST /v1/messages/count_tokens` returns a local text estimate. `POST /v1/responses/input_tokens` asks a supported direct OpenAI API-key model for a native count. Use inline text or text messages and supported function controls, not hosted references, media or generation settings. Codex OAuth, combos and compatible nodes do not support this count. A failure never falls back to generation.

- **Gemini:** inspect `/v1beta/models` for the supported methods. `POST /v1beta/models/{model}:countTokens`, `:embedContent` and `:batchEmbedContents` require an eligible Gemini API-key connection. Embedding methods require a registered embedding model. Keep the same model throughout a batch of 1–100 requests. These methods do not imply support for OAuth, workspace or Vertex AI routes.
- **Image edits:** use `POST /v1/images/edits` with JSON or multipart data on a destination that supports edits. For inline conversion, keep each decoded image within 10 MiB and the batch within 16 occurrences and 32 MiB. Repeated remote references count even when fetched once; at most three downloads run at a time. Check the provider before resubmitting an uncertain paid edit.
- **Gemini video:** `POST /v1/videos/generations` with `gemini/gemini-omni-1.2-flash` is a separate paid operation for direct Gemini API keys. Send a JSON text prompt of up to 8 KiB. Optional controls are integer `duration` (3–10 seconds), `aspect_ratio` (`16:9` or `9:16`) and `resolution` (`360p` or `720p`). Read the completed inline MP4 from `data[0].url` (up to 4 MiB decoded, 6 MiB JSON). There is no file upload, editing, idempotency key, polling or retry on this route. `store: false` is not a provider retention guarantee.

## OpenCode and other clients

The OpenCode V1 preset uses `provider.kitsunerouter` and model `kitsunerouter/my-route`; V2 uses `providers`/`package`/`settings`. `kitsunerouter` is the provider ID, not the gateway command `kitsune-router`. Keep the entire route after the first slash. Run `opencode models` to check the registered names. If both `opencode.json` and `opencode.jsonc` exist, reconcile them before using the preset. Preserve other providers and agents.

On current source, **CLI Tools** edits profiles on the gateway host. Back up the target profile first. The publisher version shown here is informational, not permission to present a different client identity.

- **Pi Coding Agent:** choose **Add Model** or **Add all active models** in the picker. Review text and image inputs, reasoning, thinking levels and token limits before **Apply**. The default file is `~/.pi/agent/models.json`; set `PI_CODING_AGENT_DIR` to an absolute directory for a different profile. The manual example uses `$KITSUNE_ROUTER_API_KEY`, not a real secret.
- **Hermes Agent:** select the default or a named profile under `~/.hermes` or an absolute `HERMES_HOME`. Apply changes to the profile you actually run. Don't replace a shared `OPENAI_API_KEY` to configure one profile.
- **jcode:** select one or more models. Put your preferred default first; the other selections remain available.

See the [integration reference](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md), [Codex TOML](/en/integration/codex/) and [Claude Code's origin-only URL](/en/integration/claude-code/).

Use your own HTTPS origin for remote access; no hosted Kitsune endpoint is assumed. Health is `/api/health`, discovery `/v1/models`. Respect cancellation, quota and error semantics. Translation has route-specific limitations; estimates and tests do not prove account entitlement or billing. [Troubleshooting](/en/troubleshooting/) · [Migration](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md).
