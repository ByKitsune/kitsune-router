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

If prompts must stay local, review every fallback destination and optional external token saver. A local first choice does not keep a cloud fallback local.

## OpenCode

The `oc/` prefix selects the Free route. The official Zen catalog listed nine chat models with zero text input and output rates on December 3, 2026.

- `big-pickle`
- `deepseek-v4.1-flash-free`
- `flint-40b-free`
- `hy4-flash-free`
- `iceman-free`
- `mimo-v2.6-flash-free`
- `nemotron-3.5-lightning-free`
- `nemotron-3.5-super-vl-free`
- `seaglass-alpha-free`

This is a historical list. The [December 22 catalog review](https://github.com/ByKitsune/kitsune-router/blob/master/docs/audit/2026-12-22-opencode-models.md) no longer found `seaglass-alpha-free` in public discovery. That alone proves neither retirement nor access. Check your current catalog before choosing a route.

The Console guide publishes separate API-key endpoints. The Free route uses its Zen endpoint and returns upstream access denials. Native OpenCode calls retain supplied session metadata and tools. Other clients identify the gateway as Kitsune Router. [OpenCode Zen catalog](https://opencode.ai/zen/v1/models) · [Console model guide](https://opencode.ai/v2/docs/console/models/)

The separate `ocg/` route uses a Go subscription. Go listed `iceman-contributor-free` and `beam-contributor` with zero token reference rates. Go uses the native OpenCode conversation’s supplied session header for routing and caching. Go access and plan limits apply. Iceman is a limited-time contributor offer. Its prompts and completions may be used to improve the model. Beam requires the workspace to allow training, retains data for 30 days and has regional restrictions. [OpenCode Go catalog](https://opencode.ai/zen/go/v1/models) · [Go subscription](https://opencode.ai/v2/docs/console/go/)

## Limits

On a 429, honor `Retry-After` when the provider supplies a usable reset. A missing deadline is not immediate permission to retry. The OpenCode Free route does not rotate identities to work around a throttle. Do not switch proxies to evade a quota or policy refusal. A listed model is not proof a particular account can call it.

No ByKitsune account is required. You control provider order and deployment. See [routing](/en/features/smart-routing/) and [usage](/en/features/quota-tracking/) for known/unknown quota and price behavior; unknown cost is not free.
