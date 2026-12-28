// See gateway/research/releases.md and clientReleases.json for the updated
// publisher inventory. These transport identifiers require independent wire
// evidence. Do not substitute publisher versions for a tested protocol.
// Provider-scoped client versions and wire identities for gateway compatibility.
// App release, bundled SDK, API version and signed wire protocol are separate
// facts: a newer app does not establish a new SDK, API header or entitlement.
// Verified updates and retained/blocked pins are documented in:
// docs/audit/37-client-compatibility-completion-2026-11-12.md
// docs/audit/data/client-refresh-20261112-*.json
// docs/audit/2026-12-06-client-release-inventory.md compares these account
// profiles with the publisher releases recorded in clientReleases.json.
// docs/audit/2026-12-13-client-wire-refresh.md records the latest alignment.
// Publisher release/tag and integrity-checked artifact evidence must back each
// changed pin. Keep OAuth, model discovery, validation and execution aligned.
// Host/runtime metadata describes the executing gateway where upstream derives
// it dynamically; do not invent captured hardware, commits or account flags.

import { platform, arch, release } from "os";
import { BRAND } from "../../branding/identity.mjs";
import { CLAUDE_FEATURE_BETAS } from "./claudeBetaCapabilities.js";
import appPackage from "../../package.json" with { type: "json" };

// The product and version of the code making a direct public API request.
export const KITSUNE_API_USER_AGENT = `${BRAND.binary}/${appPackage.version}`;
export const PUBLIC_API_ORIGINS = Object.freeze({
  openai: "https://api.openai.com",
  anthropic: "https://api.anthropic.com",
  gemini: "https://generativelanguage.googleapis.com",
  xai: "https://api.x.ai",
});

// Only the built-in OpenAI API-key media adapters use this identity.
export function openAIKeyMediaHeaders(provider, credentials, url) {
  if (provider === "openai" && credentials?.apiKey && URL.parse(url)?.origin === PUBLIC_API_ORIGINS.openai) {
    return { "User-Agent": KITSUNE_API_USER_AGENT };
  }
  return {};
}

// ─── Claude Code (claude-cli) ──────────────────────────────────────────
// The December 13 review verified the native 2.1.346 artifact (npm
// @anthropic-ai/claude-code-linux-x64@2.1.346, registry SHA-512 integrity)
// and its wire capture. This account transport profile and its bundled SDK
// have separate versions; 2.1.346 is the npm `latest`/`next` channel
// (publisher `stable` dist-tag is 2.1.332), matching the previous pin policy.
export const CLAUDE_CODE_VERSION = "2.1.346";
export const CLAUDE_CLI_USER_AGENT = `claude-cli/${CLAUDE_CODE_VERSION} (external, sdk-cli)`;
export const CLAUDE_OAUTH_BETA_FLAG = "oauth-2025-04-20";

// Anthropic-Beta flag set — Anthropic adds/removes flags per release. We
// pass the full set; the heavy-agent flags (advanced-tool-use, effort) are
// gated to opus/sonnet via selectAnthropicBeta() in shared.js.
//
// Every flag here must be one Anthropic accepts for ANY enrolled account.
// Flags that are gated per-organization (the client only sends them once the
// server hands it an entitlement) must NOT be listed: the upstream answers the
// whole request with
//   400 Unexpected value(s) `timing-2026-09-09` for the `anthropic-beta` header
// `timing-2026-09-09` is exactly such a flag — it is the client's internal
// per-turn timing telemetry beta and carries no routing behavior for a gateway.
// Optional defaults can self-heal when rejected. Explicit caller capabilities
// and body-dependent flags retain the original rejection instead of retrying
// a different protocol. No flag here establishes account entitlement.
export const CLAUDE_BETA_FLAGS_BASE = [
  "claude-code-20250219",
  CLAUDE_OAUTH_BETA_FLAG,
  "interleaved-thinking-2025-05-14",
  "context-management-2025-06-27",
  "prompt-caching-scope-2026-01-05",
  "structured-outputs-2025-12-15",
  "fast-mode-2026-02-01",
  "redact-thinking-2026-02-12",
  "tool-search-tool-2025-10-19",
  CLAUDE_FEATURE_BETAS.safeguards,
  "inline-tools-2026-09-15",
];
export const CLAUDE_BETA_FLAGS_HEAVY_AGENT = [
  "advanced-tool-use-2025-11-20",
  "effort-2025-11-24",
];
// 2.1.346 wire captures also show conditional flags (thinking-token-count-
// 2026-05-13, per-turn-control-2026-07-01, mid-conversation-tool-changes-
// 2026-07-01, extended-cache-ttl-2025-04-11, afk-mode-2026-01-31). They are
// emitted per model/auth/permission mode, so universal acceptance for every
// enrolled account is unverified; per the doctrine above they are NOT added
// to the always-sent set without entitlement evidence.

