# Upstream follow-up on December 8, 2026 WIB

> For ongoing provider, tool and streaming changes, see [the December 22 transport study](2026-12-22-upstream-transport.md) and [the new regression inventory](2026-12-28-upstream-reconciliation.md).

This review started from Kitsune `bb9f245d`. It sampled priority issues filed from December 6 onward and retrieved earlier linked fixes where they described the same failure. The upstream default refs identify the code inspected. GitHub reports can concern a different provider product, endpoint or distribution.

| Repository | Reviewed default ref |
| --- | --- |
| 9Router | [`master` at `1f3117cd`](https://github.com/decolua/9router/tree/1f3117cd4102fa576654301a7d7f7b207361492b) |
| CLIProxyAPI | [`main` at `4b6f627d`](https://github.com/router-for-me/CLIProxyAPI/tree/4b6f627dd4bd86c76248fd5f3e1fbbc01545bdc2) |
| OmniRoute | [`release/v3.8.56` at `1955c297`](https://github.com/cheaper-inference/OmniRoute/tree/1955c297ac8629547a983bbc2bd5d71dd63c36a8) |

## Provider routing

- Codex recognizes structured `usage_limit_reached` and Subscription Sharing quota errors with reset timing on HTTP and SSE paths. Sharing limits now apply to the credential across models. A valid upstream `Retry-After` is preserved, and an accepted Responses stream or an unclassified in-band error cannot replay inference through the router. Generic HTTP 5xx handling still follows the existing retry policy. [CLIProxyAPI #8929](https://github.com/router-for-me/CLIProxyAPI/issues/8929) · [CLIProxyAPI PR #8930](https://github.com/router-for-me/CLIProxyAPI/pull/8930) · [Codex and Images review](2026-12-08-codex-and-images.md)
- Claude recognizes an explicit provider account hold, stops refreshing and routing on that credential, and stores a redacted status. The exact OAuth `403 Request not allowed` ends the current request and briefly cools down the connection. Refresh grants that are explicitly expired, revoked or reused require a fresh sign-in. [CLIProxyAPI #8797](https://github.com/router-for-me/CLIProxyAPI/issues/8797) · [OmniRoute #12859](https://github.com/cheaper-inference/OmniRoute/issues/12859) · [Claude OAuth review](2026-12-08-claude-access-policy.md)
- The Gemini SDK-facing list and detail routes now use shared generation-model metadata. They publish input and output ceilings independently when supported by the local catalog. Gemini Speech recognizes snake-case usage, releases its caller on cancellation, and updates account health after successful completion. A generic permission denial ends routing for that request, while a structured Google quota response follows the quota path. [CLIProxyAPI #8917](https://github.com/router-for-me/CLIProxyAPI/issues/8917) · [Google model service](https://github.com/googleapis/googleapis/blob/e25193c64e10c926977329187caca0d61ec4ee39/google/ai/generativelanguage/v1beta/model_service.proto) · [Gemini SDK regression](../../tests/unit/gemini-native-endpoint.test.js)
- Antigravity now recognizes a typed policy denial inside HTTP 200 JSON and SSE in addition to HTTP 403. It stops processing, preserves measured usage and ends the request without another attempt or a connection-health mutation. A plain model `NOT_FOUND` keeps zero cooldown. [CLIProxyAPI #8922](https://github.com/router-for-me/CLIProxyAPI/issues/8922) · [Google protocol review](2026-12-07-google-public-protocol.md)
- The connection selector uses a shared timestamp and per-account cooldown decision to determine both eligibility and the aggregate unavailable response. A lock or quota reset expiring mid-selection used to drop its reason and surface a generic no-credentials response. The regression tests cover a temporary Codex lock and an Antigravity quota reset at this boundary. [OmniRoute #22385](https://github.com/cheaper-inference/OmniRoute/issues/22385)

## Kiro accounting and typed model selection

- The Kiro executor keeps valid input, output and cache counts across partial `metricsEvent` snapshots. Later measurements can update a count, and an all-zero trailer preserves earlier usage. Missing input stays unknown when the provider supplies only measured output. The existing context-based estimate still serves requests without measured token counts. Regressions cover EventStream, tool-only turns and the gateway's SSE-to-JSON path. [9Router #6001](https://github.com/decolua/9router/issues/6001) · [Kiro regression](../../tests/unit/kiro-usage-and-tool-integrity.test.js)
- A typed picker now retains model kinds from operator declarations and discovered account catalogs. It filters by kind before deduplicating routes. An image combo can choose a registered or discovered image model when a chat row or alias shares its ID. The browser fixture checks the saved route. [9Router #6013](https://github.com/decolua/9router/issues/6013) · [Browser regression](../../tests/browser/model-picker-catalog.spec.mjs)
- Legacy Codex Images SSE now validates the completed image with the shared raster decoder and gives the stream a 120-second read deadline. Usage received before failure remains recorded. The OpenAI API-key generation path was checked against the official Images response types. Its supported local interface serves complete images in JSON or binary form. [9Router #5905](https://github.com/decolua/9router/issues/5905) · [Codex and Images review](2026-12-08-codex-and-images.md)
- The preceding source already addresses Kiro API-key catalog binding, Headroom dashboard link rewriting and shared models.dev refresh across server bundles. [9Router #6000](https://github.com/decolua/9router/issues/6000) · [9Router #6012](https://github.com/decolua/9router/issues/6012) · [OmniRoute #22427](https://github.com/cheaper-inference/OmniRoute/issues/22427) · [1.1.2 technical changelog](../CHANGELOG_v1.1.2.md)

## SSE parsing

The incremental parser reuses the first completed data line and allocates a line array for multiline events. Existing output framing and stream accounting remain covered. On a matched 588,728-byte trace with 4,097 events, 31 paired 64 KiB parser runs measured a median change from 2.68 to 1.82 ms on Node and from 3.82 to 3.08 ms on Bun. Full passthrough sent identical output and accounted for usage identically, with a median of 44.00 ms before and 43.07 ms after in a paired Node run. Results for byte-fragmented input were mixed. OmniRoute's Windows stall report has an unconfirmed cause, so these measurements characterize the local parser and passthrough workload. [OmniRoute #22389](https://github.com/cheaper-inference/OmniRoute/issues/22389) · [Parser regression](../../tests/unit/sse-incremental-parser.test.js)

## Verified Token Saver sources

The stable publisher releases were RTK `1.3.0`, Caveman `5.1.0`, Ponytail `5.3.3`, Headroom `0.45.0` and PXPIPE `0.18.4`. Kitsune adapted the relevant RTK output filters and Caveman and Ponytail prompt rules. Managed Headroom already matched the published proxy package and image digest, and managed PXPIPE now pins the verified npm distribution. [Release and source reconciliation](2026-12-07-token-saver-upstream.md)

## Evidence limits

Provider routing and account access changes were exercised with synthetic HTTP and SSE responses. An account hold remains an access decision made by the provider. The December 8 npm advisory checks found zero reported vulnerabilities across the app, CLI, test and GitBook lockfiles. The local parser measurements cover the specified inputs and runtimes. Deployment-specific end-to-end latency and Windows event-loop behavior require their own measurements.

The CLIProxyAPI Claude request-performance report describes repeated scans of a Go JSON document. The Kitsune parser benchmark above measured a separate SSE response workload. OmniRoute's CJK estimator report measures a different request-processing stage. [CLIProxyAPI #8933](https://github.com/router-for-me/CLIProxyAPI/issues/8933) · [OmniRoute #22348](https://github.com/cheaper-inference/OmniRoute/issues/22348)
