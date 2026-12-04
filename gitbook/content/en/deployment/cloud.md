# VPS and Container Deployment

**Kitsune Router 1.1.1**. Check the release tag, the exact npm package and the versioned image before installation. [GitHub Release v1.1.1](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.1) · [@bykitsune/router@1.1.1](https://www.npmjs.com/package/@bykitsune/router/v/1.1.1) · [`ghcr.io/bykitsune/kitsune-router:1.1.1`](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/DOCKER.md)

Remote Kitsune Router is an **operator-managed** gateway, not an included hosted endpoint. Localhost always refers to the machine making the request. No ByKitsune account or provider ordering is required.

## Source service

Use Bun >=1.4.4, locked dependencies and the repository-root build workflow in [installation](/en/getting-started/installation/). Run the built application under your reviewed service manager with an absolute private `DATA_DIR`, stable secrets and a strong `INITIAL_PASSWORD`. Do not embed credentials into unit files committed to Git or sample images.

## Containers

The Compose example pins `ghcr.io/bykitsune/kitsune-router:1.1.1` for Linux amd64.

```yaml
services:
  kitsune-router:
    image: ghcr.io/bykitsune/kitsune-router:1.1.1
    platform: linux/amd64
    restart: unless-stopped
    ports:
      - "127.0.0.1:20128:20128"
    volumes:
      - ./data:/app/data
    environment:
      DATA_DIR: /app/data
      INITIAL_PASSWORD: ${INITIAL_PASSWORD:?Set a strong dashboard password}
```

Canonical GHCR is the release target; a Docker Hub mirror is optional and must be independently verified. Keep the existing volume at the effective `DATA_DIR` (`/app/data` by default, or your supported custom mount). A renamed/new empty volume is not a migration. Read [Docker](https://github.com/ByKitsune/kitsune-router/blob/master/DOCKER.md).

## HTTPS and trust

Use authenticated HTTPS, reviewed firewall/body limits, disabled SSE buffering and suitable bounded timeouts. A trusted loopback proxy must append the real peer to `X-Forwarded-For`, not forward client input verbatim. Never expose optional process-capable Headroom/MITM control services publicly. Use `https://router.example.com/v1` only as a placeholder for your deployment, not an advertised service.

Back up all stopped state, including keys and certificates. Explicit `DATA_DIR` stays in place; preserve secret values and existing trusted roots. [Migration](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) · [Operations](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md). No deployment, current scan or production verification is implied here.

## Managed provider relays

In the dashboard, open **Proxy pools → Deploy Relay** and choose a host. Leave **Additional HTTPS origins** empty to use the built-in provider catalog. Add up to 32 exact HTTPS origins for custom or regional endpoints, or select **Custom origins only** to restrict the relay to your list. To use automatic destinations with an older relay, deploy a new one, test it and assign it to the provider connection. [Relay configuration](https://github.com/ByKitsune/kitsune-router/blob/v1.1.1/docs/OPERATIONS.md#network-workspace-and-managed-relays)
