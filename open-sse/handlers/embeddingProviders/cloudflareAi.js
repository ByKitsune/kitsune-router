import { PROVIDER_MEDIA } from "../../providers/index.js";
import { bearerAuth } from "./_base.js";

// https://developers.cloudflare.com/workers-ai/configuration/open-ai-compatibility/
// Use the account's OpenAI endpoint, not /ai/run/<model> (a different schema).
const endpoint = PROVIDER_MEDIA["cloudflare-ai"].embeddingConfig.baseUrl;

export default {
  buildUrl(_model, credentials) {
    const accountId = credentials?.providerSpecificData?.accountId;
    if (typeof accountId !== "string" || !/^[a-z0-9_-]{1,128}$/i.test(accountId)) {
      throw Object.assign(new Error("A valid Cloudflare Account ID is required for embeddings"), { isConfigError: true });
    }
    return endpoint.replace("{accountId}", accountId);
  },
  buildHeaders(credentials) {
    if (typeof credentials.apiKey !== "string" || !credentials.apiKey.trim()) {
      throw Object.assign(new Error("A Cloudflare API token is required"), { isConfigError: true });
    }
    return { "Content-Type": "application/json", ...bearerAuth(credentials) };
  },
  // BGE has a fixed width. The common vector validator enforces it and can
  // encode numeric results locally when the client requested base64.
  buildBody: (model, { input }) => ({ model, input }),
  normalize(body, model) {
    if (!Array.isArray(body.data) || body.result != null || body.embeddings != null ||
        (body.data.length > 1 && !Number.isSafeInteger(body.data[0]?.index)) ||
        (body.errors != null && (!Array.isArray(body.errors) || body.errors.length)) ||
        (body.model != null && body.model !== model) || (body.object != null && body.object !== "list")) {
      throw new Error("Invalid Workers AI embedding response");
    }
    return { object: "list", model, data: body.data };
  },
};
