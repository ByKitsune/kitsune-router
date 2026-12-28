# Publisher release review on December 12, 2026 UTC

> **Later source, December 28, 2026:** [Current client inventory scope](2026-12-28-upstream-reconciliation.md#operators-and-local-clients).

> For the actual request pins used on the wire, consult [clientVersions.js](../../open-sse/config/clientVersions.js), not a newer publisher version shown on the dashboard.

The review covered all 36 entries in the [publisher inventory](../../open-sse/config/clientReleases.json) and updated 28 version values. The table pairs each entry with its release channel. Git commit links identify the checked-out source or distribution tag. The inventory supplies reference versions for CLI Tools. Applications installed by the operator use their own releases and credentials.

Public API requests from the gateway identify Kitsune Router. Provider API versions, SDK versions, signed request fields and account eligibility follow their respective contracts. A newer editor or CLI release supplies evidence about that product's release. [Previous review](2026-12-06-client-release-inventory.md) · [Integration guide](../INTEGRATIONS.md)

| Product | Previous | Reviewed | Publisher evidence |
| --- | --- | --- | --- |
| `amp` | `0.0.1796544052-gbc7ca7` | `0.0.1797048047-g7d2a6d` | [Release](https://registry.npmjs.org/@sourcegraph%2famp/0.0.1797048047-g7d2a6d) |
| `antigravity-cli` | `1.5.25` | `1.5.29` | [Release](https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests/linux_amd64.json) |
| `antigravity-hub` | `2.38.0` | `2.40.0` | [Release](https://antigravity.google/releases?tab=hub&version=2.40.0) |
| `antigravity-ide` | `2.10.0` | `2.10.0` | [Release](https://antigravity.google/releases?tab=ide&version=2.10.0) |
| `claude` | `2.1.337` | `2.1.346` | [Release](https://github.com/anthropics/claude-code/releases/tag/v2.1.346) · [`893f3ddb7`](https://github.com/anthropics/claude-code/commit/893f3ddb7d81e4f69d56404760e73ce9845cf182) |
| `cline` | `3.0.76` | `3.0.76` | [Release](https://registry.npmjs.org/cline/3.0.76) |
| `codebuddy-cn` | `2.189.0` | `2.191.0` | [Release](https://registry.npmjs.org/@tencent-ai%2fcodebuddy-code/2.191.0) |
| `codebuddy-intl` | `5.0.0` | `5.0.0` | [Release](https://www.codebuddy.ai/docs/ide/release-notes/release-notes#_5-0-0) · Prior evidence retained after HTTP 503 |
| `codex` | `0.174.0` | `0.177.3` | [Release](https://github.com/openai/codex/releases/tag/rust-v0.177.3) · [`58a34cdec`](https://github.com/openai/codex/commit/58a34cdec07973026e933ce8ee6d436df11d22b9) |
| `commandcode` | `1.95.0` | `1.96.1` | [Release](https://registry.npmjs.org/command-code/1.96.1) |
| `continue` | `2.0.0` | `2.0.0` | [Release](https://github.com/continuedev/continue/releases/tag/v2.0.0-vscode) · [`03b05ef60`](https://github.com/continuedev/continue/commit/03b05ef60c378ff06f9e39ada2e22c95fe9ef6ad) |
| `copilot-chat` | `0.77.0` | `0.78.0` | [Release](https://github.com/microsoft/vscode/blob/c1c08d4bc39acf595a956a93846b9cd257d466af/extensions/copilot/package.json) · [`c1c08d4bc`](https://github.com/microsoft/vscode/commit/c1c08d4bc39acf595a956a93846b9cd257d466af) |
| `copilot-cli` | `1.0.121` | `1.0.125` | [Release](https://github.com/github/copilot-cli/releases/tag/v1.0.125) · [`10bd9d3b4`](https://github.com/github/copilot-cli/commit/10bd9d3b484fb6b27ebe403952f59c9510c288c2) |
| `cowork` | `18.35363.2` | `19.9903.1` | [Release](https://downloads.claude.ai/releases/darwin/universal/RELEASES.json) |
| `cursor` | `3.33.23` | `3.34.14` | [Release](https://cursor.com/api/download?platform=linux-x64&releaseTrack=stable) |
| `deepseek-tui` | `0.10.4` | `0.10.5` | [Release](https://github.com/codewhale-hq/Codewhale/releases/tag/v0.10.5) · [`fbfb04730`](https://github.com/codewhale-hq/Codewhale/commit/fbfb04730783a5ba2242b3307939c3cda58a951e) |
| `devin` | `3000.16.16` | `3000.17.16` | [Release](https://docs.devin.ai/cli/changelog/stable.md) |
| `droid` | `1.28.0` | `1.32.1` | [Release](https://docs.factory.com/changelog/release-notes.md) |
| `gemini-cli` | `0.72.0` | `0.73.0` | [Release](https://github.com/google-gemini/gemini-cli/releases/tag/v0.73.0) · [`749d4f228`](https://github.com/google-gemini/gemini-cli/commit/749d4f22852febf6f7e56cc5005ec052b6faffb2) |
| `grok-build` | `1.0.104` | `1.0.106` | [Release](https://x.ai/cli/stable) |
| `hermes` | `0.23.6` | `1.0.2` | [Release](https://github.com/NousResearch/hermes-agent/releases/tag/v1.0.2) · [`750c82d8c`](https://github.com/NousResearch/hermes-agent/commit/750c82d8c6ea29fe0d431cd71d4baef86692eb64) |
| `jcode` | `1.4.0` | `1.6.1` | [Release](https://github.com/1jehuang/jcode/releases/tag/v1.6.1) · [`7c3fedd4b`](https://github.com/1jehuang/jcode/commit/7c3fedd4b64497c70308a0b9739f6fb218a4b807) |
| `kilo` | `7.8.40` | `7.8.40` | [Release](https://github.com/Kilo-Org/kilocode/releases/tag/v7.8.40) · [`c0b44ac0b`](https://github.com/Kilo-Org/kilocode/commit/c0b44ac0b63b4c8354db3b36ac0ed19a552ccc56) |
| `kimchi` | `1.47.1` | `1.58.2` | [Release](https://github.com/getkimchi/kimchi/releases/tag/v1.58.2) · [`37f05ecd2`](https://github.com/getkimchi/kimchi/commit/37f05ecd2dac4b6f79282403cd51b4d04263d98e) |
| `kiro` | `1.6.42` | `1.7.25` | [Release](https://prod.download.desktop.kiro.dev/stable/metadata-linux-x64-stable.json) |
| `kiro-cli` | `3.8.2` | `3.10.2` | [Release](https://prod.download.cli.kiro.dev/stable/latest/manifest.json) |
| `openclaw` | `2026.12.3` | `2026.12.10` | [Release](https://github.com/openclaw/openclaw/releases/tag/v2026.12.10) · [`0f68edcae`](https://github.com/openclaw/openclaw/commit/0f68edcaed4adacaf1ce2df4d887bf603949b664) |
| `opencode` | `2.4.5` | `2.5.1` | [Release](https://github.com/anomalyco/opencode/releases/tag/v2.5.1) · [`d98c6c183`](https://github.com/anomalyco/opencode/commit/d98c6c183c72d0f9aa66108721b2a27c04936df2) |
| `opendesign` | `0.3.1` | `0.3.1` | [Release](https://github.com/manalkaff/opendesign/releases/tag/v0.3.1) · [`0b531ae39`](https://github.com/manalkaff/opendesign/commit/0b531ae390253146e1671e952862f207e8e9b9c1) |
| `qoder-cli` | `1.1.106` | `1.1.111` | [Release](https://registry.npmjs.org/@qoder-ai%2fqodercli/1.1.111) |
| `qwen` | `0.29.4` | `0.29.9` | [Release](https://registry.npmjs.org/@qwen-code%2fqwen-code/0.29.9) · [`ac1e0c8e2`](https://github.com/QwenLM/qwen-code/commit/ac1e0c8e26e91133d3c8bf8fa01ced7d8561c742) |
| `roo` | `3.54.0` | `3.54.0` | [Release](https://github.com/RooCodeInc/Roo-Code/releases/tag/v3.54.0) · [`27001b2b5`](https://github.com/RooCodeInc/Roo-Code/commit/27001b2b5aa47b65e8a6ba1914e0f4216be0ebb0) |
| `trae` | `3.6.24` | `3.6.24` | [Release](https://icube-normal.trae.ai/icube/api/v1/native/version/trae/latest) |
| `vscode` | `1.149.0` | `1.150.0` | [Release](https://update.code.visualstudio.com/api/update/linux-x64/stable/latest) · [`c1c08d4bc`](https://github.com/microsoft/vscode/commit/c1c08d4bc39acf595a956a93846b9cd257d466af) |
| `windsurf` | `3.16.16` | `3.17.16` | [Release](https://docs.devin.ai/desktop/changelog.md) |
| `zed` | `1.31.0` | `1.32.0` | [Release](https://github.com/zed-industries/zed/releases/tag/v1.32.0) · [`530491286`](https://github.com/zed-industries/zed/commit/53049128656d3c46bf910399794d78b2ae83c10e) |


## Compatibility review

- Codex 0.177.3 adds GPT‑6.3 Astra to its bundled picker. The model catalog records a minimum CLI version of 0.177.0 for that entry. [Codex release](https://github.com/openai/codex/releases/tag/rust-v0.177.3) · [Bundled model source](https://github.com/openai/codex/blob/rust-v0.177.3/codex-rs/models-manager/models.json)
- Claude Code 2.1.346 is the public GitHub release and the npm `latest` version. The publisher also offers a delayed npm `stable` channel at 2.1.332. Anthropic documents a gateway base URL, model discovery and separate configuration profiles. [npm channels](https://registry.npmjs.org/-/package/@anthropic-ai%2fclaude-code/dist-tags) · [Gateway guide](https://code.claude.com/docs/en/llm-gateway)
- Gemini CLI 0.73.0 keeps `google-auth-library` 10.9.0 and `@google/genai` 1.30.0 in its core manifest. The latest source also contains the ACP session close and Google Cloud project discovery fixes. [Core manifest](https://registry.npmjs.org/@google%2fgemini-cli-core/0.73.0) · [Gemini CLI release](https://github.com/google-gemini/gemini-cli/releases/tag/v0.73.0)
- VS Code 1.150.0 includes the December security updates. Its exact stable build bundles Copilot Chat 0.78.0. GitHub releases Copilot CLI separately. [VS Code notes](https://code.visualstudio.com/updates/v1_150) · [Bundled Copilot manifest](https://github.com/microsoft/vscode/blob/c1c08d4bc39acf595a956a93846b9cd257d466af/extensions/copilot/package.json)
- Google's Antigravity IDE download and release notes agreed on 2.10.0. The separate Linux CLI feed published 1.5.29. The Antigravity App release notes record 2.40.0. [Antigravity changelog](https://antigravity.google/docs/changelog.md)
- Grok Build 1.0.106 agreed across both publisher channels. The developer API and Grok Build use separate credentials and release channels. [Stable CLI](https://x.ai/cli/stable) · [Artifact publisher](https://storage.googleapis.com/grok-build-public-artifacts/cli/stable)
- The iFlow publisher still records the CLI shutdown on April 17, 2026. The archived npm package is 0.5.19. The release review does not treat a downloadable package as an active provider. [Publisher repository](https://github.com/iflow-ai/iflow-cli/tree/4642808afbc6580ac117d930f6c64ac0d84955c7) · [npm package](https://registry.npmjs.org/@iflow-ai%2fiflow-cli/0.5.19)

Release review used public feeds and Git history. Account access and authenticated upstream behavior require separate provider acceptance.
