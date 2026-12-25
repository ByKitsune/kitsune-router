// Custom node providers (openai-compatible-* / custom-embedding-*) — baseUrl from credentials
import createOpenAIEmbeddingAdapter from "./openai.js";
import { providerNodeEndpoint } from "../../utils/providerNodeUrl.js";

export default {
  // Share the wire format, not the built-in publisher's URL or headers.
  ...createOpenAIEmbeddingAdapter("openai-compatible"),
  requestOptions: { redirect: "error" },
  buildUrl: (_model, creds) => providerNodeEndpoint(creds?.providerSpecificData?.baseUrl, "/embeddings"),
};
