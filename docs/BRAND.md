# Kitsune Router brand

**Kitsune Router — Your models. Your routes.** A provider-neutral, self-hosted
AI gateway maintained and sponsored by [ByKitsune](https://bykitsune.com/).
The owner approved the product and organization names.

Use [the public identity module](../branding/identity.mjs) for UI labels and
links to the [canonical repository](https://github.com/ByKitsune/kitsune-router).
It ships in client bundles. Never place a secret, private account identifier or
runtime option there. In setup copy, distinguish the package `@bykitsune/router`,
the command `kitsune-router` and the client provider identifier `kitsunerouter`.

Keep route names, upstream model IDs and public product labels separate in
examples. A compatible account may use a local prefix while the provider
still expects a namespaced model ID. Choosing a different endpoint does not
change the publisher, grant account access or authorize a client identity.
Use the [integration guide](INTEGRATIONS.md) for client-specific names.

## Relationship to ByKitsune

The existing ByKitsune source was reviewed at `/root/ByKitsuneV2`. Its established
ink (`#30241d`), paper (`#fffefa`), ember (`#a63f23`), and geometric sans-serif
typography form the shared family. Kitsune Router now uses the official
ByKitsune character artwork for its logo and application icons. ByKitsune is
acknowledged as maintainer, sponsor and the official provider highlighted in
the provider library. This highlight links to optional ByKitsune services.
It does not connect an account or give that provider routing priority.
No ByKitsune account is required. Operators choose their providers, credentials
and fallback order.

## Visual language

- The official ByKitsune character is the only current app/logo artwork; do not
  reintroduce the former custom routing-fox vector.
- Warm neutral surfaces, ember actions, readable dark-mode counterparts. Use
  semantic surface, border, text and status tokens so every view supports both
  themes; see [the UI design guide](UI-DESIGN.md).
- Rounded cards and controls use restrained elevation. Blur separates transient
  navigation and dialogs from their backdrop without reducing content contrast.
- Language controls identify languages with names and locale codes rather than
  treating a national flag as a language. Mobile navigation respects safe areas
  and remains reachable without covering page actions.
- Locally packaged DM Sans with system fallbacks; code uses the existing monospace.
  Font loading must not depend on a Google Fonts request during builds.
- Motion should clarify a selection, update or navigation change. Avoid ambient
  movement; honor reduced-motion preferences in CSS and JavaScript. Initial
  server-rendered content must stay readable when animation is unavailable.
- A visible focus outline, comfortable targets, honest empty/loading/error
  states, semantic headings, and reduced-motion support are required.
- No fake customer counts, invented performance charts or unsupported savings.
  Keep **Local demo** visible on the [route demonstration](../src/app/landing/components/FlowAnimation.js).
  Changing its first provider or simulating fallback sends no inference request.

The earlier landing-page stage used a geometric fox-ear motif. That historical
layout direction does not authorize keeping its old product mark in active app
icons. Current application artwork follows the owner's request to use the
ByKitsune site identity consistently.

## Product language

- Say what is local. Configuration and usage live on the operator's installation;
  routing to a remote provider sends it request data. Avoid “nothing leaves your
  device.” A hosted provider link is not the user's local gateway address.
- Use provider names to identify integrations, not to imply endorsement or
  access. Keep the [Google OAuth warning](audit/2026-12-22-js-router.md#google-oauth-risk)
  beside the sign-in decision: third-party use of Antigravity or Gemini CLI OAuth
  can lead to suspension or a permanent ban. Neither branding nor operator opt-in
  changes the provider's terms.
- In charts and captions, distinguish **Partial usage** from **Estimated tokens**
  and a **known subtotal** from a complete cost. Retain these labels on narrow
  screens. Do not describe missing counters as zero or estimates as billed amounts.

## Assets and attribution

- `public/brand/bykitsune-favicon.png` is the canonical, unmodified official
  192px artwork copied from `/root/ByKitsuneV2/public/favicon-192x192.png` in the
  preceding brand work. Its provenance was already recorded in this repository.
- During that work, the cloud egress proxy denied a request to
  `https://bykitsune.com/` (HTTP 403). The exports reuse the retained artwork,
  not a newly downloaded or independently refreshed website logo.
- `public/icons/logo.svg`, `public/icons/icon-192.svg`, `icon-512.svg`, and
  `public/favicon.svg` are self-contained SVG containers of that official PNG.
  Their stable paths preserve existing application/launcher references. They
  contain no geometry from the former custom product mark.
- With [locked dependencies installed](INSTALLATION.md#source-checkout), run
  `bun scripts/generate-brand-assets.mjs` at the repository root to reproduce
  these containers plus PWA, Apple, tray, browser ICO and social-card exports.
  It also synchronizes the static documentation site's logo and social images.
  Most larger exports retain the 192px raster source's resolution; they are not
  represented as newly drawn vector artwork. The retained official 512px source
  is used for the separate Android maskable icon.
- `public/brand/bykitsune-favicon-512.png`, `bykitsune-favicon.ico` and
  `bykitsune-wordmark.webp` remain unmodified original site assets. Use the
  wordmark on a light backing so it remains legible in dark mode.
- `public/brand/social-card.svg` and its PNG derivative use the same official
  character alongside the product name and provider-neutral tagline.
- `images/kitsune-router.png` shows a packaged 1.0.0 candidate with synthetic
  data. Follow the [screenshot inventory](../images/README.md) for captions
  and new captures. Regenerating assets does not update screenshots.
- Existing provider marks belong to their respective publishers and are not
  redrawn or relabeled as Kitsune Router assets.
- Preserve the [upstream MIT copyright and notice](../LICENSE). Product sponsorship
  does not replace historical authorship or turn this project into a corporation.

## Previous rendered review

The earlier desktop/tablet/mobile inspector on the rebuilt candidate reported zero
blocking findings, including the loaded Plus Jakarta Sans face. Its three
remaining advisory warnings are intentional: the warm-paper palette is the
approved ByKitsune family palette, and this software page demonstrates real UI
controls/fragments instead of unrelated stock photography or decorative video.
These choices do not substitute for responsive, keyboard and reduced-motion
verification. The [rebranding ledger](REBRANDING.md) records the original scope.

That review predates the dashboard redesign, DM Sans and artwork replacement.
For a new visual or accessibility claim, identify the build, viewports, input
methods and states actually checked. See [dashboard validation](UI-DESIGN.md#development-and-validation).