// SDK 0.128.0 reverified in the SHA-512 integrity-checked native 2.1.346 bundle
// (wire capture: X-Stainless-Package-Version is unchanged across
// 2.1.322/2.1.332/2.1.346; do not track the public @anthropic-ai/sdk latest).
// Its Stainless source reports the executing process.version, independently of
// the app release. Report this gateway's runtime rather than an invented host pin.
export const CLAUDE_STAINLESS = {
  helperMethod: "stream",
  retryCount: "0",
  runtimeVersion: process.version || "unknown",
  packageVersion: "0.128.0",
  runtime: "node",
  timeout: "600",
};

// ─── OpenAI Codex ──────────────────────────────────────────────────────
// 0.177.4 (official stable rust-v0.177.4). Two surfaces:
//   - codex_cli_rs/<v>  → User-Agent header on /responses, /chat, /v1/chat
//   - ?client_version=  → query param on /backend-api/codex/models (gating)
// The backend gates catalog entitlement on this version: gpt-6.3-astra
// carries minimal_client_version 0.177.0 in the official catalog, so pins
// below that are rejected as model_not_in_accessible_catalog even for
// entitled (e.g. Pro) ChatGPT accounts. Verified live 2026-12-13: the same
// minimal request succeeds with 0.177.4 and 400s with 0.170.0.
export const CODEX_CLI_VERSION = "0.177.4";
export const CODEX_USER_AGENT = `codex_cli_rs/${CODEX_CLI_VERSION}`;
// Antigravity-style codex_cli_rs gating is identical.
export const CODEX_MODELS_CLIENT_VERSION = CODEX_CLI_VERSION;

// Native Responses cache lifetime is an independent wire contract. The stable
// rust-v0.177.4 source keeps these exact TTL values in prompt_cache_options;
// do not infer other values from the public API or inject a lifetime by default.
// https://github.com/openai/codex/blob/rust-v0.177.4/codex-rs/protocol/src/turn_input.rs
export const CODEX_PROMPT_CACHE_TTLS = Object.freeze(["30m", "12h"]);

// ─── GitHub Copilot ────────────────────────────────────────────────────
// Stable VS Code 1.150.0 bundles Copilot Chat 0.78.0 in its tagged
// extensions/copilot/package.json. Keep the editor and extension paired.
// Pair that bundled extension with its editor; do not use marketplace latest.
export const VSCODE_VERSION = "1.150.0";
export const COPILOT_CHAT_VERSION = "0.78.0";
export const COPILOT_USER_AGENT = `GitHubCopilotChat/${COPILOT_CHAT_VERSION}`;
// @vscode/copilot-api 0.5.2 mixin (independently verified with VS Code 1.146.0).
// Token and Copilot user-info requests bypass that mixin.
export const COPILOT_API_VERSION = "2026-08-01";
export const COPILOT_TOKEN_API_VERSION = "2025-04-01";

