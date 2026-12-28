# Free-Tier and Local Options

Some supported providers offer limited free allowances, trials, no-auth endpoints or local OpenAI-compatible services. These are distinct arrangements, not a promise of unlimited/free-forever inference. Free-tier availability and terms can change, and local inference has hardware/operating costs.

## Configure deliberately

1. Inspect the provider definitions and current catalog in your installation.
2. Verify the provider's official eligibility, region, quota and permitted usage. A no-auth connection does not imply unrestricted or permanent access.
3. Connect via the supported OAuth/API flow or configure your own compatible endpoint. Do not reuse another product's credentials or model IDs.
4. Request an actually enabled model or add it to your chosen combo. This category does not have to be last in the order.

Kiro, Qwen, iFlow and hosted OpenCode services are upstream products, **not** alternate Kitsune names. Their historical model/plan lists are not current entitlement guarantees. Do not rewrite the genuine OpenCode Zen product/API identity when changing this gateway's branding.

## Local inference

For Ollama Local, register the server address as reachable **from the gateway**. Inside a container, `localhost` means that container, not the host. Verify that the model and tag are installed on the server. For embeddings, select the exact ID from `/v1/models/embedding` and use `/v1/embeddings`. Discovery alone does not check the server's installed models.

On post-1.1.2 source, you can leave the **upstream** key blank if your Ollama Local server needs none. Keep using the **gateway** key in your client. For native Ollama Chat, send the full route and messages to `POST /v1/api/chat`, not `/api/chat`. The default is newline-delimited JSON; use `"stream": false` for a single reply. Selecting that protocol does not by itself keep requests local.

If prompts must stay local, review every fallback destination and optional external token saver. A local first choice does not keep a cloud fallback local.

## OpenCode

The `oc/` prefix selects the Free route. The [official catalog](https://opencode.ai/inference/v1/models) listed these nine chat models with zero text input and output rates on December 25, 2026:

- `big-pickle`
- `deepseek-v4.1-flash-free`
- `flint-v1.1-free`
- `hy4-flash-free`
- `iceman-free`
- `mimo-v2.6-flash-free`
- `muse-ember-1.1-free`
- `nemotron-3.5-lightning-free`
- `nemotron-3.5-super-vl-free`

Catalogs change. Kitsune retains previously listed IDs for saved requests, including `seaglass-alpha-free` and `subq-savant-1.4-free`. Check current discovery before choosing a new route.

[OpenCode restricts free chat models to its own client](https://opencode.ai/docs/console/api/inference/#authentication). To check `oc/big-pickle` from OpenCode, register it under the Kitsune provider and select `kitsunerouter/oc/big-pickle`. Requests retain the client's user agent, session, cache affinity and tools. The dashboard's **Test model** button sends a separate request as Kitsune Router. Access through a gateway still depends on OpenCode.

The separate `ocg/` route uses a Go subscription. Go uses a stable conversation ID for routing and caching. Other coding agents should supply their session ID with each turn. Go listed `iceman-contributor-free` and `beam-contributor` with zero token reference rates. Iceman is a limited-time contributor offer. Its prompts and completions may be used to improve the model. Beam requires the workspace to allow training, retains data for 30 days and has regional restrictions. [OpenCode Go catalog](https://opencode.ai/inference/go/v1/models) · [Go subscription](https://opencode.ai/docs/console/go/)

## Limits

On a 429, honor `Retry-After` when the provider supplies a usable reset. A missing deadline is not immediate permission to retry. The OpenCode Free route does not rotate identities to work around a throttle. Do not switch proxies to evade a quota or policy refusal. A listed model is not proof a particular account can call it.

After a `free_usage_limit` response, Kitsune pauses Free requests across models and relays until the reported reset, or for 30 seconds if no reset is available. During that pause, the 429 message says “No new request was sent upstream.” The 30-second pause is local and does not predict when free access will resume.

An explicit `inference_overloaded` response can trigger a bounded retry in the same session and on the same network route, but not after output, metered work, a retry veto or a provider reset instruction. A generic 429 does not trigger this retry. [OpenCode rate-limit diagnostics](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md#opencode-rate-limits)

No ByKitsune account is required. You control provider order and deployment. See [routing](/en/features/smart-routing/) and [usage](/en/features/quota-tracking/) for known/unknown quota and price behavior; unknown cost is not free.
