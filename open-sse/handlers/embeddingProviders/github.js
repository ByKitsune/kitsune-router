import createOpenAIEmbeddingAdapter from "./openai.js";
import { GITHUB_COPILOT } from "../../config/appConstants.js";
import { copilotToken } from "../../services/copilotWire.js";

const base = createOpenAIEmbeddingAdapter("github");

export default {
  ...base,
  requestOptions: { redirect: "error" },
  buildBody: (model, params) => base.buildBody(model, {
    ...params,
    input: Array.isArray(params.input) ? params.input : [params.input],
  }),
  buildHeaders(credentials) {
    const token = copilotToken(credentials);
    if (!token) {
      throw Object.assign(new Error("An administrator must renew the service token before requesting embeddings."), { isConfigError: true });
    }
    return {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${token}`,
      "copilot-integration-id": "vscode-chat",
      "editor-version": `vscode/${GITHUB_COPILOT.VSCODE_VERSION}`,
      "editor-plugin-version": `copilot-chat/${GITHUB_COPILOT.COPILOT_CHAT_VERSION}`,
      "user-agent": GITHUB_COPILOT.USER_AGENT,
      "x-github-api-version": GITHUB_COPILOT.API_VERSION,
    };
  },
};
