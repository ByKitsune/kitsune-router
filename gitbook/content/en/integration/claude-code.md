# Claude Code Integration

Start Kitsune Router, connect a permitted upstream, create/copy a gateway API key and choose a Messages-capable model or combo. No ByKitsune account is required. `my-route` below is a combo you must create, not a bundled model.

## Configure the client

Claude Code appends `/v1/messages`, so use the origin **without a trailing `/v1`**:

```bash
export ANTHROPIC_BASE_URL="http://localhost:20128"
export ANTHROPIC_AUTH_TOKEN="$KITSUNE_ROUTER_API_KEY"
claude --model my-route
```

`KITSUNE_ROUTER_API_KEY` holds an issued gateway key in your private client environment. It is not a server setting that creates one and must not contain an upstream OAuth refresh token. Preserve any existing shell/client settings; scope variables to the session when testing.

## Dashboard preset and limits

The preset merges values under `env` in `~/.claude/settings.json`. Back up that file first. For a separate profile, give both Claude Code and the gateway process the same absolute `CLAUDE_CONFIG_DIR`. Use a separate profile if existing API keys or custom headers belong to another destination. Claude Desktop uses different settings.

If `my-route` is missing from `/model`, try `claude --model my-route`. Even with `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1`, Claude Code filters discovered IDs for `claude` or `anthropic`. Keep a reverse-proxy path prefix such as `/team` in `ANTHROPIC_BASE_URL`, but omit `/v1/messages`.

If Claude Code sends a short model name, open **Combos & adapters → Use client model names → Claude Code presets** on post-1.1.2 source. Check each name and destination before choosing **Create selected**. Only matching advertised destinations are offered; the preset does not guess where `default` or `opusplan` should go.

Use `http://localhost:20128/api/health` to inspect gateway health and authenticated `/v1/models` for routes. A model listing does not establish tools/media/document support or account entitlement. For remote access, use your operator-managed HTTPS origin, without `/v1`; there is no default hosted Kitsune service.

## Troubleshoot a tool turn

A Messages `tool_use` block is a request for the client to run a tool. Return the real result using the matching `tool_use_id`; never invent a result to repair an interrupted stream. If a route rejects a PDF or thinking budget, check the reported parameter and choose a capable route or adjust the request explicitly. Increasing an output cap can increase cost.

If Claude Code's context estimate differs from **Usage**, check `POST /v1/messages/count_tokens`. On current source, `x-kitsune-router-token-count: local-text-estimate` means the gateway estimated text locally, including tool definitions and structured arguments. It did not run the provider's tokenizer or count encoded image and file bytes. Leave room for attachments and provider formatting.

For an OAuth-backed Claude Code upstream, check [account caps and resets](/en/features/quota-tracking/) before retrying. This is separate from using Claude Code as a client. [Integration reference](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md) · [Migration](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)
