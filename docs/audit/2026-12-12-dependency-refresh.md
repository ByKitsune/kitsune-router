# Dependency refresh on December 12, 2026 UTC

> **Later source, December 28, 2026:** [Current source verification](2026-12-28-upstream-reconciliation.md#verification).

> The later [Bun-only cutover](2026-12-13-pure-bun.md) affects how to run each check today. This dependency audit covers its recorded lockfiles, not subsequent source changes.

The review compared 75 direct dependency entries across the application, CLI, tests and GitBook with the official npm registry. Sixteen unique direct packages had stable updates. The application, test and documentation trees refreshed their compatible transitive packages and the CLI lock was verified at its existing resolution. All four manifests and lockfiles retain source version 1.1.2. [Application lock](../../package-lock.json) · [CLI lock](../../cli/package-lock.json) · [Test lock](../../tests/package-lock.json) · [GitBook lock](../../gitbook/package-lock.json)

| Scope | Updated packages |
| --- | --- |
| Framework and UI | Next.js and `@next/third-parties` 16.5.1, Lucide React 1.90.0, Radix Tooltip 1.4.4, React Flow 13.1.0, Material Symbols 0.51.0, Motion 15.0.2, PostCSS 8.5.35 |
| Security | JOSE 6.3.1 and minimatch 11.0.12, with compatible `brace-expansion` and `qs` override updates |
| Tooling | Playwright and `@playwright/test` 1.66.0, ESLint 10.17.0, Oxlint 1.97.0, Vite 8.4.2 and Wrangler 4.173.1 |

The Node LTS workflow pin is 24.24.0. Bun remains at 1.4.5. The GitBook allows the installed `workerd` version alongside its locked Wrangler. The CLI and source installation minimums remain documented in the installation guide. [Node checksums](https://nodejs.org/dist/v24.24.0/SHASUMS256.txt) · [Bun release](https://github.com/oven-sh/bun/releases/tag/bun-v1.4.5) · [GitHub Actions workflow](../../.github/workflows/ci.yml) · [Installation](../INSTALLATION.md)

All four frozen installs and dependency metadata checks passed. npm audit reported zero advisories in all four projects and npm verified their available registry signatures and provenance attestations. The audit covers the resolved npm trees at review time. [Local verification commands](../../tests/README.md)