// ─── Cursor ────────────────────────────────────────────────────────────
// Stable 3.34.14 IDE archive verifies the unchanged Jyh checksum algorithm
// and Connect 1.6.1. Public requests omit the Anysphere-only client commit.
// Cursor does not publish its bundled Connect-ES version; the 1.6.1 wire
// observation is retained unverified. Static bundle inspection is not live
// credential/protocol validation.
export const CURSOR_VERSION = "3.34.14";
export const CURSOR_CONNECT_ES_VERSION = "1.6.1";

// ─── Antigravity ───────────────────────────────────────────────────────
// Keep the IDE identity separate for optional MITM compatibility overrides.
// Native gateway calls use the CLI surface; Argon is not offered on the IDE.
// https://antigravity.google/docs/models.md restricts availability by plan;
// a CLI User-Agent does not grant a paid subscription or Enterprise license.
// https://antigravity.google/docs/install.md documents distinct API-key/ADC
// auth paths; retain the verified OAuth/CloudCode binding, not a guessed port.
// Retained at the MITM-verified 2.6.0 (not the latest IDE release 2.10.0):
// this pin only feeds the opt-in MITM fingerprint override, whose behavior
// was verified at 2.6.0. See client-release-migrations retention contract.
export const ANTIGRAVITY_IDE_VERSION = "2.6.0";
export const ANTIGRAVITY_IDE_USER_AGENT = (() => {
  // Match the gateway host's platform; this is not a fixed captured macOS UA.
  const os = platform();
  const a = arch();
  const osToken = os === "darwin"
    ? (a === "arm64" ? "darwin/arm64" : "darwin/x64")
    : os === "win32"
      ? (a === "arm64" ? "windows/arm64" : "windows/x64")
      : (a === "arm64" ? "linux/arm64" : "linux/x64");
  return `antigravity/ide/${ANTIGRAVITY_IDE_VERSION} ${osToken}`;
})();

// Minimal CLI identity avoids inventing a captured host/build fingerprint.
// 1.5.30 is the installer-manifest/GitHub latest (2026-12-12); the docs
// changelog CLI section lags behind at 1.5.16.
export const ANTIGRAVITY_CLI_VERSION = "1.5.30";
export const ANTIGRAVITY_CLI_USER_AGENT = `antigravity/cli/${ANTIGRAVITY_CLI_VERSION}`;

// Antigravity MITM override is now opt-in. Default OFF — upstream
// 2.x rejects the legacy 1.x fingerprint and forcing it breaks
// production IDE users. Set MITM_ANTIGRAVITY_VERSION_OVERRIDE=true to
// re-enable for compatibility tests.
export const ANTIGRAVITY_MITM_VERSION_OVERRIDE_ENABLED =
  process.env.MITM_ANTIGRAVITY_VERSION_OVERRIDE === "true";
export const ANTIGRAVITY_MITM_VERSION = ANTIGRAVITY_IDE_VERSION;

// ─── Gemini CLI ────────────────────────────────────────────────────────
// v0.73.0 core still bundles genai 1.30.0, but OAuth Code Assist uses the nested
// google-auth-library 10.9.0 interceptor, NOT the GoogleGenAI API-key branch.
// Tagged source strips the leading v from the executing Node runtime.
export const GEMINI_CLI_VERSION = "0.73.0";
export const GEMINI_AUTH_LIBRARY_VERSION = "10.9.0";
export const GEMINI_AUTH_USER_AGENT = `google-api-nodejs-client/${GEMINI_AUTH_LIBRARY_VERSION}`;
export const GEMINI_CLI_API_CLIENT = `gl-node/${process.version?.replace(/^v/, "") || "unknown"}`;

