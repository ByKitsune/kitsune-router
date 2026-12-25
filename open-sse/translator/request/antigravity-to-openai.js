import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { geminiToOpenAIRequest } from "./gemini-to-openai.js";
import { budgetToEffort } from "../concerns/thinking.js";

// Antigravity wraps the same GenerateContent input. Share one Part/tool codec;
// keep its historical Chat effort mapping separate from the Gemini API.
export function antigravityToOpenAIRequest(model, body, stream) {
  const result = geminiToOpenAIRequest(model, body, stream);
  const request = body.request || body;
  const config = request.generationConfig ?? request.generation_config;
  const thinking = config?.thinkingConfig ?? config?.thinking_config;
  const effort = budgetToEffort(thinking?.thinkingBudget ?? thinking?.thinking_budget);
  if (effort) result.reasoning_effort = effort;
  return result;
}

// Register
register(FORMATS.ANTIGRAVITY, FORMATS.OPENAI, antigravityToOpenAIRequest, null);
