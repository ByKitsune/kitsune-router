# Cline Integration

Kitsune Router can serve Cline through an OpenAI-compatible endpoint. Use the configuration schema/UI for your installed Cline version; don't substitute a native upstream login that bypasses the gateway.

## Setup

1. Start Kitsune Router and connect a permitted provider.
2. Create/copy a gateway API key and choose an exact enabled model or configured combo.
3. Select **OpenAI Compatible** in Cline and enter:

```text
Base URL: http://localhost:20128/v1
API key: your issued gateway key
Model ID: your enabled model or combo
```

Review the Cline preset before applying it. Keep unrelated editor settings and credentials private. If your client asks for a custom provider ID, use `kitsunerouter`; the gateway command is `kitsune-router`. A remote extension host needs an endpoint it can reach, not your workstation's `localhost`.

## Verify behavior

Start with a small text request, then a harmless read-only tool call. If text works but a tool fails, check the selected model's tool support and the error before approving another run. Streamed arguments can arrive in fragments; a partial tool call is not a successful action. Check the workspace for side effects before resuming an interrupted task.

If you're also using **Cline as the upstream**, check the account catalog first. A `cline-pass/` model belongs to ClinePass, not the regular Cline list. On post-1.1.2 source the gateway unwraps successful `success`/`data` Chat replies, including streamed reasoning, tool arguments and final usage. A failed reply can still carry usage. Check **Usage** before rerunning a task that appeared blank.

For screenshots, choose a vision-capable route and confirm every [combo](/en/features/combos/) member can handle the attachment. On post-1.1.2 source, typed images stay associated with their tool results. If a remote image cannot be fetched safely, use a supported inline attachment rather than sending credentials in its URL.

Respect 429/503 retry deadlines; adding accounts is not permission to bypass provider limits. For remote use, configure your own authenticated HTTPS origin. No ByKitsune account or default hosted endpoint is required. [Integration reference](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md) · [Troubleshooting](/en/troubleshooting/).
