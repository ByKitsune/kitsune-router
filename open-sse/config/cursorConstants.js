import { HTTP_STATUS } from "./runtimeConfig.js";

// Cursor CLI 2026.10.16-e3cb207 AgentRunRequest has no verified mappings for
// these controls. RequestedModel.parameters uses provider-defined id/value
// pairs; its existence does not establish OpenAI parameter names or semantics.
export const CURSOR_UNSUPPORTED_GENERATION_PARAMS = [
  "max_tokens", "max_completion_tokens", "max_output_tokens",
  "temperature", "top_p", "top_k",
  "frequency_penalty", "presence_penalty", "repetition_penalty",
  "seed", "stop", "stop_sequences", "n",
  "reasoning_effort", "reasoning", "thinking", "logit_bias", "logprobs", "top_logprobs",
];

// Local resource limits, not model capabilities or upstream entitlements.
export const CURSOR_CONNECT_LIMITS = Object.freeze({
  frameBytes: 8 * 1024 * 1024,
  terminalBytes: 256 * 1024,
  fieldsPerMessage: 65536,
  valueDepth: 64,
  valueNodes: 65536,
  batchItems: 65536,
  toolCalls: 1024,
  toolBytes: 8 * 1024 * 1024,
});

// Connect protocol error-to-HTTP mapping, not the always-200 streaming status.
// https://connectrpc.com/docs/protocol/#error-codes
export const CURSOR_CONNECT_ERROR_STATUS = {
  canceled: 499,
  unknown: HTTP_STATUS.SERVER_ERROR,
  internal: HTTP_STATUS.SERVER_ERROR,
  data_loss: HTTP_STATUS.SERVER_ERROR,
  unimplemented: 501,
  aborted: HTTP_STATUS.CONFLICT,
  already_exists: HTTP_STATUS.CONFLICT,
  out_of_range: HTTP_STATUS.BAD_REQUEST,
  failed_precondition: HTTP_STATUS.BAD_REQUEST,
  invalid_argument: HTTP_STATUS.BAD_REQUEST,
  unauthenticated: HTTP_STATUS.UNAUTHORIZED,
  permission_denied: HTTP_STATUS.FORBIDDEN,
  not_found: HTTP_STATUS.NOT_FOUND,
  resource_exhausted: HTTP_STATUS.RATE_LIMITED,
  unavailable: HTTP_STATUS.SERVICE_UNAVAILABLE,
  deadline_exceeded: HTTP_STATUS.GATEWAY_TIMEOUT,
};
