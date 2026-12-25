// Tencent's bundled catalogs describe fallback routes, not account entitlement.
// The client selects contextWindow.defaultLength before maxInputTokens; neither
// establishes a separate input ceiling. Credit multipliers are not USD prices.
const hy4Catalog = {
  sources: ["https://registry.npmjs.org/@tencent-ai/codebuddy-code/2.191.5"],
  pricing: { input: null, output: null },
  billing: { kind: "subscription-credits" },
};
const hy4Limits = {
  scope: "publisher-bundled-fallback-catalog",
  catalogAsOf: "2026-12-23",
  authenticatedRouteVerified: false,
  unverifiedCapabilityFields: ["maxInput"],
};
const hy4Capabilities = {
  maxInput: null, maxOutput: 64000, vision: true, tools: true, reasoning: true,
  thinkingFormat: "openai", thinkingCanDisable: false, thinkingEfforts: ["high"],
};

// @tencent-ai/codebuddy-code 2.192.0, independently checked regional product
// files. A lone default `reasoning.effort` is not a supported-effort list.
const cnCatalog = {
  scope: "publisher-bundled-fallback-catalog", catalogAsOf: "2026-12-25", authenticatedRouteVerified: false,
  unverifiedCapabilityFields: ["maxInput"], bundleMember: "package/product.internal.json",
  evidenceSha256: "682dd262f6156dd528c1fd62f6670fc2f5cb4e4b819c0383d724dcce820499f5",
};
const intlCatalog = {
  ...cnCatalog, bundleMember: "package/product.json",
  evidenceSha256: "dc5727e5ffb9424220617c23732658e1bbfaca11d6b22f619286db34d33a7b39",
};

function fallbackModel(limits, vision, maxOutput, overrides) {
  return {
    sources: ["https://registry.npmjs.org/@tencent-ai/codebuddy-code/2.192.0"],
    limits,
    capabilities: {
      contextWindow: 1000000, maxInput: null, maxOutput, vision, tools: true, reasoning: true,
      thinkingFormat: "openai", thinkingCanDisable: false,
      pdf: false, audioInput: false, videoInput: false, imageOutput: false, audioOutput: false,
      ...overrides,
    },
    pricing: { input: null, output: null },
    billing: { kind: "subscription-credits" },
  };
}

const selectableEfforts = {
  thinkingCanDisable: true, thinkingEffortSupported: true, thinkingEfforts: ["low", "high", "max"],
};

// Both CN IDs have the same capabilities but are distinct wire and billing lines.
const cnHy4 = {
  ...hy4Catalog,
  limits: {
    ...hy4Limits,
    bundleMember: "package/product.internal.json",
    evidenceSha256: "b92ec7e2636fa53a675fde0f0c07dacef2def316d1cba9a7e862ede9b15a6c15",
  },
  capabilities: { ...hy4Capabilities, contextWindow: 1000000 },
};

