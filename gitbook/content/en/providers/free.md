# Free-Tier and Local Options

Some supported providers offer limited free allowances, trials, no-auth endpoints or local OpenAI-compatible services. These are distinct arrangements, not a promise of unlimited/free-forever inference. Free-tier availability and terms can change, and local inference has hardware/operating costs.

## Configure deliberately

1. Inspect the provider definitions and current catalog in your installation.
2. Verify the provider's official eligibility, region, quota and permitted usage. A no-auth connection does not imply unrestricted or permanent access.
3. Connect via the supported OAuth/API flow or configure your own compatible endpoint. Do not reuse another product's credentials or model IDs.
4. Request an actually enabled model or add it to your chosen combo. This category does not have to be last in the order.

Kiro, Qwen, iFlow and hosted OpenCode services are upstream products, **not** alternate Kitsune names. Their historical model/plan lists are not current entitlement guarantees. Do not rewrite the genuine OpenCode Zen product/API identity when changing this gateway's branding.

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

Eligibility and availability depend on the hosted service. The Console guide publishes separate API-key endpoints. The Free route uses its existing Zen endpoint and returns upstream access denials. Calls from a native OpenCode client retain its supplied metadata and tools. Other clients identify the gateway as Kitsune Router. A 429 with a reset time is returned with `Retry-After`. [OpenCode Zen catalog](https://opencode.ai/zen/v1/models) · [Console model guide](https://opencode.ai/v2/docs/console/models/)

The separate `ocg/` route uses a Go subscription. Go listed `iceman-contributor-free` and `beam-contributor` with zero token reference rates. Go uses the native OpenCode conversation’s supplied session header for routing and caching. Go access and plan limits apply. Iceman is a limited-time contributor offer. Its prompts and completions may be used to improve the model. Beam requires the workspace to allow training, retains data for 30 days and has regional restrictions. [OpenCode Go catalog](https://opencode.ai/zen/go/v1/models) · [Go subscription](https://opencode.ai/v2/docs/console/go/)

## Limits

If quota is exhausted, respect the reset/retry guidance rather than rotating identities or proxies to evade provider policy. No zero-cost, nonstop-coding or universal Claude access claim is made. A listed model is not proof a particular account can call it.

No ByKitsune account is required. You control provider order and deployment. See [routing](/en/features/smart-routing/) and [usage](/en/features/quota-tracking/) for known/unknown quota and price behavior; unknown cost is not free.
