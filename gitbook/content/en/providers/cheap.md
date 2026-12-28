# API-Key Providers and Cost Choices

The historical “cheap” category is a documentation grouping, not a routing priority or price guarantee. Choose supported providers or a compatible endpoint based on your workload, required capabilities and current contract.

## Official ByKitsune provider

The current source highlights ByKitsune as the primary official provider. To use it, select **Providers → Connect ByKitsune**, add a key from [the ByKitsune key dashboard](https://bykitsune.com/dashboard?tab=keys), then choose **Fetch Models**. The upstream base URL is `https://api.bykitsune.com/v1` with Bearer authentication. Select a listed `bykitsune/<model-id>` route in your client, using the gateway URL and a separate gateway key. The highlight does not affect routing order.

## Add an API connection

1. Obtain a provider key through that provider's official flow and confirm its terms/region.
2. Add the provider or compatible node with its documented base URL, protocol and a distinct model prefix. For a Chat or Responses node that requires SSE, **Force streaming upstream** lets a client still receive a single JSON response. This setting applies to every key on the node, not to embeddings.
3. Fetch the catalog for the intended connection. Check the exact ID and service kind: a chat entry cannot establish image or embedding support. On post-1.1.2 source, different keys do not share a live catalog. Check each key's actual access.
4. Issue a gateway key for clients and optionally add the route to a [combo](/en/features/combos/).

On post-1.1.2 source, **Test all custom connections (catalog only)** sends no model requests. An unavailable catalog or rate limit may leave a result inconclusive. To check a saved account directly, open **Edit Connection**, enter **Chat Model ID (optional)** where available and choose **Test Model**. It sends a real request on that eligible account, without switching to a sibling. This test and any explicitly selected inference fallback during node setup can consume quota or incur charges.

For a custom chat model on an OpenAI-compatible node, choose **Upstream API** before testing. Select **Chat Completions** or **Responses API** to use one endpoint. **Match Chat and Responses clients** sends each of those protocols to its native endpoint; other clients use the node default. Choose **Provider default** to remove the override. Save before testing.

**Vertex AI:** check the project, location and exact publisher model ID. Reviewed Claude routes use Messages and require an authorized Google OAuth grant, explicit authorized-user credentials or a service account, not a raw API key. Supported open models use publisher-qualified Chat IDs. Neither a model listing nor a project ID grants access. [Claude on Vertex AI](https://docs.cloud.google.com/gemini/platform/models/partner-models/claude/use-claude) · [Open models](https://docs.cloud.google.com/gemini/platform/maas/call-open-model-apis) · [Locations](https://docs.cloud.google.com/gemini/platform/resources/locations)

Never paste provider secrets into a public issue or commit them to config examples. Use an absolute private `DATA_DIR` and keep full backups. A key stored locally is not necessarily encrypted at rest.

## Compare costs honestly

Compare the same product, endpoint, date, context length, cache lifetime and delivered service tier. A speech rate per audio hour is not a text-token rate. A coding-plan allowance is not a public API tariff. Check the provider's bill against **Usage**; an unknown price is not zero.

Compression savings vary. Fallback can consume additional paid attempts. No fixed savings percentage or never-exceed-budget promise is made. ByKitsune is the maintainer/sponsor, not a required provider or purchase. See [usage](/en/features/quota-tracking/), [combos](/en/features/combos/) and [installation](/en/getting-started/installation/).
