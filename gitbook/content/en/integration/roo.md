# Roo Integration

Use the OpenAI-compatible connection mode supported by your installed Roo version. Kitsune Router provides routing/translation, not an upstream subscription or a guarantee that every model supports every Roo feature.

## Connection settings

```text
Base URL: http://localhost:20128/v1
API key: an issued Kitsune Router gateway key
Model: an exact enabled model ID or your configured combo
```

Start the gateway, connect a permitted provider and create/copy the gateway key first. Discover actual routes through authenticated `/v1/models`. A sample name such as `my-route` works only after you create it as a combo.

In **Roo Settings → API Provider**, choose **OpenAI Compatible**. Enter the `/v1` base above, not a full Chat Completions URL. If you see requests for `/api/chat`, check the selected provider mode: that's an Ollama path. The [Ollama bridge](/en/integration/other-tools/) on post-1.1.2 source uses `/v1/api/chat`, not a root `/api/chat` alias.

Keep other editor and provider settings. Custom provider identifiers use **`kitsunerouter`**, while **`kitsune-router`** is the executable. Never put upstream OAuth secrets in client examples or issues.

## Limits and diagnostics

First check `/api/health`, then try a small read-only task. Health alone does not prove tool access. For a multi-step edit, choose a route whose members all support the required tools. A model that can answer text may reject tool selection, a schema constraint or a screenshot. Use the reported field to correct the request or choose a compatible route.

If Roo stops after a file change, inspect the workspace before resuming. Retrying the whole task can duplicate both tool effects and paid model calls. On post-1.1.2 source, look up the exact request ID in **Usage → Request details** to distinguish gateway attempts from new client requests. Honor provider reset times and [attempt limits](/en/features/smart-routing/).

Use an operator-managed authenticated HTTPS endpoint for remote access. There is no default Kitsune cloud endpoint or compulsory ByKitsune account.

[Other tools](/en/integration/other-tools/) · [Troubleshooting](/en/troubleshooting/) · [Migration](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md).
