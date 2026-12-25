import openaiCompatNode from "./openaiCompatNode.js";

export class MissingBaseUrlError extends Error {
  constructor() {
    super(
      "Self-hosted Embedding needs an endpoint: set this connection's baseUrl to " +
        "the OpenAI base URL of your server, e.g. http://host:8080/v1 (note the /v1 — " +
        "\"/embeddings\" is appended to it). Refusing to fall back to api.openai.com, " +
        "which would send your input and API key to OpenAI."
    );
    this.name = "MissingBaseUrlError";
    this.isConfigError = true;
  }
}

export default {
  ...openaiCompatNode,
  buildUrl: (model, creds) => {
    const rawBaseUrl = creds?.providerSpecificData?.baseUrl;
    if (typeof rawBaseUrl !== "string" || !rawBaseUrl.trim()) throw new MissingBaseUrlError();
    return openaiCompatNode.buildUrl(model, creds);
  },
};