// ─── Kiro ──────────────────────────────────────────────────────────────
// Two distinct upstream lines:
//   - IDE stable manifest 1.7.25 (2026-12-11; the downloads page still links
//     the old 1.4.154 installers) → client identity
//   - CLI stable manifest 3.10.2 (2026-12-10 review)
//
// The runtime UA uses kiro-ide/<v> as the dominant client identifier;
// the aws-sdk-js wrapper is a retained legacy wire pin, NOT a claim that the
// current IDE bundles SDK 3.0.0. Runtime/host defaults describe this gateway.
export const KIRO_IDE_VERSION = "1.7.25";
export const KIRO_CLI_VERSION = "3.10.2";
export const KIRO_AWS_SDK_VERSION = "3.0.0";
export const KIRO_RUNTIME_SDK_VERSION = "3.0.0";
export const KIRO_USER_AGENT = `AWS-SDK-JS/${KIRO_AWS_SDK_VERSION} kiro-ide/${KIRO_IDE_VERSION}`;
export const KIRO_AMZ_USER_AGENT = `aws-sdk-js/${KIRO_AWS_SDK_VERSION} KiroIDE-${KIRO_IDE_VERSION}`;
// Token refresh / profile-discovery surface identifies as the CLI, not the IDE.
// Was hardcoded as "kiro-cli/1.0.0" in executors/default.js and
// services/tokenRefresh/providers.js, which drifted from KIRO_CLI_VERSION.
export const KIRO_CLI_USER_AGENT = `kiro-cli/${KIRO_CLI_VERSION}`;

// Build the per-request fingerprint (matches Kiro IDE >1.0.228 where
// GenerateAssistantResponse moved to POST / + x-amz-target header).
export const KIRO_FINGERPRINT = ({
  kiroAgentOs = platform(),
  kiroAgentOsVersion = release(),
  kiroNodeVersion = process.versions.node || "unknown",
  machineId = "",
} = {}) => ({
  userAgent:
    `aws-sdk-js/${KIRO_RUNTIME_SDK_VERSION} ua/2.1 ` +
    `os/${kiroAgentOs}#${kiroAgentOsVersion} ` +
    `lang/js md/nodejs#${kiroNodeVersion} ` +
    `api/codewhispererruntime#${KIRO_RUNTIME_SDK_VERSION} m/N,E ` +
    `KiroIDE-${KIRO_IDE_VERSION}-${machineId}`,
  amzUserAgent:
    `aws-sdk-js/${KIRO_RUNTIME_SDK_VERSION} KiroIDE-${KIRO_IDE_VERSION}-${machineId}`,
});

// ─── Trae ──────────────────────────────────────────────────────────────
// 3.6.13 (publisher stable download manifest; provider remains inactive).
// appVersion is sent in common_params of SOLO session init.
export const TRAE_APP_VERSION = "3.6.13";
export const TRAE_USER_AGENT = "Trae/1.0.0 antigravity-cockpit-tools";

// ─── CodeBuddy (Tencent) ───────────────────────────────────────────────
// CLI 2.191.0 (integrity-checked npm latest, 2026-12-10) verifies the CN CLI
// surface only. INTL IDE identity remains unverified: the 2.161.1 value is a
// CLI release, while the INTL IDE app is 5.0.0 — retain the legacy wire pin
// as-is (not a claim about the published IDE release) until its transport
// identity is verified. Keep each region's OAuth paired.
export const CODEBUDDY_CLI_VERSION = "2.191.0";
export const CODEBUDDY_INTL_WIRE_VERSION = "2.161.1";
export const CODEBUDDY_CN_TRANSPORT_UA = `CLI/${CODEBUDDY_CLI_VERSION} CodeBuddy/${CODEBUDDY_CLI_VERSION}`;
export const CODEBUDDY_INTL_TRANSPORT_UA = `IDE/${CODEBUDDY_INTL_WIRE_VERSION} CodeBuddy/${CODEBUDDY_INTL_WIRE_VERSION}`;
export const CODEBUDDY_CN_OAUTH_UA = CODEBUDDY_CN_TRANSPORT_UA;
export const CODEBUDDY_INTL_OAUTH_UA = CODEBUDDY_INTL_TRANSPORT_UA;

