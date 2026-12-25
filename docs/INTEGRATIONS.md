# Connect tools to Kitsune Router

The executable is **`kitsune-router`**; the custom provider identifier in new tool configuration is **`kitsunerouter`**. These are different contracts. Standard API paths and port **20128** remain unchanged. Connect permitted upstreams and copy an issued **gateway** key before configuring clients.

**Check the destination before selecting a key.** A local gateway can send prompts, tool results and attachments to the selected upstreams, including eligible members of a combo. Use only accounts and clients authorized for this purpose. A subscription login is not permission to proxy traffic. Codex, Claude Code and other session-backed providers may restrict or suspend access. [Google OAuth has an additional opt-in](#google-antigravity-cli).

The profile safeguards and routing details below describe JavaScript `master`, including changes after the [published 1.1.2 launcher](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2). See [installation](INSTALLATION.md) for the Bun runtime and source setup. **CLI Tools** edits files on the **router host**, not the machine viewing the dashboard. If the client is elsewhere, use manual configuration there.

- Back up the client's private configuration before applying a preset. Merge examples into existing files. Reset removes managed settings; it does not restore a previous configuration. Old provider keys are not silently rewritten. See [migration](MIGRATION.md).
- Use real directories and regular, unshared files for local presets. Resolve a parse error, conflicting file or concurrent edit before applying again. Do not replace an unreadable file with an empty one. Presets that update multiple files can roll back ordinary write failures, but a crash between file replacements can leave a partial change.
- A saved credential can be reused for the same destination. Automatic selection of an active local gateway key is limited to the router's loopback listener or an exact configured gateway endpoint. For a different host, port or path, verify it and explicitly select its key. Protect files and manual previews that contain credentials.
- The [publisher inventory](../open-sse/config/clientReleases.json), the [gateway's protocol versions](../open-sse/config/clientVersions.js) and your installed client can differ. The [December 12 release comparison](audit/2026-12-12-client-releases.md) and [provider compatibility review](audit/2026-12-07-provider-compatibility.md) are dated evidence, not a guarantee of current access.

## Gateway keys in examples

In **CLI Tools**, select a key for the exact gateway you intend to configure. A masked preview is not a working credential. Where available, **Copy with API key** puts the real key on the clipboard. Browser-saved custom keys are stored in plaintext in that browser profile. Do not save them on shared devices.

In **Media providers**, the displayed and copied curl examples use `YOUR_KEY`. Supply your issued gateway key privately on the machine that runs the command. **Run** uses the first usable active gateway key, if available, and sends the request to the dashboard's own gateway, even when the example shows the tunnel URL. It can incur provider charges. Check the model, input and any pinned connection first. Even without the key, the copied command can contain confidential prompts, file names or signed URLs.

## Discover a model

```bash
curl http://localhost:20128/v1/models \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

Use an exact enabled model or configured combo from this response. `my-route` below is an **example combo you must create**, not a built-in model. The client environment variable `KITSUNE_ROUTER_API_KEY` holds a real issued gateway key; setting it does not create one. Protect keys and never commit them.

`/v1/models` lists chat routes. For other services, use the matching list, such as `/v1/models/embedding`, `/v1/models/image` or `/v1/models/stt`. Keep every segment of the returned ID. For example, `/v1/models/info?id=gemini/gemini-2.5-flash-lite&kind=stt` asks about transcription rather than chat. This is a reference lookup, not a credential test.

Account-backed lists exclude disabled, restricted and reauthentication-required connections. Credential-free models can appear before setup. Discovery can combine explicit model selections from several accounts but uses at most one eligible unrestricted connection per provider for live metadata. A temporary routing pause, cooldown or quota limit can prevent a listed route from serving. A saved combo can also be listed without a usable member. See [how the catalog is assembled](CLIENT-MODEL-RECONCILIATION.md#reading-discovery-on-master).

## Choose the client protocol

The URL determines the client's response format. Kitsune selects the upstream protocol separately for the resolved provider and model. For example, a Chat request to `openai/gpt-6.2-sol` goes upstream as Responses but returns Chat choices. The returned `model` can be the requested alias or combo; it does not identify the serving account.

| Client request | Send | Read |
| --- | --- | --- |
| `POST /v1/chat/completions` | `messages`; use `stream: true` for SSE | `choices[].message` or streamed `choices[].delta`; a usage trailer can have empty `choices` |
| `POST /v1/responses` | `input`, optionally `instructions` | Typed `output` items or `response.*` events; inspect terminal status and any error |
| `POST /v1/messages` | Messages `system`, `messages` and `max_tokens` | Content blocks and `stop_reason`; streamed Messages uses native events, not `[DONE]` |
| `POST /v1beta/models/{id}:generateContent` | Gemini `contents` with typed `parts` | `candidates` and `usageMetadata` when reported. Use `:streamGenerateContent?alt=sse` for streaming, not a body flag |

For client-executed tools, assemble each call separately. Chat fragments are indexed by **choice and tool**. In Responses, `item_id` and `output_index` identify streamed items; return the tool result against `call_id`, not the item's `id`. In Messages, pair `tool_result.tool_use_id` with `tool_use.id`. Keep parallel replies, typed media, error flags and opaque signatures with their original calls. Do not insert fabricated replies or convert data that looks like a tool declaration into a new tool.

Wait for a complete call and a valid terminal outcome before acting. Check the exact name, namespace, permissions and arguments against the original schema. [Some destination schemas](audit/2026-12-22-upstream-transport.md) express fewer constraints. A partial argument, refusal, filtered answer or failed stream is not permission to run a tool. For token totals, see [response and accounting policy](REASONING-BUDGETS.md#response-and-accounting-policy).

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

For this manual example, supply the gateway key in the Codex process environment. **CLI Tools → OpenAI Codex CLI / App** can instead save an `Authorization` header in the private `config.toml`. It replaces competing authentication fields when you select a new key. Asking to preserve a credential for a different endpoint or path returns a conflict (`409`); reload the profile and select the correct key. A change of destination does not carry over the old headers.

The preset sets `agents.default_subagent_model` to the selected subagent model or the primary model. It removes the older model-only `[agents.subagent]` entry, not custom named roles. Apply and reset leave `auth.json` and other providers alone. The preset serializes TOML again, so keep a private copy if formatting or comments matter.

Recent Codex versions probe compatible HTTPS gateways for a native model-picker catalog. Kitsune serves its OpenAI-compatible model list at `/v1/models`, so Codex retains its bundled picker. Select an enabled route with `model = "my-route"` in the config or `codex --model my-route` on the command line. Codex 0.177.3 includes GPT-6.3 Astra in its bundled picker. Kitsune lists `cx/gpt-6.3-astra` for Codex and `openai/gpt-6.3-astra` for the OpenAI API. Each route requires its corresponding account access. [Codex 0.177.3](https://github.com/openai/codex/releases/tag/rust-v0.177.3) · [Upstream gateway catalog test](https://github.com/openai/codex/blob/rust-v0.174.0/codex-rs/app-server/tests/suite/v2/model_list.rs) · [OpenAI model reference](https://developers.openai.com/api/docs/models/gpt-6.3-astra)

**When Codex is the upstream:** `cx/` uses a ChatGPT account, unlike `openai/` with a project key. The Codex HTTP route forces `store: false` and streams upstream even for JSON clients. Send the full turn history in `input`, including required tool results and encrypted reasoning items. Non-null `previous_response_id` or `conversation` returns `400 unsupported_parameter`, even with explicit input. [GPT-6.2 route differences](GPT-6.2.md)

An official-client-only refusal is terminal (`403 upstream_request_blocked` before streaming), not proof of a ban. Use the provider's supported client. A confirmed account or workspace deactivation instead restricts that connection (`upstream_account_restricted`). If the refusal arrives inside an HTTP 200 stream, inspect the error or `response.failed` event; do not replay the prompt or use partial tools. [Codex refusal cases](../tests/unit/codex-sse-peek.test.js)

A specific validation or access rejection is not a quota event merely because a wrapper says `usage_limit_reached`. Conversely, a typed quota or credit error is not a model entitlement denial just because its message mentions a plan. Conflicting readings for the same workspace and quota family do not prove that capacity has returned. A normal allowance does not establish review or Spark headroom. [Quota evidence](../tests/unit/codex-quota-cap-evidence.test.js)

## Claude Code

Claude Code appends `/v1/messages` to the gateway base URL. Configure the origin and any reverse-proxy path prefix.

```bash
export ANTHROPIC_BASE_URL="http://localhost:20128"
export ANTHROPIC_AUTH_TOKEN="$KITSUNE_ROUTER_API_KEY"
claude --model my-route
```

Select a configured Messages route. The dashboard’s **Apply** and **Manual Config** remove a terminal `/v1` or `/v1/messages` from the supplied HTTP(S) base URL. For example, `https://router.example.com/team/v1` is saved as `https://router.example.com/team`. Existing clients using the gateway’s `/v1/v1/messages` compatibility route continue to work. Claude Code 2.1.346 completed streaming turns against a loopback Messages fixture at the root and at a reverse-proxy mount. The earlier 2.1.337 check also covered the historical repeated-version path. [Claude Code gateway configuration](https://code.claude.com/docs/en/llm-gateway) · [Claude Code 2.1.346](https://github.com/anthropics/claude-code/releases/tag/v2.1.346)

The dashboard merges managed `env` entries into `~/.claude/settings.json`. The optional Exa MCP entry lives in `~/.claude.json` by default. For a separate profile, give Claude Code and the router process the same absolute `CLAUDE_CONFIG_DIR`; both files then live there. A custom Exa definition is left alone. Status reports the endpoint, model names, compaction setting and token presence, not the token. Do not point an existing `ANTHROPIC_API_KEY` or `ANTHROPIC_CUSTOM_HEADERS` at another destination. The preset refuses that switch; use a separate profile and check inherited environment variables as well. Claude Desktop uses its own configuration. [Claude Code configuration directories](https://code.claude.com/docs/en/claude-directory#directory-locations)

**Claude Code as a client** can use a permitted Messages route without a Claude subscription upstream. **Claude Code as a provider** (`cc/` or `claude/`) uses OAuth. A third-party extra-usage notice can refuse the request without indicating a suspended account or exhausted plan window. An organization OAuth denial or an account hold requires resolution with the administrator or Anthropic. A rejected refresh grant can require a new sign-in; signing in is not a remedy for a hold. See [Claude access decisions](../open-sse/services/claudeAccountPolicy.js).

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
V1-compatible structure. This manual example uses an environment reference;
applying a key through the dashboard can store its actual value in the private file.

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
fields to OpenCode. For the same destination, the preset preserves existing
model definitions, adapter packages, agent options and JSONC comments. On a
URL change, review and reapply any needed provider, model and variant options:
headers, bodies and other potentially secret settings do not move to the new
destination. If both `opencode.json` and `opencode.jsonc` exist, resolve the
ambiguity before using the preset.

## Hermes Agent

Use a private, absolute `HERMES_HOME` on the router host and run Hermes with that same profile. The default is `~/.hermes`. **CLI Tools → Hermes Agent** edits only that profile, not all profiles. For a new setup, the preset writes the gateway key to the profile's `.env` as `KITSUNE_ROUTER_API_KEY`. Keep the literal reference below in `config.yaml`, not the key itself:

```yaml
model:
  default: "my-route"
  provider: "custom"
  base_url: "http://localhost:20128/v1"
  api_key: "${KITSUNE_ROUTER_API_KEY}"
```

Do **not** replace the profile-wide `OPENAI_API_KEY`. The preset can retain a working legacy `${OPENAI_API_KEY}` reference at the same trusted gateway. New keys use the dedicated variable. Stop Hermes before switching destinations: a running session may retain the old URL while rereading `.env`. Reset the previous managed gateway first or use another private profile. If another setting uses the dedicated key, do not rotate it out from under that setting. [Hermes profile handling](../src/app/api/cli-tools/hermes-settings/route.js)

## Google Antigravity CLI

**Google may suspend access or permanently ban an account for using Antigravity or Gemini CLI OAuth through a third-party gateway.** The `ag/` and `gc/` OAuth profiles are off by default and require the [operator's explicit risk decision](audit/2026-12-22-js-router.md#google-oauth-risk). Consent is not provider permission. Resolve verification or restrictions directly with Google. An API key for the Gemini Developer API and Vertex AI authorization are separate from these OAuth sessions.

The following is **Antigravity CLI as a client in API-key mode**, not an instruction to connect an Antigravity OAuth account. Set `modelProvider` in `~/.gemini/antigravity-cli/settings.json`, preserving any other settings. [Google authentication guide](https://antigravity.google/docs/install#using-a-gemini-api-key)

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

The `-low` picker label above was specific to that CLI check; do not append it to every Gemini API model ID. For a native SDK, read `supportedGenerationMethods` on the exact `/v1beta/models` entry. Supply the gateway key via `x-goog-api-key` rather than putting a secret in the URL.

On `master`, `:countTokens`, `:embedContent` and `:batchEmbedContents` require an eligible **Gemini Developer API key** connection and a registered model for the operation. There is no general OAuth, Vertex or combo fallback for these actions. Count either `contents` or `generateContentRequest`, not both. Embeddings use `content` or a batch of 1–100 `requests`, all for the path model. A tokenizer's `totalTokens` is not a generation charge. [Native request rules](../src/app/api/v1beta/models/nativeActions.js)

## Command Code

To use the installed Command Code CLI through Kitsune Router, open `/connect` in the CLI and add a custom provider. Choose the OpenAI-compatible Chat wire, enter the Kitsune base URL ending in `/v1`, supply a Kitsune API key, and add the exact route ID from the gateway's model list. Choose the resulting provider/model in `/model`. Command Code also accepts the Responses wire for routes that implement it. [Command Code BYOK guide](https://commandcode.ai/docs/byok)

To use Command Code as an upstream, its public Provider API supports third-party clients. In Kitsune's **Providers** page, select **Add OpenAI Compatible**, choose **Chat Completions** or **Responses API** for the desired model, and set the base URL to `https://api.commandcode.ai/provider/v1`. Connect a Command Code Studio key with API access. For a model served through Messages, select **Add Anthropic Compatible** and use the same base URL. The provider documents the endpoint choices per model and bills requests against the applicable API allowance or credits. [Command Code Provider API](https://commandcode.ai/docs/provider)

For the three HTTPS Provider API endpoints above, send `CommandCode-Session-Id` with a stable, non-secret conversation ID (1–256 printable ASCII characters). Kitsune accepts Command Code's documented alternative session headers too. Without one, Kitsune generates a fresh ID for that upstream attempt and reuses it for its HTTP retries. Send the ID yourself to preserve continuity across turns and account changes. Session IDs are not authentication and should not contain a prompt, API key or user email. [Publisher's session contract](https://commandcode.ai/docs/provider#session-id) · [Upstream change](https://github.com/decolua/9router/pull/6259)

## AssemblyAI pre-recorded transcription

Use `assemblyai/assemblyai-stt-3-7` or `assemblyai/universal-2` with a multipart file on `/v1/audio/transcriptions`. The `language` field pins a language code; omit it for detection. Existing `best` and `nano` routes map to these two models respectively. Previous-generation Universal-3 Pro and Universal-3.5 Pro remain addressable by their original IDs but are no longer suggested. Realtime WebSocket models are not interchangeable with this endpoint.

Use a gateway bearer key for the client and store the AssemblyAI API key **without** a `Bearer` prefix in Providers. Both connection checks issue a read-only [list transcripts](https://www.assemblyai.com/docs/api-reference/transcripts/list) request and discard the response body. A rate limit or network failure does not prove the key is invalid. The router does not resubmit a job after an ambiguous submission or failed poll. Check the provider's job list before retrying.

The provider quotes [base prices](https://www.assemblyai.com/llms/pricing.md) of $0.21 per submitted audio hour for STT-3.7 and $0.15 for Universal-2, before channel multipliers and add-ons. They are not text-token costs. [Models and legacy identifiers](https://www.assemblyai.com/llms/models.md)

## Local agent permissions

The optional Devin CLI integration runs a program on the gateway host. Its provider is hidden by default. Discovering a binary is not authorization to run it. Current source requires an operator-approved absolute directory in `KITSUNE_ROUTER_DEVIN_WORKSPACE`. The filesystem root and shared temporary directory are not eligible. A supplied working directory that conflicts with the configured one is rejected; prompt text and tool results do not select the directory. The gateway does not automatically approve interactive permission requests.

**A working directory is not a sandbox.** Isolate the process, files, credentials and network access outside the gateway. Do not enable local agent execution for untrusted clients. Use limited permissions and keep the account separate from other services.

## Remote endpoints and errors

Use an **operator-managed** HTTPS origin such as `https://router.example.com/v1` for OpenAI-compatible clients; this is a placeholder, not a hosted Kitsune service. Claude Code uses that origin without `/v1`. No ByKitsune account or provider ordering is required.

Stop on `x-should-retry: false`, cancellation, authorization or policy denials, and accepted or ambiguous work. `Retry-After` can indicate when capacity might return; it does not authorize replay of an earlier generation. For a `400`, inspect the error `code` and `param` and correct the request. For a late stream failure, keep the terminal event and any reported usage rather than treating HTTP 200 as completion.

When reporting a problem, use the request ID (`x-request-id` where returned), endpoint and sanitized error code. With request details enabled, match the ID in **Usage → Details** to inspect attempts and the combo path. Never post profile files, keys, signed history or private prompts. Model tests can incur charges; a credential check does not prove inference, tool or tier access. See [troubleshooting and operations](OPERATIONS.md).

## Codewhale and Cowork

Codewhale 0.10.4 accepts a named Kitsune TOML file with `codewhale --config <path>`. The dashboard uses the current profile directory and supports existing DeepSeek TUI installations. Its settings screen shows the profile path. [Codewhale configuration](https://github.com/codewhale-hq/Codewhale/blob/v0.10.4/docs/CONFIGURATION.md#custom-openai-compatible-gateways)

Cowork's MCP tool listing supports the July 2026 stateless HTTP protocol. For older Streamable HTTP servers it negotiates the protocol revision, keeps the assigned session for the listing, and closes it afterward. [MCP release](https://github.com/modelcontextprotocol/modelcontextprotocol/releases/tag/2026-07-28)
