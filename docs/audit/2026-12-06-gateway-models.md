# Gateway model discovery and retirements

> **Later source, December 28, 2026:** [Per-model upstream APIs](2026-12-28-upstream-reconciliation.md#models-and-availability).

> Compare with [the later discovery review](2026-12-12-registered-model-discovery.md) and [retirement enforcement](2026-12-12-model-retirement-enforcement.md) before treating a missing model as discontinued.

The December 6 captures establish 1,236 chat registrations by matching each publisher's model ID and service type with its exact models.dev product. Kitsune already held 82 of those registrations. Another 1,154 now work in the offline catalog. The provider checks establish API product membership. Access by a particular account or deployment still depends on its credentials, region and plan. [Source URLs, retrieval times and SHA-256 digests](data/2026-12-06-gateway-catalog-sources.json)

| Product | Matched chat records | Added to Kitsune | With a publisher retirement date |
| --- | ---: | ---: | ---: |
| Chutes | 29 | 11 | 0 |
| Kilo Gateway | 431 | 411 | 10 |
| Morph | 6 | 2 | 0 |
| Ollama Cloud | 26 | 1 | 0 |
| OpenRouter | 342 | 342 | 10 |
| Venice | 127 | 114 | 7 |
| Vercel AI Gateway | 275 | 273 | 0 |

The runtime keeps the existing registry declarations and their ordering. A successful live fetch replaces the offline additions for that account, including when it returns an empty list. Curated entries cover service kinds absent from a general chat catalog. Saved models and operator declarations keep their literal routing IDs. [Static catalog](../../open-sse/providers/metadata/gatewayChatCatalog.js) · [Public discovery](../../src/app/api/v1/models/route.js)

OpenRouter's response contained 464 IDs, including 90 with only the batch endpoint. The interactive picker and live chat list skip those 90. Vercel's 531 records included 328 language models and separate evaluation, realtime, extraction and media services. Venice published 138 text models and explicit removal dates on seven rows. The router uses those native type and retirement fields during discovery. [OpenRouter](https://openrouter.ai/api/v1/models) · [Vercel](https://ai-gateway.vercel.sh/v1/models) · [Venice](https://api.venice.ai/api/v1/models?type=text)

The generated fallback admits text models documented for the implemented service. OpenRouter and Kilo use text-only output for offline chat seeds, Morph excludes batch variants and checks readiness, and Ollama requires the completion capability. Other service kinds retain their existing adapter-specific discovery. To verify a saved capture, place the original response files together using the keys in the manifest as filenames with a `.json` suffix and run the command below. The generator validates every source digest before comparing the output. [Generator](../../scripts/generate-gateway-chat-catalog.mjs)

```sh
bun scripts/generate-gateway-chat-catalog.mjs /path/to/captures docs/audit/data/2026-12-06-gateway-catalog-sources.json --check
```

## OpenCode

OpenCode published 83 chat models under Zen and 32 under Go. Zen added `tinsel-alpha-free` and `subq-savant-1.4-free`. Go also added `subq-savant-1.4-free`. All three product records specify the OpenAI Responses format. The free executor now selects the publisher's Responses endpoint for the two free Zen models and forwards the output limit as `max_output_tokens`. The current rates on previously listed Zen models match the previous capture. [Zen catalog](https://opencode.ai/zen/v1/models) · [Go catalog](https://opencode.ai/zen/go/v1/models) · [Normalized captures](../../open-sse/providers/metadata/opencodeCatalogData.js)

## Qoder

Qoder removed the Performance tier, Qwen3.7 variants, GLM-5.2, MiniMax-M2.7 and MiniMax-M3 from its client in October. Their Service Account retirement date is December 11, 2026. Qwen4-Max-Preview retired on November 21. Kitsune suppresses these model names in discovery and retains the historical keys used in saved routes. Qoder can assign a current model to a previously used opaque key. When authenticated discovery supplies that updated name, the picker can show the current model. The published schedules do not identify an alternative wire key or transfer the preview discount. [Client and Service Account schedule](https://docs.qoder.com/release-notes/model-retirement-notice.md) · [Qwen4-Max-Preview retirement](https://docs.qoder.com/release-notes/qwen4-max-preview-retirement.md)
