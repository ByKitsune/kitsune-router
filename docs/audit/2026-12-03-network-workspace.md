# Network workspace relay review, December 3, 2026

> **Later source, December 28, 2026:** [Credential and proxy boundaries](2026-12-28-upstream-reconciliation.md#routing-and-retries).

> Review [managed relay policy](../OPERATIONS.md#network-workspace-and-managed-relays) before enabling a new destination. The configured relay must not silently fall back to direct traffic.

A managed relay carries HTTP between Kitsune and an operator-approved provider origin. A successful relay health check confirms that Kitsune reached the deployed handler and authenticated to it. The provider can still reject a credential, rate-limit a request or time out. An operator investigating a slow request needs the relay health result, the provider's HTTP status and the point at which the response stopped. [Kitsune relay handler](../../src/lib/network/managedRelayDeployment.js) · [Pool health check](../../src/app/api/proxy-pools/%5Bid%5D/test/route.js)

## Upstream source comparison

The table uses default-branch snapshots from December 3. Both similarly named projects are included because the requested “OmniRouter” could refer to either.

| Project | Finding relevant to Kitsune |
| --- | --- |
| 9Router | The Cloudflare template forwards the incoming request body and returns the upstream response stream directly. Its November release notes record a deployment failure when the HTTP client serialized Worker upload `FormData` incorrectly. The wire-level checks are that the uploaded module parses as multipart and that the client receives the first streaming bytes before the provider finishes. [Worker](https://github.com/decolua/9router/blob/5ae63d22847e07042e235b40e1d926b65e509013/src/app/api/proxy-pools/cloudflare-deploy/route.js#L19-L39) · [Release notes](https://github.com/decolua/9router/blob/5ae63d22847e07042e235b40e1d926b65e509013/CHANGELOG.md#L30) |
| CLIProxyAPI | The stream handler propagates caller cancellation while waiting for a first result. After it starts writing, a failing flush or a closed client request also cancels the upstream operation. These cover two distinct disconnects that a relay test must observe at the origin. [Waiting for headers](https://github.com/router-for-me/CLIProxyAPI/blob/2609fdf2c93df26c4178528166f14f9248c4f1b2/sdk/api/handlers/stream_forwarder.go#L179-L199) · [Failed flush](https://github.com/router-for-me/CLIProxyAPI/blob/2609fdf2c93df26c4178528166f14f9248c4f1b2/sdk/api/handlers/stream_forwarder.go#L292-L302) · [Client closure](https://github.com/router-for-me/CLIProxyAPI/blob/2609fdf2c93df26c4178528166f14f9248c4f1b2/sdk/api/handlers/stream_forwarder.go#L403-L411) |
| OmniRouter, Godde3s | Its Go reverse proxy flushes writes immediately on mounted bridge routes. Its health handler returns HTTP 200 with independent provider health and model counts. This distinction also applies to interpreting Kitsune's authenticated relay probe. [Streaming routes](https://github.com/Godde3s/omnirouter/blob/b4c4ba697bbdbcb9f5e034a8a15eec1e92b82354/internal/core/run.go#L169-L186) · [Health response](https://github.com/Godde3s/omnirouter/blob/b4c4ba697bbdbcb9f5e034a8a15eec1e92b82354/internal/core/run.go#L315-L330) |
| OmniRoute, cheaper-inference | Its direct, proxy and relay tests assert that canceling during backoff sends no further request. A separate transport test checks a multipart audio file byte-for-byte, including its MIME type, filename and repeated form fields. The fixtures cover cancellation and media fidelity without calling a provider. [Cancellation](https://github.com/cheaper-inference/OmniRoute/blob/dc531b2a2326f98b0d1a0ce57855494dc5142865/tests/unit/proxyfetch-retry-cancellation.test.ts#L35-L58) · [Multipart](https://github.com/cheaper-inference/OmniRoute/blob/dc531b2a2326f98b0d1a0ce57855494dc5142865/tests/unit/proxy-fetch-multipart-formdata.test.ts#L53-L86) |

## November and December issue evidence

| Report | Implication for the managed relay |
| --- | --- |
| CLIProxyAPI, November 25 and 30 | Two reports describe abandoned work after a disconnect. One concerns sending Gemini SSE data after the reader leaves. The other concerns a plugin waiting for initial headers. Kitsune's Web Streams implementation can exercise both timings with a local HTTP origin. [#8141](https://github.com/router-for-me/CLIProxyAPI/issues/8141) · [#8624](https://github.com/router-for-me/CLIProxyAPI/issues/8624) |
| CLIProxyAPI, November 27 | A disconnect can occur after an upstream has accepted a generation. Replaying that POST can duplicate charges or tool actions. Preserve the stream error and let the caller decide whether to start another generation. [#8568](https://github.com/router-for-me/CLIProxyAPI/issues/8568) |
| 9Router, December 2 | An operator reported long Claude SSE sessions with apparent success before a terminal event arrived. Distinguish a deadline waiting for response headers from inactivity between response chunks. A delivered HTTP 200 confirms only the response start. [#5936](https://github.com/decolua/9router/issues/5936) |

## Hosting constraints

| Host | Consequence for deployment and diagnosis |
| --- | --- |
| Cloudflare Workers | Returning the upstream readable body lets Workers stream without buffering the full response. For a compatibility date before November 17, 2026, the Worker needs `enable_request_signal` to receive client disconnects. The documented option permits an older pinned date to retain its other compatibility behavior. [Streams](https://developers.cloudflare.com/workers/runtime-apis/streams/) · [Request signal](https://developers.cloudflare.com/workers/runtime-apis/request/#properties) · [Limits](https://developers.cloudflare.com/workers/platform/limits/) |
| Deno Deploy | `Deno.serve` cancels the response body when the client disconnects. Deno 2.9 also documents a legacy signal that aborts on successful completion. The `no-legacy-abort` option gives disconnect-specific semantics. Deploy may evict an instance serving a long-running request. An interrupted stream can therefore occur after a successful health check. [HTTP server](https://docs.deno.com/runtime/fundamentals/http_server/) · [Signal migration](https://docs.deno.com/runtime/reference/deno_serve_legacy_abort/) · [Deploy runtime lifecycle](https://docs.deno.com/deploy/reference/runtime/) |
| Vercel Edge | The generated template selects the Edge runtime. Vercel documents 25 seconds to begin responding, up to 300 seconds of streaming and a 4.5 MB incoming request limit. These platform limits matter for slow time-to-first-byte calls and multipart image or audio uploads even when the gateway allows a larger payload. [Vercel Function limits](https://vercel.com/docs/functions/limitations) |

## Runtime verification

The original Workers template returned 502 for normal upstream requests under the locally installed workerd runtime. The revised template delivered SSE, uploads and the provider’s original 429 with `Retry-After`. For a 30,492-byte fixture compressed to 141 bytes, the previous Deno and Vercel handlers could return decoded bytes with the original compressed length. A real local HTTP origin verified GET, HEAD and a 20-byte range across workerd (2026-12-01), Deno 2.9.6 and Vercel EdgeVM 5.0.0. Both the body bytes and their representation headers were checked. [Relay regressions](../../tests/unit/managed-relay.test.js)

On Linux, the generated Deno relay and a synthetic provider ran on separate loopback HTTP listeners under Deno 2.9.8 with `--unstable-no-legacy-abort`. Aborting before provider headers arrived triggered the provider request's abort signal. Aborting after reading the first SSE event triggered cancellation of the provider's response stream. Both checks passed without runtime warnings. This measured cancellation propagation on the local runtime. Hosted startup time, external network latency and account-specific model availability require a deployed provider route. [Deno runtime version](https://github.com/denoland/deno/releases/tag/v2.9.8)

In local workerd 2026-12-01 with compatibility date 2026-11-17, a downstream TCP reset released the origin socket both before response headers and after the first SSE event. A TCP FIN alone while the origin remained silent left the socket open throughout a two-second observation in both cases. An idle connection can therefore remain active until the runtime detects a disconnect or the relay deadline expires. [Tested handler](https://github.com/ByKitsune/kitsune-router/blob/8a43e7d619654c2e5e7eb5728b38e86b33dbac37/src/lib/network/managedRelayDeployment.js)

### Concurrent SSE timing

The synthetic origin flushed one SSE event immediately and a second 75 ms later, then closed the body. On each route, eight warm-up requests preceded four waves of eight concurrent requests. The client timed the first complete SSE event and end-of-stream from the start of each fetch and checked every response body. Direct calls ran first. The relay used the generated handler and its normal authentication. [Benchmark script](../../scripts/benchmark-deno-relay.mjs)

| Local route | Completed | Errors | First event p50 / p95 | End-of-stream p50 / p95 |
| --- | ---: | ---: | ---: | ---: |
| Direct to synthetic origin | 32/32 | 0 | 3.65 / 5.34 ms | 80.09 / 84.81 ms |
| Through generated Deno relay | 32/32 | 0 | 4.50 / 8.97 ms | 80.48 / 84.41 ms |

A second run while repository checks were active also completed 32/32 on both routes. Direct p95 was 29.66 ms to the first frame and 150.90 ms to EOF. Relay p95 was 68.64 ms and 155.82 ms respectively. Both runs used HTTP on loopback, one Deno 2.9.8 process, Bun 1.4.5 for code generation and a shared Linux x86-64 container with a four-CPU quota. Its timings include local scheduler variation. WAN, TLS, cloud cold starts, long streams and production load fall outside the measurement.

Four further runs against the committed relay at `8a43e7d61` completed all 128 requests on each route. The relay's per-run p95 ranged from 7.10 to 42.46 ms for the first event and 81.96 to 199.79 ms for EOF. The direct route's per-run p95 ranged from 2.46 to 240.08 ms for the first event and 78.68 to 287.42 ms for EOF.

Run from the repository root with Bun and Deno on `PATH`.

```sh
deno run --unstable-no-legacy-abort --allow-run=bun --allow-net=127.0.0.1 scripts/benchmark-deno-relay.mjs
```
