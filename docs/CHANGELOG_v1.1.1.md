# Technical changes in Kitsune Router 1.1.1

> **Later source, December 28, 2026:** [Current relay and admission policy](audit/2026-12-28-upstream-reconciliation.md#verification).

> [1.1.0 relay deployments](CHANGELOG_v1.1.0.md#routing-and-dependencies) keep their original destinations. The [1.1.1 rollout steps](../releases/RELEASE_NOTES_v1.1.1.md#upgrade-a-relay) move connections to a new worker. If one model still fails after a successful proxy test, distinguish [provider restrictions](OPERATIONS.md#provider-access-decisions) from a relay rejection before retrying.

## Managed relay destinations

The gateway derives its catalog from the public HTTPS origins used by its built-in provider integrations. A provider may use separate hosts for inference, OAuth refresh, model discovery and usage. In **Provider catalog (automatic)** mode, the gateway signs each catalog request for a specific method, origin and path with a 60-second expiration. Cloudflare, Deno and Vercel workers verify it with their deployment's public key. A catalog update takes effect when the gateway is upgraded.

Operators can add up to 32 exact origins for tenant-specific domains or regional endpoints. **Custom origins only** limits the deployment to its explicit list. Both modes reject redirects. Cursor's native HTTP/2 agent and Ollama Local embeddings require other transports. [Supported routes and examples](OPERATIONS.md#network-workspace-and-managed-relays)

## Diagnostics and existing pools

Kitsune identifies a managed relay's authentication or destination rejection and reports it as a proxy configuration error. A matching HTTP status alone cannot establish the source of a denial. Provider entitlement errors, including Codex's account-specific unsupported-model message, keep their own status. Console and request logs, MITM diagnostics and public provider metadata redact private relay descriptors and signing credentials. Administrative backups retain the credentials needed to restore a pool.

Existing pools and 1.1.0 workers keep their original routing policy. To adopt automatic routing, create a new deployment and move the provider assignments after verifying both the relay and the provider connection. [Operator guide](OPERATIONS.md#network-workspace-and-managed-relays) · [Release notes](../releases/RELEASE_NOTES_v1.1.1.md)
