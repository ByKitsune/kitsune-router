// Google Gemini embeddings — embedContent / batchEmbedContents
import { KITSUNE_API_USER_AGENT } from "../../config/clientVersions.js";

const BASE = "https://generativelanguage.googleapis.com/v1beta";

function modelPath(model) {
  if (typeof model !== "string" || !/^(?:models\/)?[a-z0-9][a-z0-9_.-]*$/i.test(model)) {
    throw Object.assign(new Error("Invalid embedding model"), { isConfigError: true });
  }
  return model.startsWith("models/") ? model : `models/${model}`;
}

export default {
  buildUrl: (model, _credentials, { input } = {}) => {
    const path = modelPath(model);
    const op = Array.isArray(input) ? "batchEmbedContents" : "embedContent";
    return `${BASE}/${path}:${op}`;
  },
  buildHeaders: (credentials) => ({
    "Content-Type": "application/json", "User-Agent": KITSUNE_API_USER_AGENT,
    "x-goog-api-key": credentials.apiKey || credentials.accessToken,
  }),
  buildBody: (model, { input, dimensions }) => {
    const m = modelPath(model);
    const outputDimensionality = Number(dimensions);
    const hasOutputDimensionality = Number.isFinite(outputDimensionality) && outputDimensionality > 0;
    if (Array.isArray(input)) {
      if (!input.every(text => typeof text === "string")) {
        throw Object.assign(new Error("This embedding model requires text inputs"), { isConfigError: true });
      }
      return {
        requests: input.map((text) => ({
          model: m,
          content: { parts: [{ text }] },
          ...(hasOutputDimensionality ? { outputDimensionality } : {}),
        })),
      };
    }
    return {
      model: m,
      content: { parts: [{ text: input }] },
      ...(hasOutputDimensionality ? { outputDimensionality } : {}),
    };
  },
  normalize: (responseBody, model) => {
    if (responseBody.object === "list" && Array.isArray(responseBody.data)) return responseBody;
    let items = [];
    if (Array.isArray(responseBody.embeddings)) {
      items = responseBody.embeddings.map((emb, idx) => ({
        object: "embedding",
        index: idx,
        embedding: emb?.values,
      }));
    } else if (responseBody.embedding?.values) {
      items = [{ object: "embedding", index: 0, embedding: responseBody.embedding.values }];
    }
    return {
      object: "list",
      data: items,
      model,
    };
  },
};
