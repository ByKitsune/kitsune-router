# December 12 registered model discovery

> **Later source, December 28, 2026:** [Current route discovery](2026-12-28-upstream-reconciliation.md#models-and-availability).

> The [December 22 discovery measurements](2026-12-22-catalog-performance.md) predate account-scoped refresh corrections. See [current catalog guidance](../OPERATIONS.md#health-and-model-discovery) for verification.

This review compares the built-in routes at `a717fcb2` with the December 12 models.dev observation and public publisher catalogs. The comparison uses a route's literal upstream model ID within the mapped product. Account-issued catalogs and operator-defined aliases can supply additional IDs. [Pinned models.dev observation](2026-12-12-modelsdev-refresh.md) · [Catalog product mapping](../../open-sse/providers/catalogProviders.js)

| Measure | Before | After |
| --- | --- | --- |
| Provider definitions | 123 | 123 |
| Top-level model rows | 2,823 | 2,873 |
| Top-level Chat rows | 2,589 | 2,638 |
| Top-level rows with exact models.dev product and wire-ID matches | 1,813 | 1,860 |
| Registry definitions with a mapped product in this snapshot | 49 | 49 |

The 49 definitions map to 47 distinct models.dev products. The complete capture includes 330 products and 10,094 model records. The resulting runtime export contains 3,001 rows, including native media and service selectors and providers without static IDs. It exposes 2,739 distinct IDs in the empty-configuration discovery projection. The generated capability reference records 1,836 rows under its separate inclusion rules. [Runtime inventory exporter](../../scripts/export-model-inventory.mjs) · [Generated capability reference](../../open-sse/providers/metadata/modelsDevCapabilities.js)

## Publisher-verified additions

The gateway rows require both an exact product-and-model match in the pinned observation and a publisher listing compatible with the gateway's existing Chat route. These rows supply offline defaults. A complete authenticated account response can omit them.

| Product | Catalog records reviewed | New built-in rows | Publisher evidence |
| --- | ---: | ---: | --- |
| OpenRouter | 466 | 14 | Chat Completions endpoint and text output are explicit per row. [OpenRouter catalog](https://openrouter.ai/api/v1/models) |
| Kilo Gateway | 465 | 18 | The published gateway Chat rows include distinct Astra and Muse IDs and exact TEE aliases. [Kilo catalog](https://api.kilo.ai/api/gateway/models) |
| Vercel AI Gateway | 530 | 3 | Language rows give exact text output and distinct Astra Standard and Fast model IDs. [Vercel catalog](https://ai-gateway.vercel.sh/v1/models) |
| Venice | 139 | 1 | The text-catalog version of Astra uses `openai-gpt-63-astra`. [Venice text catalog](https://api.venice.ai/api/v1/models?type=text) |
| OpenCode Zen and Free | 119 total, 85 Chat | 6 | Four paid Zen routes and two OpenCode-client Free routes. [Console endpoint table](https://opencode.ai/v2/docs/console/models/) · [Zen discovery](https://opencode.ai/zen/v1/models) |
| OpenCode Go | 38 total, 32 Chat | 2 | DeepSeek V4.1 Flash Fast uses Chat Completions. Muse Ember 1.1 Free uses Responses and has published geographic and session requirements. [Go model and session guide](https://opencode.ai/v2/docs/console/go/) · [Go discovery](https://opencode.ai/zen/go/v1/models) |
| Gemini Developer API | Model card | 1 | `gemini-nano-banana-3` uses `generateContent`. The router exposes its existing single-prompt generation flow. [Gemini model card](https://ai.google.dev/gemini-api/docs/models/gemini-nano-banana-3) |
| Perplexity Agent | Agent model table | 1 | `openai/gpt-6.3-astra` belongs to this product's Responses endpoint. The publisher documents Auto, Default, and Priority as usable tiers for this model. [Perplexity Agent models](https://docs.perplexity.ai/docs/agent-api/models.md) |
| Nebius Token Factory | Serverless migration table | 3 | The publisher names GLM-5.3 Flash, Nemotron 3.5 Super VL, and Nemotron 3.5 Lightning as replacements on Serverless. [Nebius migration notice](https://docs.tokenfactory.nebius.com/model-deprecations-december-2026.md) |
| NVIDIA NIM | Hosted model card | 1 | The hosted Chat example uses `nvidia/cosmos3-nano-reasoner`. This fills an existing May release gap. [NVIDIA Build](https://build.nvidia.com/nvidia/cosmos3-nano-reasoner) |

OpenCode reports a speech record alongside Chat, decision, image, realtime, video, embedding, and transcription records. The Chat importer skips recognized non-Chat types and still rejects malformed Chat entries. Four previously listed Zen records and two Go records retain their exact wire spellings and previous catalog provenance. A missing listing alone is insufficient evidence for a shutdown. [OpenCode snapshots](../../open-sse/providers/metadata/opencodeCatalogData.js)

## Limits of public verification

- Secondary references and direct public listings cover only their stated products. Seventy-four built-in provider definitions lack a matching models.dev product in the pinned snapshot. The review leaves unmatched model variants, account-only catalogs and local installations unverified.
- The review leaves Kilo Fable Fast without a static seed pending product-specific access evidence. It excludes the Vercel Llama Guard classifier, OpenRouter batch-only variants, and gateway image outputs on the Chat lane. Cloudflare Clef and Ollama's comparable typed decision records require their own adapter. OpenCode speech and Gemini Live require separate audio or realtime transports.
- Gemini's new model supports additional editing controls and media on its native API. The router's current adapter handles text-prompt generation. The registration leaves native masks, layer decomposition, video input and advanced image configuration outside its advertised scope.
- OpenCode Free requires eligible OpenCode clients. Go availability also depends on plan, session support and model restrictions. The review verified route construction with synthetic fixtures. It made no live inference requests and did not test methods that require an authenticated account.

Publisher dates remain product-specific. Nebius's December 21 removals apply to Serverless. The Venice catalog names December 23 retirements for two DeepSeek Flash variants and a Nemotron model. Perplexity Agent names January 22 for its Opus 4.5 and Sonnet 4.5 routes. Gemini's December 15 Argon change routes the legacy ID to Carbon. [Nebius notice](https://docs.tokenfactory.nebius.com/model-deprecations-december-2026.md) · [Venice catalog](https://api.venice.ai/api/v1/models?type=text) · [Perplexity model table](https://docs.perplexity.ai/docs/agent-api/models.md) · [Gemini deprecations](https://ai.google.dev/gemini-api/docs/deprecations)
