# Connect tools to Kitsune Router

The executable is **`kitsune-router`**; the custom provider identifier in new tool configuration is **`kitsunerouter`**. These are different contracts. Standard API paths and port **20128** remain unchanged. Connect permitted upstreams and copy an issued **gateway** key before configuring clients.

Use dashboard presets where supported, then review the proposed changes. Preserve unrelated providers, agents, comments and MCP settings. Back up client files; do not replace a complete configuration with a small example. Old provider keys are not silently rewritten or required as compatibility aliases. See [migration](MIGRATION.md).

In **CLI Tools**, open a client to see its reviewed publisher version and release source. The installed client determines the version used on your machine. [December 12 release comparison](audit/2026-12-12-client-releases.md)

The current compatibility review covers Claude Code, Codex CLI, Antigravity IDE and CLI, and Gemini CLI release sources. Opaque provider signatures and protocol fields are carried by their existing account and request paths. [Provider compatibility](audit/2026-12-07-provider-compatibility.md)

## Discover a model

```bash
curl http://localhost:20128/v1/models \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

Use an exact enabled model or configured combo from this response. `my-route` below is an **example combo you must create**, not a built-in model. The client environment variable `KITSUNE_ROUTER_API_KEY` holds a real issued gateway key; setting it does not create one. Protect keys and never commit them.

The public model list and Gemini's `/v1beta/models` require active connections for account-backed providers. A fresh installation can still list credential-free models. Pausing the last account removes its paid routes. The dashboard catalog and `/v1/models/info` may still describe a registered model; neither grants access. Discovery uses the first active account for live metadata, not the union of every account's entitlements. Saved combos may be listed even when their members cannot currently serve a request.

## Providers that require streaming

For a custom OpenAI-compatible **Chat Completions** or **Responses API** node, enable **Force streaming upstream** when the provider only accepts streaming generations. All keys on that node use the same setting. Kitsune requests SSE from the provider but still returns one JSON response to clients that omit `stream` or set `stream: false`. Streaming clients continue receiving events. If the upstream accepts a generation but then sends a truncated stream, Kitsune reports the failure rather than replaying it on another account. The option is off by default and does not apply to embeddings. [Upstream request](https://github.com/decolua/9router/pull/6191)

## OpenAI-compatible SDKs and editors

Set base URL `http://localhost:20128/v1`, your gateway key, and the chosen route. Choose the client's OpenAI-compatible mode; a native provider login may bypass the custom endpoint.

```python
import os
from openai import OpenAI

client = OpenAI(
    base_url="http://localhost:20128/v1",
    api_key=os.environ["KITSUNE_ROUTER_API_KEY"],
)
response = client.chat.completions.create(
    model=os.environ["KITSUNE_ROUTER_MODEL"],
    messages=[{"role": "user", "content": "Hello"}],
)
print(response.choices[0].message.content)
```

```javascript
import OpenAI from "openai";

const client = new OpenAI({
  baseURL: "http://localhost:20128/v1",
  apiKey: process.env.KITSUNE_ROUTER_API_KEY,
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

For Cursor, Cline, Roo and Continue, use their installed version's custom OpenAI-compatible settings and exact model ID. UI labels/schema versions can differ; do not assume a model listing guarantees tool, vision, document or Responses support. Some hosted editor features cannot reach your localhost.

## Codex CLI

Merge the following provider into `config.toml` in your Codex home. The default directory is `~/.codex`. If you set `CODEX_HOME`, point both Codex and the local router process at the same existing directory.

```toml
model_provider = "kitsunerouter"
model = "my-route"

[model_providers.kitsunerouter]
name = "Kitsune Router"
base_url = "http://localhost:20128/v1"
wire_api = "responses"
env_key = "KITSUNE_ROUTER_API_KEY"
```

Provide the gateway key in the process environment. The dashboard preset reads only the active model and gateway settings into the form. Applying a model to the same gateway reuses the saved credential unless you select a replacement. The preset saves the config with owner-only permissions. Applying or resetting the preset preserves the native sign-in in `auth.json`, other providers, and named agent roles.

Recent Codex versions probe compatible HTTPS gateways for a native model-picker catalog. Kitsune serves its OpenAI-compatible model list at `/v1/models`, so Codex retains its bundled picker. Select an enabled route with `model = "my-route"` in the config or `codex --model my-route` on the command line. Codex 0.177.3 includes GPT-6.3 Astra in its bundled picker. Kitsune lists `cx/gpt-6.3-astra` for Codex and `openai/gpt-6.3-astra` for the OpenAI API. Each route requires its corresponding account access. [Codex 0.177.3](https://github.com/openai/codex/releases/tag/rust-v0.177.3) · [Upstream gateway catalog test](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/app-server/tests/suite/v2/model_list.rs) · [OpenAI model reference](https://developers.openai.com/api/docs/models/gpt-6.3-astra)

## Claude Code

Claude Code appends `/v1/messages` to the gateway base URL. Configure the origin and any reverse-proxy path prefix.

```bash
export ANTHROPIC_BASE_URL="http://localhost:20128"
export ANTHROPIC_AUTH_TOKEN="$KITSUNE_ROUTER_API_KEY"
claude --model my-route
```

Select a configured Messages route. The dashboard’s **Apply** and **Manual Config** remove a terminal `/v1` or `/v1/messages` from the supplied HTTP(S) base URL. For example, `https://router.example.com/team/v1` is saved as `https://router.example.com/team`. Existing clients using the gateway’s `/v1/v1/messages` compatibility route continue to work. Claude Code 2.1.346 completed streaming turns against a loopback Messages fixture at the root and at a reverse-proxy mount. The earlier 2.1.337 check also covered the historical repeated-version path. [Claude Code gateway configuration](https://code.claude.com/docs/en/llm-gateway) · [Claude Code 2.1.346](https://github.com/anthropics/claude-code/releases/tag/v2.1.346)

