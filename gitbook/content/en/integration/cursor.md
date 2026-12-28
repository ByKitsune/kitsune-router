# Cursor Integration

Use Cursor's custom OpenAI-compatible endpoint controls where supported by your installed version. This routes selected requests to Kitsune Router; it does not turn a provider connection into a Cursor subscription or enable every hosted editor feature.

## Configure

1. Start the gateway, connect an authorized upstream and choose an enabled model or combo from `/v1/models`.
2. Check your Cursor plan and where the request originates. Cursor's hosted services **cannot reach your computer's localhost**. For hosted calls, set up an [authenticated HTTPS endpoint](/en/deployment/cloud/) first. Share a dedicated gateway key only if your policy permits sending it to the editor service.
3. In **Settings → Models**, use the supported OpenAI API key and base URL controls. Add the exact custom model. Replace the example host with your own reachable service:

```text
Base URL: https://router.example.com/v1
API key: an issued gateway key
Model: an exact enabled model ID or configured combo
```

Only a feature running directly on the gateway machine can use `http://localhost:20128/v1`. Do not expose an unauthenticated dashboard to work around access. If a custom provider identifier is required, use `kitsunerouter`, not the executable `kitsune-router`.

If Cursor sends a model name without a provider prefix, check **Combos & adapters → Use client model names → Cursor presets** on post-1.1.2 source. Review the destination next to each name, then choose **Create selected** only for the mappings you want. Existing names and aliases are skipped. This creates gateway routes, not entries in Cursor's model picker.

## Network and capability limits

Using Cursor **as an upstream** is a separate choice from configuring the editor. On post-1.1.2 source, a Cursor upstream can hand declared tools back to the requesting client. The gateway does not execute IDE actions. Return actual results with matching call IDs, including any supported typed images. A partial stream or missing final status is not proof of success.

If a Cursor upstream returns `unsupported_parameter` for `reasoning_effort`, `thinking_budget` or a required tool choice, use a route that supports that control. The native transport also rejects proxy or relay requirements it cannot honor. Keep the required network policy and choose a compatible route instead of bypassing it. [Cursor transport contract](https://github.com/ByKitsune/kitsune-router/blob/master/docs/ARCHITECTURE.md#cursor-agentservice-input-and-tool-handoff)

Tool, vision, structured-output and document support depend on the selected route and client wire. Check actual errors/capabilities rather than assuming the largest context or every model feature. See [other tools](/en/integration/other-tools/), [troubleshooting](/en/troubleshooting/) and [migration](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md).
