import { BaseExecutor } from "./base.js";
import { PROVIDERS } from "../config/providers.js";
import { GEMINI_CLI_API_CLIENT, geminiCLIUserAgent } from "../config/appConstants.js";
import { refreshGoogleToken } from "../services/tokenRefresh/providers.js";
import { permitsRefresh, refreshPolicy, validToken } from "../services/tokenRefresh/grant.js";
import { readCloudCodeProjectId, requireCloudCodeProjectId } from "../utils/cloudCodeProject.js";
import { FORMATS } from "../translator/formats.js";
import { applyThinking, captureThinking, stripThinkingSuffix } from "../translator/concerns/thinkingUnified.js";
import { validateGoogleThoughtSignatures } from "../translator/concerns/thoughtSignature.js";
import { normalizeGoogleRequestAliases } from "../translator/formats/gemini.js";
import { antigravityOutputConfig } from "../translator/concerns/structuredOutput.js";

const GEMINI_CLI_REQUEST_BLACKLIST = [
  "output_config", "thinking", "reasoning_effort", "reasoning",
  "enable_thinking", "thinking_budget", "thinkingConfig", "budget_tokens",
];

export class GeminiCLIExecutor extends BaseExecutor {
  constructor() {
    super("gemini-cli", PROVIDERS["gemini-cli"]);
  }

  buildUrl(model, stream, urlIndex = 0) {
    const action = stream ? "streamGenerateContent?alt=sse" : "generateContent";
    return `${this.config.baseUrl}:${action}`;
  }

  buildHeaders(credentials, stream = true, _url = null, model = "unknown") {
    return {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${credentials.accessToken}`,
      "User-Agent": geminiCLIUserAgent(stripThinkingSuffix(model)),
      "X-Goog-Api-Client": GEMINI_CLI_API_CLIENT,
      "Accept": stream ? "text/event-stream" : "application/json"
    };
  }

  transformRequest(model, body, stream, credentials) {
    // Cloud Code Assist wraps the Gemini payload: { project, model, request: <body> }
    body = normalizeGoogleRequestAliases(body, FORMATS.GEMINI_CLI);
    const wrapped = !!body.request;
    const sourceRequest = wrapped ? body.request : body;
    const wireModel = stripThinkingSuffix(wrapped && body.model ? body.model : model);
    antigravityOutputConfig(body, wireModel);
    const compatibilityControls = GEMINI_CLI_REQUEST_BLACKLIST.some(field =>
      body?.[field] !== undefined || sourceRequest?.[field] !== undefined);
    const project = readCloudCodeProjectId(credentials);
    const contents = validateGoogleThoughtSignatures(sourceRequest?.contents, wireModel);
    const normalizedRequest = contents === sourceRequest?.contents ? sourceRequest : { ...sourceRequest, contents };
    if (!compatibilityControls) {
      return wrapped ? { ...body, project, model: wireModel, request: normalizedRequest } : { project, model: wireModel, request: normalizedRequest };
    }

    const thinkingIntent = captureThinking(body) || captureThinking(sourceRequest);
    const request = { ...normalizedRequest, generationConfig: { ...normalizedRequest?.generationConfig } };
    const nativeThinking = request.generationConfig.thinkingConfig;
    if (thinkingIntent && nativeThinking?.thinkingBudget === undefined && nativeThinking?.thinkingLevel === undefined) {
      applyThinking(FORMATS.GEMINI_CLI, model, request, this.provider, thinkingIntent);
    }
    for (const field of GEMINI_CLI_REQUEST_BLACKLIST) delete request[field];

    if (wrapped) {
      const transformed = { ...body, project, model: wireModel, request };
      for (const field of GEMINI_CLI_REQUEST_BLACKLIST) delete transformed[field];
      return transformed;
    }
    return { project, model: wireModel, request };
  }

  async execute(args) {
    args.signal?.throwIfAborted();
    requireCloudCodeProjectId(args.credentials);
    return super.execute(args);
  }

  canRefreshCredentials(credentials) {
    return !!permitsRefresh(credentials) && validToken(credentials.refreshToken);
  }

  async refreshCredentials(credentials, log, proxyOptions = null, signal = null) {
    signal?.throwIfAborted();
    if (!this.canRefreshCredentials(credentials)) return null;
    const projectId = credentials.projectId;
    const refreshed = await refreshGoogleToken(credentials.refreshToken, this.config.clientId,
      this.config.clientSecret, log, refreshPolicy(credentials, proxyOptions), signal);
    signal?.throwIfAborted();
    return refreshed ? { ...refreshed, projectId } : null;
  }
}

export default GeminiCLIExecutor;
