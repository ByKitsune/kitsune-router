# Dashboard design and review

Use this guide to review the JavaScript dashboard on `master`. Timed
connection pauses and request-ID links between Console log and Usage are
changes **after** the [published 1.1.2 release](https://github.com/ByKitsune/kitsune-router/releases/tag/v1.1.2).
Record the source commit, not just the version shown in the UI. See
[the changelog](../CHANGELOG.md) for release history.

## Shared visual language

- Use the semantic tokens in `src/app/globals.css` for backgrounds, surfaces,
  borders, text, focus, status and ember accents. Every state must work in light
  and dark themes; a surface color alone must not convey status.
- DM Sans is installed through `@fontsource-variable/dm-sans` and bundled with
  application and documentation assets. Build-time Google Fonts access is unnecessary. Keep system
  fallbacks for scripts outside the packaged font's coverage and retain monospaced
  code, endpoint and identifier text.
- Reuse `Card`, `Button`, `Input`, `Select`, `Toggle`, `Badge` and `Modal` rather
  than building a different control family for each page. Preserve existing
  accessible labels, validation descriptions, disabled and loading behavior.
- Shared tooltips use Radix UI for focus/keyboard behavior and viewport-aware
  placement. Keep an accessible name on the trigger: a tooltip is supplemental
  help, not a replacement for a control's label. Tooltip portals must remain
  visible inside a native dialog's top layer.
- Rounded surfaces and soft shadows establish hierarchy. Use stronger elevation
  and backdrop blur for transient overlays, not every nested panel. Text and
  controls still need adequate contrast over the underlying content.
- Use the official artwork documented in [BRAND.md](BRAND.md). Regenerate icons
  with `bun scripts/generate-brand-assets.mjs`; do not recreate the former
  product mark or replace provider-owned logos.

## Layout and navigation

The desktop shell groups the full navigation by task. Below the 1024px desktop
breakpoint, the dock links to **Gateway**, **Providers**, **Chat** and **Usage**.
**More** opens the complete navigation drawer. Reserve space for the dock and
device safe areas so the last field and action on a page remain reachable.

Keep page headings, filters and primary actions usable at narrow widths. Allow
toolbars to wrap, apply `min-width: 0` to flexible/grid children, and contain
wide tables or code in their own scrolling region. Avoid hiding important
columns or truncating an identifier without a way to inspect/copy its value.
The main page should not require horizontal scrolling.

The navigation drawer must support close, Escape, focus return and a transition
back to the desktop layout. Keep touch targets comfortable at small sizes and
provide an accessible name for every icon-only button. Account actions and
language selection must remain reachable when the full desktop header does not
fit.

## Language selection

Language controls use a language symbol, locale code and native language name.
Country flags are not language identifiers. The picker searches native and English
names and locale codes, ignoring diacritics; RTL labels retain their own text
direction. It uses a bottom sheet on mobile and a compact layout on short
landscape screens. ArrowDown moves from search into the choices; arrows and
Home/End navigate the choices, while native dialog Escape and focus return remain
available. Applying and failed selection states are visible, and a failed request
can be retried. Preserve locale normalization, the existing preference cookie
and runtime translation behavior without requiring a page reload.

Review long native-language labels and right-to-left scripts independently of
the page's surrounding language. A supported locale does not by itself prove
that every new UI sentence has a translated dictionary entry.

## Provider and account decisions

Place the reason and next action beside the affected connection. A color,
a successful credential check or a model's presence in the catalog cannot
tell the operator whether a request is allowed.

- In **Providers → Edit Connection**, **Pause routing until** takes a future
  time in the operator's local time zone. Show the scheduled end in local time.
  Pausing affects new selections; it does not cancel requests already sent.
  Clearing the field does not enable a disabled account or clear a model cooldown.
  Hiding a connection in **Quota tracker** changes that view, not routing.
- Codex and Claude Code have optional 5-hour and weekly usage caps. A blank
  field means no operator cap for that window, not unlimited provider quota.
  A capped connection is skipped when the limit is reached or the relevant
  usage cannot be verified.
- Keep **re-auth required** separate from **restricted**. For a revoked
  credential, direct the operator to sign in again or replace it. For a
  verified policy restriction, stop traffic and direct them to the provider
  or organization administrator. A 403 alone does not establish suspension.
  [Access decisions](OPERATIONS.md#provider-access-decisions)
- Antigravity and Gemini CLI OAuth are off by default. Keep the
  [suspension or permanent ban warning](audit/2026-12-22-js-router.md#google-oauth-risk)
  visible before sign-in, with a clear cancel action. Server opt-in applies
  to saved and new accounts for that profile; it is not provider permission.
  Do not confuse these profiles with Gemini API keys or Vertex AI.
- Clear a credential check result when its key, endpoint or transport changes.
  A late result must not mark a reopened editor valid. Distinguish **Check**
  from testing a model or selecting **Send** in Translator: those actions can
  submit billable input.

### Filtering and selecting connections

Check a list longer than one page. Search by name or plan, change the sort,
select a range with Shift and then narrow the filter. **Select page** applies
to the visible page, not every stored account. Compare the selected count
with the rows that will change before confirming a bulk action. Clearing a
selection should return keyboard focus to the range indicator. Check that
sorting does not silently change routing priority. If the editor reports a
conflict, reload the latest record instead of overwriting someone else's edit.

### Reviewing a translation without sending a request upstream

In [Translator](../tests/browser/translator-workbench.spec.mjs), load a
synthetic request and choose **Extract source → To OpenAI → Build target**.
Stop before **Send**. Load a complete synthetic JSON or SSE reply under
**Provider Response**, select its format and use **To OpenAI → To client**.
Compare the result with the [client endpoint](INTEGRATIONS.md): Responses
for Codex CLI, Messages for Claude Code, or Chat Completions for a Chat client.
For supported tools, check that parallel calls keep distinct IDs and their
own arguments. Never present a partial argument stream as a completed call.
A preview does not prove the account can run the model. Keep downloads private.

## Motion and live data

Use CSS entrances for initial page/section composition and Motion for dynamic
selection, drawer, dialog and notification feedback. Server-rendered content
must be visible without waiting for a JavaScript animation to initialize.
Avoid conditional server/client initial transforms that produce hydration
mismatches. CSS must honor `prefers-reduced-motion`; JavaScript and chart
animation should honor the same preference.

Usage numbers animate from their last displayed value when a measurement
changes. Request rows keep stable identities. An unrelated activity update must
not restart the chart animation or move a reader following an older log line.
When the selected period changes, keep the previous plot **with its original
period label** pending refresh. Abort obsolete reads and ignore late successes
and errors. Never present live activity as a selected period's totals.

### Reading a request

From **Console log**, follow a gateway request ID to **Usage → Request details**.
Test an exact, case-sensitive ID alongside another with the same prefix. Clear
**Only non-zero usage** to include early failures. Open **Detail**, compare
attempt, combo path, HTTP status and upstream request ID when present, then
use **View in console** to return. Keep the gateway ID distinct from the
provider's ID and the saved row ID.

Request details are optional diagnostic metadata, not a prompt transcript or
the usage ledger. Distinguish disabled recording, no matching rows, a failed
history read and a disconnected live stream. With `KITSUNE_ROUTER_REQUEST_TIMING=1`,
preparation and upstream-header times can appear separately from time to
first token and total duration. Missing timings are not `0ms`.
[Trace a failed request](OPERATIONS.md#trace-a-failed-request)

### Reading usage and cost

With **Select API key**, verify a used key and a never-used key separately.
Change the range while the previous query is still loading. The heading,
rows and totals must all refer to the new selection. Use gateway-local dates
for the inclusive range and never display a raw bearer key in a request URL.
See [per-key report semantics](OPERATIONS.md#per-key-usage-reports).

| Evidence | Display and review |
| --- | --- |
| Provider supplies only a total | Keep the total under **Partial usage**. Show `—` for unknown input or output. Do not guess the split, add cached tokens to inclusive input or label absent counts `0`. |
| Local estimate or inconsistent counters | Keep **Estimated tokens** or **Invalid usage** visible in the row and drawer. Preserve measured zero. Do not infer successful completion from a positive token count or an HTTP 200 stream. |
| Some requests lack prices | Keep gaps in the cost series. Label the **known subtotal** and number unpriced when available. A recorded `$0.00` differs from an unknown total. |
| Subscription or current-rate comparison | Keep Codex credits separate from USD. Recording Codex and Claude Code API equivalents is opt-in, not a bill. Changing the comparison must not reprice history. Require a fresh **Preview changes** before **Apply changes** when the update scope changes. |

## Development and validation

Start from a clean checkout with [isolated synthetic state](../tests/README.md#protect-local-state-and-credentials),
a separate home and an absolute, disposable `DATA_DIR`. Keep operator `.env`
files and provider credentials out of this environment. Do not run paid probes
to populate a screenshot. Use [source setup](INSTALLATION.md#source-checkout)
for a separate development server, not the test fixture's credentials.

Use Bun ≥1.4.4 from the repository root. [CI](../.github/workflows/ci.yml)
pins Bun 1.4.5 and uses Node 24.24.0 for the ESLint subprocess, not the gateway.
Run checks and the production build sequentially:

```bash
bun install --frozen-lockfile
bun install --cwd=tests --frozen-lockfile
bun run check:brand
bun run check:i18n
bun run lint -- --max-warnings=0
(umask 022; bun --no-env-file run test)
bun run test:compat
NEXT_DIST_DIR=.next-cli-build bun run build
```

The test subshell's `umask 022` allows permission fixtures to request their
documented 0644/0640 modes; it does not change private runtime-state requirements.
Reserve a separate build directory inside the checkout. A production build
clears its output directory, so do not share it with a running server.
[The browser fixture](../scripts/ui-test-build.mjs) refuses a standalone build
with embedded `.env` files. Supply the same `NEXT_DIST_DIR` to both commands.

```bash
# Install the matching Chromium if needed, then run against that build.
bun node_modules/playwright/cli.js install chromium
NEXT_DIST_DIR=.next-cli-build bun run test:ui
```

For an existing compatible Chromium, skip the install and set
`PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` to its absolute executable path.
[Playwright](../tests/browser/playwright.config.mjs) starts two dedicated
loopback servers on ports 20130 and 20131. [The helper](../scripts/ui-test-server.mjs)
gives each its own temporary state and synthetic credentials so database
imports cannot invalidate sessions in unrelated checks. It does not reuse
a signed-in dashboard. Keep reports, failure screenshots and traces under
`verification/ui-playwright/` private.

For browser review, exercise the production standalone server as well as the
development server. Verify the application health endpoint with a real database
read, then authenticate and visit the changed pages. Check:

- At [320×740, 390×844 and 768×1024](../tests/browser/navigation-shell.spec.mjs),
  check all five dock targets, 44×44px minimum, and reach the last form action
  without the dock covering it. Resize across 1024px with the drawer open.
  Also check short landscape, desktop, ultrawide and zoomed views.
- Light/dark modes, locally loaded fonts, reduced motion and normal motion.
- Drawer and menu keyboard behavior, focus return, language search/selection,
  wrapping toolbars and dialogs near the viewport edge.
- Long translated labels, model IDs, tool names and combo paths. Tab through
  dialogs and scrolled tables without losing focus, hiding the submit action
  or requiring a hover to read a warning.
- [Request tracing](../tests/browser/request-trace.spec.mjs),
  [missing and estimated counters](../tests/browser/request-details-accuracy.spec.mjs)
  and [price coverage](../tests/browser/usage-pricing-coverage.spec.mjs).
  Switch periods and tokens/costs during a delayed refresh. Check both empty
  and synthetic populated views, including disconnected live updates.
- Browser exceptions, hydration warnings, failed local requests and accidental
  whole-page horizontal overflow.

Record the source revision, browser, viewport, input method, fixtures and
observed results, including failures and untested states. Follow the
[screenshot guidance](../images/README.md). Screenshots alone do not verify
keyboard interaction or accessibility. Local checks do not establish CI
success, publication, live-provider availability or production deployment.

## Dashboard composition (November 11 refactor)

The desktop frame is a 264px task rail (80px in compact mode) beside a single content canvas, with a 64px
header and a 1440px maximum reading width. Mobile search may add a second header
row; pending navigation feedback stays at the actual header's bottom edge.
Shared cards use 14px corners, 16px mobile/20px desktop padding and quiet borders.
Reserve strong elevation for dialogs/drawers. Avoid nesting ornamental cards
around another page header, filter bar or metric card.

Use the shared `page-heading`, `page-title`, `page-description`, `page-actions`,
`workspace-toolbar`, `section-heading` and `metric-strip` composition classes.
Give main work (accounts, routes, configuration, charts/tables) priority over
promotional introductions and long explanations. Provider categories and
integration search/filter controls reduce the visible catalog; setup and
configuration actions remain available. Mobile provider introductions and the
official provider banner stay compact so real catalog entries reach the first
screen. Settings use an in-page section index and readable vertical sections,
not masonry. Analytics flows from metrics to chart/activity, breakdown, then
routing context. Preserve internal scrolling for genuine wide data/code.

`dashboard/loading.js` provides a shell-contained structural fallback inherited
by all child routes; provider, tool and media detail routes have dedicated
fallbacks. Do not blank or overlay the navigation while content loads. Shared
`PageLoading` stays inside its content region. Native dialog drawers provide
focus trapping, Escape, backdrop dismissal and invoker focus restoration. The
route error boundary shows a public retry state without exposing raw errors.

Route snapshots arrive in 220ms and depart in 120ms. Keep one live page tree;
never hold an outgoing form or subscription open to wait for an exit animation.
The non-native fallback animates only arrival. Router-owned `useLinkStatus`
provides delayed inline and header feedback on pending sidebar/mobile links;
there are no invented progress percentages or click-capture navigation timers.
Path changes manage the content scroll/focus; query/filter updates do not reset
focused fields. Preserve hash destinations and history scroll where available.
Reduced-motion users get immediate content and static pending/skeleton states.

Pricing now lives in the dashboard route group at the unchanged public URL
`/dashboard/settings/pricing`, so its shell and navigation are consistent with
the rest of the application. The existing pathname authentication guard remains
in force. This layout refactor does not change provider credential policies,
request routing, billing arithmetic or the meaning of unknown/zero usage.

## Shared navigation directory (November 11 follow-up)

Use [the shared navigation directory](../src/shared/components/navigation/dashboardNavigation.js)
for destination labels, groups, route matching and page context across the
sidebar, header, page finder and mobile dock. Secondary pages remain
discoverable; keep the Translator visibility flag
and existing supported media categories. The compact rail must preserve named
links and a keyboard-accessible media menu. Current destinations should be
revealed within the menu scrollport without changing content focus.

Mobile uses five stable destinations: Gateway, Providers, Chat, Usage and More.
Keep the dock in layout flow with safe-area padding and at least 44px targets.
The full menu has independent scrolling and persistent preferences/documentation.
Test short landscape screens as well as narrow portrait widths.

Find a page is available from the header/sidebar and Ctrl/Cmd+K. Its searchable
results are actual links, preserve modified clicks, use translated labels, and
respect IME composition. Preserve focus across Escape, drawer handoff and route
commits; avoid opening navigation over a credential or confirmation dialog.
The page finder and each page's controlled search serve distinct scopes.

## Translation hydration boundaries (November 12 follow-up)

Use `withRuntimeI18nPage` around rendered page exports and
`RuntimeI18nBoundary` inside independently hydrated Suspense regions. Boundaries
use public React hydration snapshots and `display: contents` so layout and
server-rendered children retain their roles. The runtime may fetch dictionaries
early, but activates translation only after parsing and all pending SSR regions
finish hydrating. Client-only mounts are ready immediately. Preserve this gate
when adding a page or a new SSR Suspense region; translating pending server text
can cause React #418 and subtree regeneration. Never hide that race with warning
suppression, timers or disabled SSR.
