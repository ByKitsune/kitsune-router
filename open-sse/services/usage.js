/**
 * Usage Fetcher - Get usage data from provider APIs
 */

import { getGitHubUsage } from "./usage/github.js";
import { getGeminiUsage, getAntigravityUsage } from "./usage/google.js";
import { googleField } from "./googleEligibility.js";
import { getClaudeUsage } from "./usage/claude.js";
import { getCodexUsage } from "./usage/codex.js";

export {
  CodexResetAuthError, consumeCodexRateLimitResetCredit, getCodexAccountId, getCodexRateLimitResetCredits, isCodexResetToken,
} from "./usage/codex.js";
import { getKiroUsage } from "./usage/kiro.js";
import { getMiniMaxUsage } from "./usage/minimax.js";
import { getCodeBuddyCnUsage, getCodeBuddyIntlUsage } from "./usage/codebuddy-cn.js";
import { getGrokCliUsage } from "./usage/grok-cli.js";
import { getKimiUsage } from "./usage/kimi.js";
import { getOpenRouterUsage } from "./usage/openrouter.js";
import { getDeepseekUsage } from "./usage/deepseek.js";
import { getGroqUsage } from "./usage/groq.js";
import { getZedUsage } from "./usage/zed.js";
import { getGlmUsage } from "./usage/glm.js";
import {
  getIflowUsage,
  getOllamaUsage,
  getVercelAiGatewayUsage,
  getQoderUsage,
} from "./usage/misc.js";

/**
 * Get usage data for a provider connection
 * @param {Object} connection - Provider connection with accessToken
 * @returns {Object} Usage data with quotas
 */
// provider → usage handler (ctx carries every arg each handler needs)
const USAGE_HANDLERS = {
  github: (c) => getGitHubUsage(c.accessToken, c.providerSpecificData, c.proxyOptions, c.signal),
  "gemini-cli": (c) => getGeminiUsage(c.accessToken, c.providerSpecificData, c.proxyOptions, c),
  antigravity: (c) => getAntigravityUsage(c.accessToken, c.providerSpecificData, c.proxyOptions, c),
  claude: (c) => getClaudeUsage(c.accessToken, c.proxyOptions, { force: c.force, signal: c.signal }),
  codex: (c) => getCodexUsage(c.accessToken, c.proxyOptions, { force: c.force, signal: c.signal, providerSpecificData: c.providerSpecificData, dashboard: true }),
  kiro: (c) => getKiroUsage(c.accessToken, c.providerSpecificData, c.proxyOptions, c),
  qoder: getQoderUsage,
  iflow: getIflowUsage,
  ollama: (c) => getOllamaUsage(c.apiKey, c.providerSpecificData, c.proxyOptions, { includeActivity: true, signal: c.signal }),
  glm: (c) => getGlmUsage(c.apiKey, c.provider, c.proxyOptions, c),
  "glm-cn": (c) => getGlmUsage(c.apiKey, c.provider, c.proxyOptions, c),
  minimax: (c) => getMiniMaxUsage(c.apiKey, c.provider, c.proxyOptions, c),
  "minimax-cn": (c) => getMiniMaxUsage(c.apiKey, c.provider, c.proxyOptions, c),
  "vercel-ai-gateway": (c) => getVercelAiGatewayUsage(c.apiKey, c.proxyOptions, c),
  "codebuddy-cn": (c) => getCodeBuddyCnUsage(c.accessToken, c.apiKey, c.providerSpecificData, c.proxyOptions, c),
  "codebuddy-intl": (c) => getCodeBuddyIntlUsage(c.accessToken, c.apiKey, c.providerSpecificData, c.proxyOptions, c),
  "grok-cli": (c) => getGrokCliUsage(c.accessToken, c.providerSpecificData, c.proxyOptions, c),
  kimi: (c) => getKimiUsage(c.accessToken, c.apiKey, c.proxyOptions, c.providerSpecificData, c),
  openrouter: (c) => getOpenRouterUsage(c.apiKey, c.proxyOptions, c),
  deepseek: (c) => getDeepseekUsage(c.apiKey, c.proxyOptions, c),
  groq: (c) => getGroqUsage(c.apiKey, c.proxyOptions, c),
  zed: (c) => getZedUsage(c.accessToken, c.providerSpecificData, c.proxyOptions, c),
};

export async function getUsageForProvider(connection, proxyOptions = null, options = {}) {
  const { provider, accessToken, apiKey, providerSpecificData } = connection;
  options.signal?.throwIfAborted();
  if (!Object.hasOwn(USAGE_HANDLERS, provider)) return { message: `Usage API not implemented for ${provider}` };
  return await USAGE_HANDLERS[provider]({
    provider,
    authType: connection.authType,
    credentialEpoch: connection.credentialEpoch,
    accessToken,
    apiKey,
    providerSpecificData,
    projectId: googleField(connection, "projectId", "project_id"),
    ...((provider === "antigravity" || provider === "gemini-cli") && { googleAccount: connection }),
    proxyOptions,
    connectionId: connection.id,
    signal: options.signal,
    force: options.force === true,
  });
}
