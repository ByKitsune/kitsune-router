# API-Key Providers and Cost Choices

The historical “cheap” category is a documentation grouping, not a routing priority or price guarantee. Choose supported providers or a compatible endpoint based on your workload, required capabilities and current contract.

## Official ByKitsune provider

The current source highlights ByKitsune as the primary official provider. To use it, select **Providers → Connect ByKitsune**, add a key from [the ByKitsune key dashboard](https://bykitsune.com/dashboard?tab=keys), then choose **Fetch Models**. The upstream base URL is `https://api.bykitsune.com/v1` with Bearer authentication. Select a listed `bykitsune/<model-id>` route in your client, using the gateway URL and a separate gateway key. The highlight does not affect routing order.

## Add an API connection

1. Obtain a provider key through that provider's official flow and confirm its terms/region.
2. Add the provider or compatible node with its documented base URL, protocol and a distinct model prefix. For a Chat or Responses node that requires SSE, **Force streaming upstream** lets a client still receive a single JSON response. This setting applies to every key on the node, not to embeddings.
3. Fetch the catalog for the intended connection. Check the exact ID and service kind: a chat entry cannot establish image or embedding support. On post-1.1.2 source, different keys do not share a live catalog. Check each key's actual access.
4. Issue a gateway key for clients and optionally add the route to a [combo](/en/features/combos/).

A connection check is not an inference test. Current source avoids paid fallback generations when checking credentials. An unavailable catalog or rate limit may leave the result inconclusive. A separate model test can consume quota or incur charges.

Never paste provider secrets into a public issue or commit them to config examples. Use an absolute private `DATA_DIR` and keep full backups. A key stored locally is not necessarily encrypted at rest.

## Compare costs honestly

Compare the same product, endpoint, date, context length, cache lifetime and delivered service tier. A speech rate per audio hour is not a text-token rate. A coding-plan allowance is not a public API tariff. Check the provider's bill against **Usage**; an unknown price is not zero.

Compression savings vary. Fallback can consume additional paid attempts. No fixed savings percentage or never-exceed-budget promise is made. ByKitsune is the maintainer/sponsor, not a required provider or purchase. See [usage](/en/features/quota-tracking/), [combos](/en/features/combos/) and [installation](/en/getting-started/installation/).