// ─── Grok CLI / Grok Build ─────────────────────────────────────────────
// 1.0.106 (official stock stable channel, 2026-12-06; x.ai/cli/stable and
// npm @xai-official/grok agree). Preserve the wire shape; update
// version-dependent OAuth/runtime/catalog/billing identity together. The
// unified Grok Build 2.0.x channel (2.0.15 pointer) uses a different pager
// identity in official source and is NOT adopted by this pin.
export const GROK_CLI_VERSION = "1.0.106";
export const GROK_CLI_CLIENT_IDENTIFIER = "grok-shell";
export const GROK_CLI_USER_AGENT =
  `grok-pager/${GROK_CLI_VERSION} grok-shell/${GROK_CLI_VERSION} (` +
  `${({ darwin: "macos", win32: "windows", sunos: "solaris" })[platform()] || platform()}; ` +
  `${({ x64: "x86_64", ia32: "x86", arm64: "aarch64", ppc64: "powerpc64", loong64: "loongarch64" })[arch()] || arch()})`;
// xAI discovery-time UA — not pinned to a specific version (xAI does
// not gate on user-agent for api.x.ai).
export const XAI_USER_AGENT = "grok-cli/kitsunerouter";

// ─── Kimchi ────────────────────────────────────────────────────────────
// Public CLI v1.59.0 (getkimchi/kimchi latest release, 2026-12-12); pinned
// release workflow supplies the version used in its UA.
// Source binding: docs/audit/data/client-refresh-20261112-other.json.
export const KIMCHI_GATEWAY_VERSION = "1.59.0";
export const KIMCHI_USER_AGENT = `kimchi/${KIMCHI_GATEWAY_VERSION}`;

// ─── Command Code ──────────────────────────────────────────────────────
// Integrity-checked CLI 1.96.1 uses its package release in this header.
// Artifact inspection does not establish live account/stream acceptance.
export const COMMAND_CODE_VERSION = "1.96.1";
export const COMMAND_CODE_USER_AGENT = "cli";
export const COMMAND_CODE_CLI_SURFACE = "cli";
export const COMMAND_CODE_TASTE_LEARNING = "false";

// ─── Zed ───────────────────────────────────────────────────────────────
// 1.32.0 (publisher stable release, 2026-12-09 review). Header fallback when the client
// does not provide a configured appVersion.
export const ZED_VERSION = "1.32.0";
export const ZED_USER_AGENT = "kitsunerouter/zed";
export const ZED_DEFAULT_APP_VERSION = ZED_VERSION;

// ─── iFlow ─────────────────────────────────────────────────────────────
// Static identity, not an app pin. Official CLI/API shutdown: 2026-04-17.
export const IFLOW_USER_AGENT = "iFlow-Cli";

// ─── Windsurf / Devin Desktop (Codeium) ────────────────────────────────
// Stable Devin desktop 3.17.16 (official changelog, 2026-12-09). The bundled
// metadata extensionVersion 1.48.2 was independently observed for 3.12.43 via
// languageServerVersion, not extension package 0.2.0 or base VS Code 1.141.2;
// no publisher evidence confirms it for 3.17.16, so it is retained as-is.
// These identity values do not verify the legacy protobuf layout.
export const WINDSURF_IDE_VERSION = "3.17.16";
export const WINDSURF_EXTENSION_VERSION = "1.48.2";

// ─── Qoder CLI ─────────────────────────────────────────────────────────
// 1.1.111 (@qoder-ai/qodercli npm latest). Its unsigned OpenAPI requests use
// qoder/<release>; legacy Cosy-Version remains signature-bound separately.
export const QODER_CLI_VERSION = "1.1.111";
export const QODER_CLI_USER_AGENT = `qoder/${QODER_CLI_VERSION}`;