The dashboard merges Claude Code settings into the `env` object in `~/.claude/settings.json`. To use a separate profile, give Claude Code and the router process the same absolute `CLAUDE_CONFIG_DIR`. The dashboard reads and writes `settings.json` and the optional MCP entry in `.claude.json` in that directory. Its status response contains the endpoint, configured model names, compaction setting and credential-presence flag. Saving the same endpoint can reuse its stored token. Select a token explicitly for a custom endpoint. If the existing profile supplies another destination’s independent Anthropic API key or custom headers, use a separate Claude profile. Claude Desktop uses its own configuration. [Claude Code configuration directories](https://code.claude.com/docs/en/claude-directory#directory-locations)

Set `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1` in Claude Code to show discovered routes in `/model`. Claude Code queries `/v1/models` and displays IDs containing `claude` or `anthropic`. Use `claude --model my-route` or configure a model alias for routes with other names. [Claude Code model discovery](https://code.claude.com/docs/en/llm-gateway-protocol#model-discovery)

For a route using a first-party Anthropic API key, a Messages client can send `anthropic-version: 2026-10-21` to opt into the current public API contract. Requests without that header use `2023-06-01`. The newer contract rejects `temperature`, `top_p`, and `top_k` on all models and adds content restrictions. Claude OAuth and compatible routes use their configured API versions. [Anthropic migration guide](https://platform.claude.com/docs/en/api/migration-2026-10-21)

On that API-key route, sending `speed: "fast"` with `claude-opus-5` adds the provider's documented Fast preview beta header. The upstream validates account availability. Stable Fast models such as Opus 5.5 and Fable 5.2 use the `speed` field directly. [Anthropic Fast mode](https://platform.claude.com/docs/en/build-with-claude/fast-mode#feature-availability)

## OpenCode

For OpenCode V2, add the provider to your existing `opencode.jsonc`, preserving
other settings. Supply the gateway key through the environment of the OpenCode
server, and replace `my-route` with a route configured in Kitsune Router:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "providers": {
    "kitsunerouter": {
      "name": "Kitsune Router",
      "env": ["KITSUNE_ROUTER_API_KEY"],
      "package": "@opencode/ai/providers/openai-compatible",
      "settings": { "baseURL": "http://localhost:20128/v1" },
      "models": { "my-route": { "name": "My route" } }
    }
  },
  "model": "kitsunerouter/my-route"
}
```

This follows the official [V2 custom-provider configuration](https://opencode.ai/v2/docs/providers/#custom).
For Responses and processing-speed variants, see the [V2 example](PROCESSING-SPEED.md#opencode-v2).

In the dashboard, open **CLI Tools → OpenCode**, select the gateway endpoint and key,
and choose the models. The preset registers the primary model and the explorer's
model under the same provider. Applying an existing V2 model preserves its configured
variant, including an explorer selection such as `kitsunerouter/my-route#fast`.
Removing the model also clears its explorer selection. Existing V2 provider configurations use
`providers.kitsunerouter.settings`. For a new file the dashboard writes the
following V1-compatible form, which the V2 loader also accepts.

```json
{
  "$schema": "https://opencode.ai/config.json",
  "provider": {
    "kitsunerouter": {
      "npm": "@ai-sdk/openai-compatible",
      "options": {
        "baseURL": "http://localhost:20128/v1",
        "apiKey": "{env:KITSUNE_ROUTER_API_KEY}"
      },
      "models": { "my-route": { "name": "My route" } }
    }
  },
  "model": "kitsunerouter/my-route"
}
```

Run `opencode models` to check the registered names. If `/v1/models` lists a
Kitsune route such as `provider/team/model`, its full client name is
`kitsunerouter/provider/team/model`. To send a request with the example combo:

```bash
opencode run --model kitsunerouter/my-route "Reply with hello"
```

The dashboard uses verified Kitsune route metadata for the input and output
formats of newly added chat models. For a custom route or combo it leaves these
fields to OpenCode. Existing model definitions, adapter packages, agent options
and JSONC comments are preserved. If both `opencode.json` and `opencode.jsonc` exist, it reports
the two paths so you can choose the file you want to edit.

## Google Antigravity CLI

Antigravity CLI supports a custom Gemini-compatible endpoint in API-key mode. Set the `modelProvider` field in `~/.gemini/antigravity-cli/settings.json`, preserving any other settings. [Google authentication guide](https://antigravity.google/docs/install#using-a-gemini-api-key)

```json
{
  "modelProvider": "gemini"
}
```

Point the CLI at the Kitsune origin and supply your issued gateway key. Pick a model available on your gateway. Antigravity adds the Gemini API version and method to the base URL. [Custom endpoint configuration](https://antigravity.google/docs/install#point-the-cli-to-a-custom-endpoint) · [Headless CLI](https://antigravity.google/docs/cli/headless)

```bash
export GOOGLE_GEMINI_BASE_URL="http://localhost:20128"
export GEMINI_API_KEY="$KITSUNE_ROUTER_API_KEY"
agy models
agy --model gemini-3.8-flash-low -p "Reply with hello" --output-format json
```

The published Linux CLI 1.5.25 completed that model selection through Kitsune on Bun 1.4.5 in a loopback test with a synthetic upstream. It sent one `POST /v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse` with the gateway key in `x-goog-api-key`, then reported a successful turn. This configuration uses the Gemini Developer API wire format. [Publisher manifest](https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json)

## Command Code

To use the installed Command Code CLI through Kitsune Router, open `/connect` in the CLI and add a custom provider. Choose the OpenAI-compatible Chat wire, enter the Kitsune base URL ending in `/v1`, supply a Kitsune API key, and add the exact route ID from the gateway's model list. Choose the resulting provider/model in `/model`. Command Code also accepts the Responses wire for routes that implement it. [Command Code BYOK guide](https://commandcode.ai/docs/byok)

To use Command Code as an upstream, its public Provider API supports third-party clients. In Kitsune's **Providers** page, select **Add OpenAI Compatible**, choose **Chat Completions** or **Responses API** for the desired model, and set the base URL to `https://api.commandcode.ai/provider/v1`. Connect a Command Code Studio key with API access. For a model served through Messages, select **Add Anthropic Compatible** and use the same base URL. The provider documents the endpoint choices per model and bills requests against the applicable API allowance or credits. [Command Code Provider API](https://commandcode.ai/docs/provider)

For the three HTTPS Provider API endpoints above, send `CommandCode-Session-Id` with a stable, non-secret conversation ID (1–256 printable ASCII characters). Kitsune accepts Command Code's documented alternative session headers too. Without one, Kitsune generates a fresh ID for that upstream attempt and reuses it for its HTTP retries. Send the ID yourself to preserve continuity across turns and account changes. Session IDs are not authentication and should not contain a prompt, API key or user email. [Publisher's session contract](https://commandcode.ai/docs/provider#session-id) · [Upstream change](https://github.com/decolua/9router/pull/6259)

## AssemblyAI pre-recorded transcription

Use `assemblyai/assemblyai-stt-3-7` or `assemblyai/universal-2` with a multipart file on `/v1/audio/transcriptions`. The `language` field pins a language code; omit it for detection. Existing `best` and `nano` routes map to these two models respectively. Previous-generation Universal-3 Pro and Universal-3.5 Pro remain addressable by their original IDs but are no longer suggested. Realtime WebSocket models are not interchangeable with this endpoint.

Use a gateway bearer key for the client and store the AssemblyAI API key **without** a `Bearer` prefix in Providers. Both connection checks issue a read-only [list transcripts](https://www.assemblyai.com/docs/api-reference/transcripts/list) request and discard the response body. A rate limit or network failure does not prove the key is invalid. The router does not resubmit a job after an ambiguous submission or failed poll. Check the provider's job list before retrying.

The provider quotes [base prices](https://www.assemblyai.com/llms/pricing.md) of $0.21 per submitted audio hour for STT-3.7 and $0.15 for Universal-2, before channel multipliers and add-ons. They are not text-token costs. [Models and legacy identifiers](https://www.assemblyai.com/llms/models.md)

## Remote endpoints and errors

Use an **operator-managed** HTTPS origin such as `https://router.example.com/v1` for OpenAI-compatible clients; this is a placeholder, not a hosted Kitsune service. Claude Code uses that origin without `/v1`. No ByKitsune account or provider ordering is required.

Respect 429/503 retry metadata and cancellation. Do not retry malformed/unsupported requests indefinitely or treat partial output as successful replay permission. Cost estimates and synthetic protocol checks are not proof of account entitlement, delivered speed or billing. Use [troubleshooting and operations](OPERATIONS.md) for safe diagnostics.

## Codewhale and Cowork

Codewhale 0.10.4 accepts a named Kitsune TOML file with `codewhale --config <path>`. The dashboard uses the current profile directory and supports existing DeepSeek TUI installations. Its settings screen shows the profile path. [Codewhale configuration](https://github.com/codewhale-hq/Codewhale/blob/v0.10.4/docs/CONFIGURATION.md#custom-openai-compatible-gateways)

Cowork's MCP tool listing supports the July 2026 stateless HTTP protocol. For older Streamable HTTP servers it negotiates the protocol revision, keeps the assigned session for the listing, and closes it afterward. [MCP release](https://github.com/modelcontextprotocol/modelcontextprotocol/releases/tag/2026-07-28)
