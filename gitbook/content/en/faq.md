# Frequently Asked Questions

## What is Kitsune Router?

A provider-neutral, local-first AI gateway and dashboard, maintained/sponsored by [ByKitsune](https://bykitsune.com). **Your models. Your routes.** It continues ZenRouter/9Router; requests go to your configured upstreams, not automatically to ByKitsune.

## Which 1.1.2 am I running?

The [GitHub release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2) and [npm registry package](https://www.npmjs.com/package/@bykitsune/router/v/1.1.2) are published. [Install and run the gateway](/en/getting-started/installation/) with Bun 1.4.4 or newer. `bun pm -g ls` shows global packages. For containers, [check the image digest](/en/deployment/cloud/) independently.

A JavaScript `master` checkout can also report 1.1.2. Use its commit ID to distinguish [later source changes](/en/changelog/) from the tagged release. Pulling source does not change the installed launcher or restart the service.

## Do I need a ByKitsune account or provider order?

No. Choose your own provider accounts and combo order. Each upstream's permissions, subscription, terms and regional restrictions still apply. [Gemini CLI and Antigravity OAuth](/en/providers/subscription/) are disabled by default because third-party use can result in suspension or a permanent ban.

## Is inference free or unlimited?

No. The software is MIT licensed; provider charges, hardware costs, quotas and availability are separate. Optional compression has workload-dependent effects. [Usage estimates](/en/features/quota-tracking/) are not invoices and unknown prices are not zero.

## Why can a listed route fail?

Discovery lists candidates, including saved combos. It cannot guarantee a working account, a supported request format or remaining quota. Check [account selection](/en/features/smart-routing/), the requested model kind and the provider's reset window. Hiding a row in Quota tracker does not stop routing.

A successful catalog check proves only that the account can read that catalog. On post-1.1.2 source, **Edit Connection → Test Model** can check one eligible saved account without falling back to another. It sends a real request and may cost money. A 403 alone does not establish a ban; reconnecting does not clear a confirmed provider restriction.

## Why did a 429 arrive without a retry time?

On current source, if every eligible account has a confirmed usage limit and the earliest reset is more than five minutes away, Chat, Responses and Messages return `x-should-retry: false` instead of `Retry-After`. Stop automatic retries and check the [quota windows](/en/features/quota-tracking/). Other 429s may lack a reliable reset altogether. A missing header never means “retry immediately.”

## What changes in clients?

The package is `@bykitsune/router`, executable `kitsune-router`, and new provider key **`kitsunerouter`**. New project environment settings use `KITSUNE_ROUTER_*` and extension headers `x-kitsune-router-*`. `/v1/*`, `/v1beta/*` and port 20128 remain stable. No old command/provider alias is required. See [integrations](/en/integration/other-tools/).

The publisher version shown in **CLI Tools** is for reference. It neither changes how the gateway identifies itself to a provider nor gives another client permission to use a restricted service.

## Will my data survive?

Stop the old gateway/helpers and back up the entire private directory first. Default migration verifies a consistent SQLite snapshot and copied state, preserves originals and refuses destination overwrite. Explicit `DATA_DIR` stays authoritative. Keep secrets, machine identity, auth keys and certificates; don't regenerate trusted roots or crypto salts for cosmetic names. [Migration guide](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md).

## Is there cloud sync or a hosted endpoint?

Legacy cloud sync is removed. Remote use means your own authenticated HTTPS service or a separately chosen upstream, not a bundled Kitsune cloud account. State is local but not all stored credentials are guaranteed encrypted at rest. [Operations](https://github.com/ByKitsune/kitsune-router/blob/master/docs/OPERATIONS.md).

## Do historical test counts verify this version?

No. Each audit or release note describes a particular source revision or artifact. Synthetic checks cannot establish a live account's permissions, billing or availability.
