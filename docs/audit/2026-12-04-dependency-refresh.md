# Dependency review for Kitsune Router 1.1.0

> **Later source, December 28, 2026:** [Current dependency checks](2026-12-28-upstream-reconciliation.md#verification).

> The [December 12 dependency record](2026-12-12-dependency-refresh.md) describes a later tree. Check all installed workspaces using [the current dependency checks](../../tests/README.md#install-and-run).

On December 4, 2026 (WIB) we compared the four project manifests and their npm lockfiles with the public npm registry's stable `latest` tags. The counts below include development and optional dependencies. Each package can use its own compatible transitive major versions. The npm lockfiles record the exact dependency graphs that Bun installs.

| Project | Direct declarations after refresh | Changes |
| --- | ---: | --- |
| Application | 52 | Next.js and `@next/third-parties` 16.4.6 → 16.5.0, Lucide React 1.86.0 → 1.87.0. DOMPurify 3.5.1 became a direct dependency to replace Monaco's embedded sanitizer. |
| CLI | 5 | All direct versions were current. The optional tray integration continues to use `systray2` 2.1.4. |
| Tests | 3 | All direct versions were current. The refreshed Vitest graph includes Tinybench 6.2.5 and Tinyexec 1.4.0. |
| GitBook | 14 | Next.js and Lucide match the application versions. The lockfile also refreshes the Markdown renderer, resolver, image, browser-data and type packages. |

React, React DOM and React Is stay on stable 19.3.1. Undici stays on 8.14.0, Vitest on 5.1.2 and Playwright on 1.65.2. Linux production uses Bun's built-in SQLite. The optional Node driver `better-sqlite3` 13.2.0 and the separately enabled SQL.js fallback 1.17.0 were already current. [Application](../../package.json) · [CLI](../../cli/package.json) · [Tests](../../tests/package.json) · [GitBook](../../gitbook/package.json)

## API and artifact checks

| Component | What changed and what we verified |
| --- | --- |
| Next.js 16.5 and Google Analytics | The release revises standalone tracing, bootstrap, stream-time revalidation and Webpack compatibility. It introduces the optional safe image optimizer. Kitsune builds a standalone server with Webpack, supplies its existing unoptimized image setting and imports `GoogleAnalytics` from `@next/third-parties/google`. The export resolves with React 19.3.1. We checked the Next modules used by the fetch wrapper, test transpiler, webpack tests and launcher. [Next release](https://github.com/vercel/next.js/releases/tag/v16.5.0) · [Build configuration](../../next.config.mjs) |
| Lucide | The release adds icons, revises paths and merges the square-split aliases. All 46 named icon imports used in the application resolved in the installed React package. No icon migration was necessary. [Lucide release](https://github.com/lucide-icons/lucide/releases/tag/1.87.0) |
| Monaco and DOMPurify | Monaco 0.58.0's ESM editor imports its own bundled copy of DOMPurify 3.4.17. Updating the 3.4.18 npm override alone would leave the browser editor on the older code. Both Webpack and Turbopack now resolve Monaco's exact relative import to the application's DOMPurify 3.5.1. This release tightens handling of DOM inputs and hooks. The TypeScript return types for DOM fragments include `null`. The application uses Monaco's existing editor API. A regression exercises Webpack's actual resolution from the installed Monaco consumer. A Chromium fixture also rendered formatted text through Monaco's real DOM-fragment API using version 3.5.1 under both bundlers. [DOMPurify 3.5.0](https://github.com/cure53/DOMPurify/releases/tag/3.5.0) · [3.5.1](https://github.com/cure53/DOMPurify/releases/tag/3.5.1) · [Resolver test](../../tests/unit/monaco-version-contract.test.js) |
| ASN.1 and X.509 | The ASN.1 schema family moved from 3.0.0 to 3.1.0 and ASN1.js moved from 4.0.0 to 4.1.0. Upstream fixes integer precision and tagging in X.509 attribute certificates. The application still uses the public `@peculiar/x509` 3.1 API. [Schema changes](https://github.com/PeculiarVentures/asn1-schema/compare/879a6eef4eba45ebb5e98a0fafe6c2792acd34f2...c2f96d6cdb0bab737e497d0a6329f1ec06988d41) · [ASN1.js changes](https://github.com/PeculiarVentures/ASN1.js/compare/029442f6ce2b1e6b80b7ac796c3e0793fbd96bb5...e581e0afe90d03c50c47ccc0f20a1dadf4d647b5) |
| Babel, SWC and lint | Babel 7.29.17 includes parser, generator and runtime-helper fixes. SWC helpers 0.5.24 updates its ESM/CJS helpers. We compared the published SWC package files because the releases lacked npm `gitHead` values. The ESLint dependency refresh also includes regexpp's faster duplicate-group validation and Flatted's parsing and reviver fixes. [Babel changelog](https://github.com/babel/babel/blob/v7.29.17/CHANGELOG.md) · [SWC helper package](https://www.npmjs.com/package/@swc/helpers/v/0.5.24) · [regexpp change](https://github.com/eslint-community/regexpp/pull/223) · [Flatted changes](https://github.com/WebReflection/flatted/compare/e6f5ca700c4ca8104a6a83472c8219e267bd5e84...0a03c2dd734cf92ae19ead2f5151778437c17ca1) |
| UI state and build tooling | Recharts' Redux Toolkit dependency advanced to 2.16.0 and Immer to 11.2.14. Enhanced Resolve 5.27.1 includes path-resolution fixes. We retained upstream dependency ranges when resolving browser compatibility data and TypeScript declarations. [Redux Toolkit](https://github.com/reduxjs/redux-toolkit/compare/ec4a1a1028e39fc001001a4e4c04de426a7cbc3f...78e9a12f1176e2eace65731f76f9ef7168e881cb) · [Immer](https://github.com/immerjs/immer/compare/16589b9c437a28433ceaf4072d5ab125287cd46a...b80ac34777bbab332d0aa3ded8dc81dc246c1eb9) · [Enhanced Resolve](https://github.com/webpack/enhanced-resolve/releases/tag/v5.27.1) |
| GitBook and test helpers | Sharp 0.35.6/libvips 1.3.5 updates image handling. The docs lockfile refresh also includes CSS processing, source maps and HTML entity emission. Tinybench fixes cleanup after a failed iteration and Tinyexec updates Windows command argument handling. The docs build exported all 109 static pages and all 20 documentation tests passed under Bun and Node. [Sharp](https://github.com/lovell/sharp/releases/tag/v0.35.6) · [Source Map JS](https://github.com/7rulnik/source-map-js/releases/tag/v1.3.0) · [stringify-entities](https://github.com/wooorm/stringify-entities/releases/tag/4.0.5) · [Tinybench](https://github.com/tinylibs/tinybench/releases/tag/v6.2.5) · [Tinyexec](https://github.com/tinylibs/tinyexec/releases/tag/1.4.0) |

The application passed a frozen installation on Bun 1.4.5. Both the lockfile-only and installed npm dependency-tree checks completed successfully on Linux/glibc. The application registry audit reported zero advisories at the time of the check. The `brace-expansion` overrides keep the supported 1.x and 5.x lines. The `cross-spawn` override stays within 7.x for callers that request that major.

## Release and container dependencies

CI now verifies with Node 24.23.0 on the existing Node 24 LTS line. Bun 1.4.5 was stable at release preparation. Recovery now uses that version too. The Dockerfile frontend moved to 1.29.0. The frontend and Bun Alpine base image use registry digests. [Node release](https://github.com/nodejs/node/releases/tag/v24.23.0) · [Bun release](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.5) · [Dockerfile frontend](https://github.com/moby/buildkit/releases/tag/dockerfile/1.29.0)

The workflow action update retains the existing majors. We checked each workflow input against its tagged action definition.

| Workflow capability | Publisher releases |
| --- | --- |
| Checkout and tools | [checkout v7.0.1](https://github.com/actions/checkout/releases/tag/v7.0.1) · [setup-node v7.2.0](https://github.com/actions/setup-node/releases/tag/v7.2.0) · [setup-bun v2.2.0](https://github.com/oven-sh/setup-bun/releases/tag/v2.2.0) |
| Build and publish OCI images | [setup-buildx v4.4.1](https://github.com/docker/setup-buildx-action/releases/tag/v4.4.1) · [login v4.8.0](https://github.com/docker/login-action/releases/tag/v4.8.0) · [build-push v7.4.0](https://github.com/docker/build-push-action/releases/tag/v7.4.0) · [metadata v6.2.0](https://github.com/docker/metadata-action/releases/tag/v6.2.0) |
| Artifacts and GitHub Release | [upload-artifact v7.0.2](https://github.com/actions/upload-artifact/releases/tag/v7.0.2) · [action-gh-release v3.0.5](https://github.com/softprops/action-gh-release/releases/tag/v3.0.5) |
