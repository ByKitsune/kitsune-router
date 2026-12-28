# Quick Start

For a **fresh local installation**, use the [published 1.1.2 launcher](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) with **Bun 1.4.4 or newer**. Already running Kitsune Router, ZenRouter or 9Router? Stop the old processes and back up the complete private state before following the [upgrade instructions](/en/getting-started/installation/).

## 1. Start the gateway

Set a strong `INITIAL_PASSWORD` in your private environment before launching. Bind to loopback so the dashboard and API listen only on this machine.

```bash
bunx @bykitsune/router@1.1.2 --host 127.0.0.1
```

Open `http://127.0.0.1:20128/dashboard` and sign in. Leave the gateway running while you configure your tool.

## 2. Connect your provider

Open **Providers** and add an [API key](/en/providers/cheap/), an authorized [subscription account](/en/providers/subscription/) or a [local provider](/en/providers/free/). No ByKitsune account is required. Gemini CLI and Antigravity OAuth are off by default because third-party use can lead to account suspension or a permanent ban.

## 3. Create a gateway key and choose a route

In **Endpoint & key**, copy an active **gateway** API key or create one. Use a separate key for each tool if you want to compare their [usage](/en/features/quota-tracking/). Set `KITSUNE_ROUTER_API_KEY` privately in your client environment and run these checks in another terminal. The variable holds an issued key; it does not create one. Never give the client an upstream refresh token.

```bash
curl http://localhost:20128/api/health
curl http://localhost:20128/v1/models \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
```

Health checks the gateway and storage, not upstream inference. Copy an exact model ID from the list or [create a combo](/en/features/combos/) such as `my-route` with your chosen fallback order. A listed route does not guarantee account access or available quota.

## 4. Configure your tool

OpenAI-compatible base URL: `http://localhost:20128/v1`. Supply the gateway key and exact model/combo. New custom provider identifiers use **`kitsunerouter`**, while the executable is **`kitsune-router`**. [Codex](/en/integration/codex/) and [Claude Code](/en/integration/claude-code/) have different wire/base-URL requirements.

Send one short, non-sensitive request from your tool and check **Usage** for that route. A real model call may incur charges. If it fails, keep the `x-request-id` when available and follow [troubleshooting](/en/troubleshooting/) before retrying.

Using a [source checkout after 1.1.2](/en/changelog/)? **Edit Connection → Test Model** sends a separate, potentially billable request on the selected eligible account. You don't need to run it just to list models or set up a client.
