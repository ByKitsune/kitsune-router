# Kitsune Router artwork and screenshots

## Historical captures

These images document earlier interfaces. None is evidence of the published
1.1.2 dashboard or of later changes on `master`.

- [kitsune-router.png](kitsune-router.png) is a real screenshot of the packaged 1.0.0 candidate's
  dashboard, using a disposable local installation with synthetic data. It is
  not a production account or a claim that 1.0.0 has been published.
- [archive/zenrouter-dashboard-pre-1.0.png](archive/zenrouter-dashboard-pre-1.0.png) is a historical ZenRouter screenshot,
  preserved unchanged. Do not use it to illustrate the
  current interface.
- [fusion-combo-ui.png](fusion-combo-ui.png) is a historical Fusion reference.
  For current instructions, take a separate capture rather than overwriting
  or relabeling the original.

## Capturing the current dashboard

1. Use [isolated synthetic state](../tests/README.md#protect-local-state-and-credentials)
   and a disposable browser profile. Do not import production state, connect
   a real account or send a paid model request for a screenshot.
2. Record the exact package and version **or** source commit, page, viewport,
   theme and locale in the caption or accompanying review. Label fixtures as
   synthetic. A version number alone cannot distinguish `master` from the tag.
3. For a narrow view, keep the action, status and warning in frame. A paused
   connection must show its end time; a partial usage example must retain any
   reported total, unknown fields and the **known subtotal** label if shown. Do not crop a
   restriction or pricing caveat out of a walkthrough.
4. Inspect the entire image, including the address bar, for account names,
   keys, sign-in codes, signed URLs, request IDs, prompts and tool data. Retake
   any sensitive capture with safe fixtures. Describe the relevant action or
   result in alt text. Check [responsive and keyboard behavior](../docs/UI-DESIGN.md#development-and-validation)
   separately; a still image cannot establish it.

For a connection-list example, show the active filters, page range and selected
count together so **Select page** cannot be mistaken for a global operation.
For a per-key report, show the chosen date range and a synthetic key label.
Keep any **Partial usage** warning in the same frame as the totals. For the
Translator, use an offline preview and distinguish it from a paid **Send**.

## Artwork sources

The [official ByKitsune PNG](../public/brand/bykitsune-favicon.png) is the
source for the logo, icons and social card. The separate
[512px PNG](../public/brand/bykitsune-favicon-512.png) supplies the Android
maskable icon. The SVGs in [public/icons](../public/icons/) embed raster
artwork; they are not original vector drawings.

With locked dependencies installed, run `bun scripts/generate-brand-assets.mjs`
from the repository root. [The generator](../scripts/generate-brand-assets.mjs)
writes the app, tray, favicon and [social-card exports](../public/brand/)
and synchronizes documentation assets. It does not capture the dashboard.
See [brand provenance and attribution](../docs/BRAND.md#assets-and-attribution).
