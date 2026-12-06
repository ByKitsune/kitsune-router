import { normalizeV1BaseUrl } from "open-sse/utils/providerNodeUrl.js";

// The OpenAI-compatible provider accepts this model override in both Codewhale
// and the older DeepSeek TUI config. All values are TOML basic strings.
export function buildCodewhaleProfile(baseUrl, apiKey, model) {
  const endpoint = normalizeV1BaseUrl(baseUrl);
  if (!endpoint) return null;
  return `provider = "openai"

[providers.openai]
base_url = ${JSON.stringify(endpoint)}
api_key = ${JSON.stringify(apiKey)}
model = ${JSON.stringify(model)}
`;
}
