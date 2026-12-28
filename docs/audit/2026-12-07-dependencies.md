# Dependency review on December 7, 2026 WIB

> **Later source, December 28, 2026:** [Runtime and dependency validation](2026-12-28-upstream-reconciliation.md#verification).

> Use [the December 12 dependency analysis](2026-12-12-dependency-refresh.md) for the next snapshot and [the current runner matrix](../../tests/README.md#install-and-run) for reproduction.

The review compared the application, CLI, test and GitBook manifests with their four lockfiles, npm's stable distribution tags and maintainer release notes. The CLI's five direct packages and the test suite's three direct packages matched their latest stable releases. The application updated seven declarations and GitBook updated the two it shares. Bun reads the npm lockfile in each scope during its frozen install. [Application](../../package.json) · [CLI](../../cli/package.json) · [Tests](../../tests/package.json) · [GitBook](../../gitbook/package.json)

## Application and documentation

| Dependency | Update | Compatibility review |
| --- | --- | --- |
| Undici | 8.14.0 → 8.14.1 | The maintainers list 13 security fixes. This patch corrects target TLS option propagation, bounds held HTTP/2 retries and improves stream and cache cleanup. Existing request, proxy, dispatcher and multipart imports resolved. The package retains Node 22.19 as its minimum. [Release](https://github.com/nodejs/undici/releases/tag/v8.14.1) |
| Motion | 14.14.0 → 15.0.1 | Release 15 loads layout and drag support on demand, uses `inert` on exiting content and changes some SVG updates to styles. Kitsune uses layout, exit and reduced-motion APIs for its menus, modals and usage view. Release 15.0.1 fixes the initial drag event in Reorder. [Changelog at the published build](https://github.com/motiondivision/motion/blob/00dc9a024f3793fdd8f1d7b377cf61d0fd274db4/CHANGELOG.md) |
| JOSE | 6.2.19 → 6.3.0 | The new release adds raw key imports and SHA-3 JWK thumbprints. Existing session signing, OIDC verification and Vertex service-account signing use their existing exports. [Release](https://github.com/panva/jose/releases/tag/v6.3.0) |
| Radix Tooltip | 1.4.1 → 1.4.2 | The package and its corresponding primitives now ship explicit relative import extensions. Existing tooltip usage still resolves with React 19.3.1. [Release commit](https://github.com/radix-ui/primitives/commit/60ef4c67f5cf8d25ee370bf9f177767c8cb039e4) |
| Lucide React, DM Sans and Material Symbols | 1.88.0, 5.3.1, 0.50.0 | Lucide and Material Symbols add icons. DM Sans is a Fontsource package refresh. Application and GitBook use the same Lucide and DM Sans versions. [Lucide](https://github.com/lucide-icons/lucide/releases/tag/1.88.0) · [Fontsource](https://github.com/fontsource/font-files/commit/1f02f40c9d94de8f8317f18aa682423e7f1e0074) · [Material Symbols](https://github.com/marella/material-symbols/compare/v0.49.0...v0.50.0) |

The resolver patch bounds more lookup caches and fixes async callback and file-system cache behavior. The lockfiles also refresh Tapable, browser compatibility data and Flatted within their consumers' supported ranges. The Flatted 3.6 releases fix the Go and Rust implementations and report no JavaScript runtime changes. The Vitest subtree contains Tinyexec 1.5.0. The Tailwind WASI fallback embeds its own copy of the N-API WASM runtime. The pinned SWC, Sharp and Rolldown optional packages match their native packages in the lockfiles. [Enhanced Resolve](https://github.com/webpack/enhanced-resolve/releases/tag/v5.27.2) · [Tapable](https://github.com/webpack/tapable/releases/tag/v2.3.6) · [Flatted](https://github.com/WebReflection/flatted/releases/tag/v3.6.1) · [Tinyexec](https://www.npmjs.com/package/tinyexec/v/1.5.0)

## Runtime and verification

Bun 1.4.5 remains the latest stable release and its embedded SQLite reports 3.54.1. The deployed Bun container uses this driver. Node 24.23.0 remains current within the Node 24 LTS lane used for compatibility and workflows. The checked GitHub action pins match their publisher releases. [Bun release](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.5) · [Node release list](https://nodejs.org/dist/index.json) · [Container](../../Dockerfile) · [CI](../../.github/workflows/ci.yml)

The npm registry audit returned zero results for all four scopes both before and after the refresh. The Undici publisher independently documented its fixes for the version change. The four lockfile tree checks passed. A frozen Bun installation of the application, GitBook and tests passed. Thirteen focused test files passed all 190 cases on both Bun 1.4.5 and Node 24.23.0, including the transport pool, proxy forwarding, OIDC, OAuth redirects, dependency checks and standalone assets. GitBook passed all 22 tests. The Bun production build generated 141 pages and the standalone app passed all 57 Chromium tests, including route animations, reduced motion, modal focus, provider configuration and usage.
