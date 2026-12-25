# Codex CLI Integration

The gateway executable is `kitsune-router`; the new client provider key is **`kitsunerouter`**. Connect an eligible upstream and create/copy a gateway key first. This does not grant a Codex/OpenAI subscription or make every native feature available.

## Configuration

Merge into `~/.codex/config.toml`, not `config.json`. If you use `CODEX_HOME`, point Codex and the local gateway at the same existing directory. Keep the top-level fields above any TOML tables and edit an existing provider table rather than duplicating it:

```toml
model_provider = "kitsunerouter"
model = "my-route"

[model_providers.kitsunerouter]
name = "Kitsune Router"
base_url = "http://localhost:20128/v1"
wire_api = "responses"
env_key = "KITSUNE_ROUTER_API_KEY"
```

Create `my-route` as a combo first, or substitute an exact enabled model ID. Supply `KITSUNE_ROUTER_API_KEY` privately as an issued **gateway** key. Environment variables in this example do not create a key or replace upstream account authorization.

The dashboard preset can instead write a static Authorization header in the provider table. Protect that file as a secret and preserve unrelated providers, agent roles and `auth.json`. A native Codex sign-in and a gateway API key serve different purposes.

## Check the route

```bash
curl http://localhost:20128/api/health
curl http://localhost:20128/v1/models \
  -H "Authorization: Bearer $KITSUNE_ROUTER_API_KEY"
codex --model my-route
```

For remote access replace the base with an operator-managed HTTPS `/v1` endpoint; localhost is not a cloud service. Health and model discovery do not verify account entitlement, live throughput or billing. Unsupported controls/documents may fail locally rather than be silently discarded. See [processing speed](https://github.com/ByKitsune/kitsune-router/blob/master/docs/PROCESSING-SPEED.md), [integration reference](https://github.com/ByKitsune/kitsune-router/blob/master/docs/INTEGRATIONS.md) and [migration](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md).

The Codex picker can retain its bundled catalog even when `/v1/models` lists your route. Select it explicitly with `--model` or `model` in TOML. For GPT-6.3 Astra, `cx/gpt-6.3-astra` needs Codex account access and `openai/gpt-6.3-astra` needs an OpenAI API connection. Their quotas and prices are separate.

## When a Responses stream stops

On post-1.1.2 source, native startup events such as `response.created` can arrive before the first text. They do not signal completion. A later failure can still end the stream. Respect `Retry-After` and any retry veto; don't resubmit generated output, tool calls or metered work automatically. Use the [request ID](/en/troubleshooting/) to inspect attempts and check [Codex quota windows](/en/features/quota-tracking/) before another run.