export default {
  "codebuddy-cn": {
    hy4: cnHy4,
    "hy4-x": cnHy4,
    "glm-5.2": fallbackModel(cnCatalog, false, 64000),
    "glm-5.3": fallbackModel(cnCatalog, true, 64000),
    "glm-5.3-flash": fallbackModel(cnCatalog, true, 131072, selectableEfforts),
    "deepseek-v4-pro": fallbackModel(cnCatalog, true, 128000),
    "deepseek-v4-flash": fallbackModel(cnCatalog, true, 50000),
    "deepseek-v4.1-flash": fallbackModel(cnCatalog, true, 128000),
    "kimi-k2.8-preview": fallbackModel({
      ...cnCatalog,
      note: "Retain the 300000 default from the gateway snapshot (#4614); the bundled 1M maximum does not establish opt-in.",
    }, true, 64000, { ...selectableEfforts, contextWindow: 300000 }),
  },
  "codebuddy-intl": {
    "glm-5.2": fallbackModel(intlCatalog, true, 48000, {
      ...selectableEfforts, thinkingEfforts: ["high", "xhigh"],
    }),
    "glm-5.3": fallbackModel({
      ...intlCatalog,
      note: "product.json lists 300000 as defaultLength and 1000000 as an optional context length. Account availability may differ.",
    }, true, 48000, selectableEfforts),
    hy4: {
      ...hy4Catalog,
      limits: {
        ...hy4Limits,
        bundleMember: "package/product.json",
        evidenceSha256: "f5283c9d2f69c34ccb5fa4edff8e5bdeae4e0fd8d598ef351e3653f2324bae64",
        note: "200000 defaultLength; 1M requires a context-window opt-in not sent by this adapter.",
      },
      capabilities: { ...hy4Capabilities, contextWindow: 200000 },
    },
    "hy4-preview": {
      sources: ["https://registry.npmjs.org/@tencent-ai/codebuddy-code/2.179.0"],
      limits: {"scope": "publisher-bundled-fallback-catalog", "catalogAsOf": "2026-10-31", "authenticatedRouteVerified": false, "unverifiedCapabilityFields": ["maxInput"], "note": "product.json; selected context budget follows contextWindow.defaultLength, then maxInputTokens as resolveModelContextBudget does. Authenticated /v3/config can differ."},
      capabilities: {"contextWindow": 200000, "maxInput": null, "maxOutput": 64000, "vision": true, "tools": true, "reasoning": true, "thinkingFormat": "openai", "thinkingCanDisable": false, "thinkingEfforts": ["high"], "pdf": false, "audioInput": false, "videoInput": false, "imageOutput": false, "audioOutput": false},
      pricing: {"input": null, "output": null},
      billing: {"kind": "subscription-credits", "note": "Published credit multipliers are not a per-token USD invoice."},
    },
    "hy3": {
      sources: ["https://registry.npmjs.org/@tencent-ai/codebuddy-code/2.179.0"],
      limits: {"scope": "publisher-bundled-fallback-catalog", "catalogAsOf": "2026-10-31", "authenticatedRouteVerified": false, "unverifiedCapabilityFields": ["maxInput"], "note": "product.json; selected context budget follows contextWindow.defaultLength, then maxInputTokens as resolveModelContextBudget does. Authenticated /v3/config can differ."},
      capabilities: {"contextWindow": 192000, "maxInput": null, "maxOutput": 64000, "vision": true, "tools": true, "reasoning": true, "thinkingFormat": "openai", "thinkingCanDisable": false, "thinkingEfforts": ["low", "high"], "pdf": false, "audioInput": false, "videoInput": false, "imageOutput": false, "audioOutput": false},
      pricing: {"input": null, "output": null},
      billing: {"kind": "subscription-credits", "note": "Published credit multipliers are not a per-token USD invoice."},
    },
    "kimi-k2.8-preview": {
      sources: ["https://registry.npmjs.org/@tencent-ai/codebuddy-code/2.179.0"],
      limits: {"scope": "publisher-bundled-fallback-catalog", "catalogAsOf": "2026-10-31", "authenticatedRouteVerified": false, "unverifiedCapabilityFields": ["maxInput"], "note": "product.json; selected context budget follows contextWindow.defaultLength, then maxInputTokens as resolveModelContextBudget does. Authenticated /v3/config can differ."},
      capabilities: {"contextWindow": 300000, "maxInput": null, "maxOutput": 32000, "vision": true, "tools": true, "reasoning": true, "thinkingFormat": "openai", "thinkingCanDisable": true, "thinkingEfforts": ["low", "high", "max"], "pdf": false, "audioInput": false, "videoInput": false, "imageOutput": false, "audioOutput": false},
      pricing: {"input": null, "output": null},
      billing: {"kind": "subscription-credits", "note": "Published credit multipliers are not a per-token USD invoice."},
    },
    "gpt-5.6-sol": {
      sources: ["https://registry.npmjs.org/@tencent-ai/codebuddy-code/2.179.0"],
      limits: {"scope": "publisher-bundled-fallback-catalog", "catalogAsOf": "2026-10-31", "authenticatedRouteVerified": false, "unverifiedCapabilityFields": ["maxInput"], "note": "product.json; selected context budget follows contextWindow.defaultLength, then maxInputTokens as resolveModelContextBudget does. Authenticated /v3/config can differ."},
      capabilities: {"contextWindow": 1000000, "maxInput": null, "maxOutput": 128000, "vision": true, "tools": true, "reasoning": true, "thinkingFormat": "openai", "thinkingCanDisable": true, "thinkingEfforts": ["low", "medium", "high", "xhigh", "max"], "pdf": false, "audioInput": false, "videoInput": false, "imageOutput": false, "audioOutput": false},
      pricing: {"input": null, "output": null},
      billing: {"kind": "subscription-credits", "note": "Published credit multipliers are not a per-token USD invoice."},
    },
    "gpt-5.6-terra": {
      sources: ["https://registry.npmjs.org/@tencent-ai/codebuddy-code/2.179.0"],
      limits: {"scope": "publisher-bundled-fallback-catalog", "catalogAsOf": "2026-10-31", "authenticatedRouteVerified": false, "unverifiedCapabilityFields": ["maxInput"], "note": "product.json; selected context budget follows contextWindow.defaultLength, then maxInputTokens as resolveModelContextBudget does. Authenticated /v3/config can differ."},
      capabilities: {"contextWindow": 1000000, "maxInput": null, "maxOutput": 128000, "vision": true, "tools": true, "reasoning": true, "thinkingFormat": "openai", "thinkingCanDisable": true, "thinkingEfforts": ["low", "medium", "high", "xhigh", "max"], "pdf": false, "audioInput": false, "videoInput": false, "imageOutput": false, "audioOutput": false},
      pricing: {"input": null, "output": null},
      billing: {"kind": "subscription-credits", "note": "Published credit multipliers are not a per-token USD invoice."},
    },
    "gpt-5.6-luna": {
      sources: ["https://registry.npmjs.org/@tencent-ai/codebuddy-code/2.179.0"],
      limits: {"scope": "publisher-bundled-fallback-catalog", "catalogAsOf": "2026-10-31", "authenticatedRouteVerified": false, "unverifiedCapabilityFields": ["maxInput"], "note": "product.json; selected context budget follows contextWindow.defaultLength, then maxInputTokens as resolveModelContextBudget does. Authenticated /v3/config can differ."},
      capabilities: {"contextWindow": 1000000, "maxInput": null, "maxOutput": 128000, "vision": true, "tools": true, "reasoning": true, "thinkingFormat": "openai", "thinkingCanDisable": true, "thinkingEfforts": ["low", "medium", "high", "xhigh", "max"], "pdf": false, "audioInput": false, "videoInput": false, "imageOutput": false, "audioOutput": false},
      pricing: {"input": null, "output": null},
      billing: {"kind": "subscription-credits", "note": "Published credit multipliers are not a per-token USD invoice."},
    },
    "gpt-5.5": {
      sources: ["https://registry.npmjs.org/@tencent-ai/codebuddy-code/2.179.0"],
      limits: {"scope": "publisher-bundled-fallback-catalog", "catalogAsOf": "2026-10-31", "authenticatedRouteVerified": false, "unverifiedCapabilityFields": ["maxInput"], "note": "product.json; selected context budget follows contextWindow.defaultLength, then maxInputTokens as resolveModelContextBudget does. Authenticated /v3/config can differ."},
      capabilities: {"contextWindow": 1000000, "maxInput": null, "maxOutput": 128000, "vision": true, "tools": true, "reasoning": true, "thinkingFormat": "openai", "thinkingCanDisable": false, "thinkingEfforts": ["low", "medium", "high", "xhigh"], "pdf": false, "audioInput": false, "videoInput": false, "imageOutput": false, "audioOutput": false},
      pricing: {"input": null, "output": null},
      billing: {"kind": "subscription-credits", "note": "Published credit multipliers are not a per-token USD invoice."},
    },
    "gpt-5.4": {
      sources: ["https://registry.npmjs.org/@tencent-ai/codebuddy-code/2.179.0"],
      limits: {"scope": "publisher-bundled-fallback-catalog", "catalogAsOf": "2026-10-31", "authenticatedRouteVerified": false, "unverifiedCapabilityFields": ["maxInput"], "note": "product.json; selected context budget follows contextWindow.defaultLength, then maxInputTokens as resolveModelContextBudget does. Authenticated /v3/config can differ."},
      capabilities: {"contextWindow": 272000, "maxInput": null, "maxOutput": 72000, "vision": true, "tools": true, "reasoning": true, "thinkingFormat": "openai", "thinkingCanDisable": false, "thinkingEfforts": ["low", "medium", "high", "xhigh"], "pdf": false, "audioInput": false, "videoInput": false, "imageOutput": false, "audioOutput": false},
      pricing: {"input": null, "output": null},
      billing: {"kind": "subscription-credits", "note": "Published credit multipliers are not a per-token USD invoice."},
    },
    "gemini-3.5-flash": {
      sources: ["https://registry.npmjs.org/@tencent-ai/codebuddy-code/2.179.0"],
      limits: {"scope": "publisher-bundled-fallback-catalog", "catalogAsOf": "2026-10-31", "authenticatedRouteVerified": false, "unverifiedCapabilityFields": ["maxInput"], "note": "product.json; selected context budget follows contextWindow.defaultLength, then maxInputTokens as resolveModelContextBudget does. Authenticated /v3/config can differ."},
      capabilities: {"contextWindow": 1000000, "maxInput": null, "maxOutput": 65536, "vision": true, "tools": true, "reasoning": true, "thinkingFormat": "openai", "thinkingCanDisable": false, "thinkingEfforts": null, "pdf": false, "audioInput": false, "videoInput": false, "imageOutput": false, "audioOutput": false},
      pricing: {"input": null, "output": null},
      billing: {"kind": "subscription-credits", "note": "Published credit multipliers are not a per-token USD invoice."},
    },
    "glm-5.3-flash": {
      sources: ["https://registry.npmjs.org/@tencent-ai/codebuddy-code/2.179.0"],
      limits: {"scope": "publisher-bundled-fallback-catalog", "catalogAsOf": "2026-10-31", "authenticatedRouteVerified": false, "unverifiedCapabilityFields": ["maxInput"], "note": "product.json; selected context budget follows contextWindow.defaultLength, then maxInputTokens as resolveModelContextBudget does. Authenticated /v3/config can differ."},
      capabilities: {"contextWindow": 300000, "maxInput": null, "maxOutput": 32000, "vision": true, "tools": true, "reasoning": true, "thinkingFormat": "openai", "thinkingCanDisable": true, "thinkingEfforts": ["low", "high", "max"], "pdf": false, "audioInput": false, "videoInput": false, "imageOutput": false, "audioOutput": false},
      pricing: {"input": null, "output": null},
      billing: {"kind": "subscription-credits", "note": "Published credit multipliers are not a per-token USD invoice."},
    },
  },
};
