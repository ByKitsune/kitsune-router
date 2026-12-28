# VPS and Container Deployment

Remote Kitsune Router is an **operator-managed** gateway, not an included hosted endpoint. A tunnel exposes the same gateway; it doesn't synchronize accounts or SQLite state. Localhost refers to the machine making the request. No ByKitsune account or provider ordering is required.

## Source service

Use Bun 1.4.4 or newer and the locked [source build](/en/getting-started/installation/). Run the standalone server under a service manager with `HOSTNAME=127.0.0.1` behind a local reverse proxy. Supply an absolute private `DATA_DIR`, stable secrets and a strong `INITIAL_PASSWORD` outside the checkout. Rebuild and restart to pick up source changes; updating `master` alone does not deploy them.

## Containers

The [1.1.2 GitHub release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) and [npm package](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) do not establish that a matching GHCR image is available to you. Check the tag, platform and digest with your registry access:

```bash
docker buildx imagetools inspect ghcr.io/bykitsune/kitsune-router:1.1.2
```

If you cannot verify the image and provenance, stop or use a reviewed source build. For a verified Linux amd64 image, set `KITSUNE_ROUTER_IMAGE_DIGEST` to its full `sha256:…` digest and supply the password privately. This Compose example publishes only to the host's loopback interface:

```yaml
services:
  kitsune-router:
    image: "ghcr.io/bykitsune/kitsune-router@${KITSUNE_ROUTER_IMAGE_DIGEST:?Set the verified image digest}"
    platform: linux/amd64
    restart: unless-stopped
    stop_grace_period: 20s
    ports:
      - "127.0.0.1:20128:20128"
    volumes:
      - ./data:/app/data
    environment:
      DATA_DIR: /app/data
      INITIAL_PASSWORD: ${INITIAL_PASSWORD:?Set a strong dashboard password}
```

For an upgrade, stop all writers and back up the full private volume and matching secrets **before** the first new start. Replace `./data` with the existing mount and keep it at the effective `DATA_DIR` (`/app/data` by default). A new empty volume is not a migration. Allow space for the schema 8 rollback snapshot. Keep the container stop window at least five seconds longer than the gateway shutdown deadline so requests and usage can drain. [Docker guide](https://github.com/ByKitsune/kitsune-router/blob/master/DOCKER.md) · [Migration](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md)

## HTTPS and trust

Use authenticated HTTPS, reviewed firewall/body limits, disabled SSE buffering and suitable bounded timeouts. A trusted loopback proxy must append the real peer to `X-Forwarded-For`, not forward client input verbatim. Never expose optional process-capable Headroom/MITM control services publicly. Use `https://router.example.com/v1` only as a placeholder for your deployment, not an advertised service.

On **post-1.1.2 source**, distinguish an idle connection from a slow answer. `KITSUNE_ROUTER_HTTP_KEEP_ALIVE_MS` covers idle time between client requests. `KITSUNE_ROUTER_STREAM_HEADERS_TIMEOUT_MS` and `KITSUNE_ROUTER_MINIMAX_CODE_HEADERS_TIMEOUT_MS` govern the wait for upstream headers, not an active stream. `KITSUNE_ROUTER_MAX_CONNECTING_PER_ORIGIN` limits simultaneous new connections, not generation length. Check the [environment reference](https://github.com/ByKitsune/kitsune-router/blob/master/.env.example) before changing proxy timeouts.

For concurrent uploads, the standalone server on that branch also supports `KITSUNE_ROUTER_HTTP_MAX_IN_FLIGHT_BODY_BYTES` (off by default). It counts incoming bytes plus decompression space until the response ends, including time spent streaming. When the budget is full, new uploads can receive **503** with `Retry-After: 1`. This is separate from a single request's size limit and does not cap process memory.

Keep the proxy's `Content-Encoding` consistent with the body it forwards. For supported JSON routes, send uncompressed data or one layer of `gzip`, `x-gzip` or `zstd` (up to an 8 MiB window). Stacked or unsupported encodings return **415**.

## Managed provider relays

In the dashboard, open **Proxy pools → Deploy Relay** and choose a host. Leave **Additional HTTPS origins** empty to use the built-in provider catalog. Add up to 32 exact HTTPS origins for custom or regional endpoints, or select **Custom origins only** to restrict the relay to your list. To use automatic destinations with an older relay, deploy a new one, test it and assign it to the provider connection. [Relay configuration](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md#network-workspace-and-managed-relays)
