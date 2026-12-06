// SiliconFlow international serverless model cards. The source URL and body hash
// identify each exact USD-per-million token quote, including absent cache prices.
const rows = [
  ["ByteDance-Seed/Seed-OSS-36B-Instruct", "seed-oss-36b-instruct", { input: 0.21, output: 0.57 }, "0f6cc2a89d68a3ae5122d611059b7fba3a81dcfbafd0fe12553b6fe836430709"],
  ["MiniMaxAI/MiniMax-M3", "minimax-m3", { input: 0.3, output: 1.2, cached: 0.06 }, "7f4f17f36efc40cdb7e8b7d07f0001b13d67b4d08bdcf1882a290f3a6c7edffb"],
  ["MiniMaxAI/MiniMax-M3.1-Flash", "minimax-m3-1-flash", { input: 0.15, output: 0.6, cached: 0.015 }, "79eb5d9d839058950dfa0a77053bc9d1e5b3233876cd4c9b7e2da510020ab60e"],
  ["Qwen/Qwen2.5-72B-Instruct", "qwen2-5-72b-instruct", { input: 0.59, output: 0.59 }, "a5303b310689d0ea63062560858181a05d04a8a04802ec9ae82fbb6145862cc8"],
  ["Qwen/Qwen2.5-7B-Instruct", "qwen2-5-7b-instruct", { input: 0.05, output: 0.05 }, "90f9d8fdd574c6b18727cf8a3c17e2e2bfc536358ad44254d6e85ad04d3390d2"],
  ["Qwen/Qwen3-14B", "qwen3-14b", { input: 0.07, output: 0.28 }, "4d77971a4106c66e38f19bbb0fde584cb8026d6da4f5cdd060867b070a289f97"],
  ["Qwen/Qwen3-30B-A3B-Instruct-2507", "qwen3-30b-a3b-instruct-2507", { input: 0.09, output: 0.3 }, "21926d6912882812915bc4c8464e73b9cdf13fb3bb530f3dd75badcd3186e4b6"],
  ["Qwen/Qwen3-32B", "qwen3-32b", { input: 0.14, output: 0.57 }, "5d469c471b627b81b22ecec2ccae950d4c3f1113a70e7b9235df7537780bb697"],
  ["Qwen/Qwen3-8B", "qwen3-8b", { input: 0.06, output: 0.06 }, "c92b67b02751948748f2a2ea6ed614c18d3c9bb479ff0b807f1e6e0974c439e5"],
  ["Qwen/Qwen3-Coder-30B-A3B-Instruct", "qwen3-coder-30b-a3b-instruct", { input: 0.07, output: 0.28 }, "dd9e6b15ff0bffd8d23050a77e27d65310fc7ebb55a3366c47da6c4fdfe545f9"],
  ["Qwen/Qwen3-Coder-480B-A35B-Instruct", "qwen3-coder-480b-a35b", { input: 0.25, output: 1 }, "7823376180dec5eb355c28cf2590cf0dae7d83106eb9cd1d7c6b3abe4f1e0206"],
  ["Qwen/Qwen3-VL-30B-A3B-Instruct", "qwen3-vl-30b-a3b-instruct", { input: 0.29, output: 1 }, "4f7d93c03bcee32e1d191212db895b4e8dc95805e3ae0bb044f7aa81447947b5"],
  ["Qwen/Qwen3-VL-30B-A3B-Thinking", "qwen3-vl-30b-a3b-thinking", { input: 0.29, output: 1 }, "3a613804195dad56014122d4f4116dca37bfc8b3303fafc0e2cbfd86a9ac1558"],
  ["Qwen/Qwen3-VL-32B-Instruct", "qwen3-vl-32b-instruct", { input: 0.2, output: 0.6 }, "9a9652db39848819ffd1341bc6317ff7c21513cda4a1f4a8f26d3b9fdd952ecc"],
  ["Qwen/Qwen3-VL-32B-Thinking", "qwen3-vl-32b-thinking", { input: 0.2, output: 1.5 }, "4aabe4ce35bff9ed743bda8c83f64a54df9505cab1dd0d4bd955c3627b770285"],
  ["Qwen/Qwen3-VL-8B-Instruct", "qwen3-vl-8b-instruct", { input: 0.18, output: 0.68 }, "276f3b7ea44c061196c7a875954f031b84b89daf08155432973de39ec3dafe7b"],
  ["Qwen/Qwen3.5-27B", "qwen3-5-27b", { input: 0.25, output: 2 }, "4ba3946ab08bd9698e348a1309285388928e5b0e0eb70096f1b7891e94f057b0"],
  ["Qwen/Qwen3.5-35B-A3B", "qwen3-5-35b-a3b", { input: 0.24, output: 1.8, cached: 0.15 }, "4a85dd7aa3c206880241023e227ac6389d297cde9aa9e60d7ac432312712cc07"],
  ["Qwen/Qwen3.5-9B", "qwen3-5-9b", { input: 0.1, output: 0.15 }, "c4b8de34af7b33dcdcdb25da10b1954d0fb7bcf79dd307d31509db1e618b2c55"],
  ["Qwen/Qwen3.6-27B", "qwen3-6-27b", { input: 0.3, output: 3.2 }, "d917fbd9e14fe117e7a162643ce71b4e2344aad7f683292185cd0aa464971459"],
  ["Qwen/Qwen3.6-35B-A3B", "qwen3-6-35b-a3b", { input: 0.24, output: 1.8, cached: 0.15 }, "427afa6f4dcbd982aa6e71ba6174d759bebcea74a04b8cb699d1536eed42b90d"],
  ["Qwen/Qwen3.8-2.4T-A95B", "qwen3-8-2-4t-a95b", { input: 2, output: 6, cached: 0.25 }, "5bebb744a8ed7c02f3a6da2b1250e3af30ced9a694f7802cceccdb1e544b8683"],
  ["Qwen/Qwen3.8-27B", "qwen3-8-27b", { input: 0.425, output: 2.55, cached: 0.085 }, "a8c54265aa663beee79e8c378c7133f7bc58b0da4870996101952872ef239224"],
  ["deepseek-ai/DeepSeek-V3", "deepseek-v3", { input: 0.25, output: 1 }, "3644cddc008070453ec63874fbeb51089c9205dc87998239e33d6029e91fccd5"],
  ["deepseek-ai/DeepSeek-V4-Flash-0731", "deepseek-v4-flash-0731", { input: 0.22, output: 0.66, cached: 0.014 }, "831455f90ca82b6cb4fbc175e6d5d0e9413bece2aa07414c7beae2b311430903"],
  ["deepseek-ai/DeepSeek-V4-Flash-Vision-Exp", "deepseek-v4-flash-vision-exp", { input: 0.44, output: 1.32, cached: 0.028 }, "97ecf28fb69016ca914905cbac59baec4ea80ba352d45edfdd1cf3cc48b30416"],
  ["deepseek-ai/DeepSeek-V4.1-Flash-1017", "deepseek-v4-1-flash-1017", { input: 0.15, output: 0.6, cached: 0.003 }, "734ae5befba700cd0248c2851492a65a75c9012ec57ade15e63e3f1c7d112f9a"],
  ["google/gemma-4-26B-A4B-it", "gemma-4-26b-a4b-it", { input: 0.14, output: 0.4, cached: 0.05 }, "4b04511fb5056c64d3155fd0fdea5c84c3be9bacb3a6a131f6e0d5089f6d7d05"],
  ["google/gemma-4-31B-it", "gemma-4-31b-it", { input: 0.75, output: 1, cached: 0.25 }, "d7f9b8bc1723a689af65f35d09671e017b983929ad3bfbc31649ec8b3ceb8ea7"],
  ["meituan-longcat/LongCat-2.0", "longcat-2-0", { input: 0.75, output: 2.95, cached: 0.015 }, "a4e1331255c2478fb4c02baa2115d0b0f08ce2d35de43aa61d97beb10e005b16"],
  ["moonshotai/Kimi-K2.5", "kimi-k2-5", { input: 0.5, output: 2.5, cached: 0.15 }, "3901287da7d020fbe21cafff76cf8393976ede22e6ae8fd7fc7a3adcea532b32"],
  ["moonshotai/Kimi-K3.1-Pro", "kimi-k3-1-pro", { input: 2, output: 10, cached: 0.2 }, "fb20885b2d7eb55b7089fb79fd501ba75644014b2bb3e34e283d43abab7b8319"],
  ["openai/gpt-oss-20b", "gpt-oss-20b", { input: 0.04, output: 0.18 }, "82f708ecc16075f939ae85238973716939eb943f515d90fedb7d2cff840eb420"],
  ["stepfun-ai/Step-3.5-Flash", "step-3-5-flash", { input: 0.1, output: 0.3 }, "d515645f7ff00402e097b7cb0edd129160d250fd833e83bd53f19aa02f4f6624"],
  ["tencent/Hunyuan-A13B-Instruct", "hunyuan-a13b-instruct", { input: 0.14, output: 0.57 }, "3203a69413652d8881ddfce1778eb1bfe00c99b32f0c6467f3b76e471f0123cf"],
  ["tencent/Hy3", "hy3", { input: 0.132, output: 0.528, cached: 0.033 }, "73dca7712e7f8d32be61fb582e5433ec79197f9d31baf367c93f7cad2963a7cd"],
  ["tencent/Hy4-preview", "hy4-preview", { input: 0.834, output: 2.501, cached: 0.042 }, "01c9f1ae6c4369dbe121335f7a07791ebdf0b814266c5d034036c913dba9a07c"],
  ["zai-org/GLM-4.5-Air", "glm-4-5-air", { input: 0.14, output: 0.86 }, "c6962bd4d2f73b9124fd131920d575148bc1c4019ffc3637805f8cef66cfc01b"],
  ["zai-org/GLM-5.2", "glm-5-2", { input: 1.302, output: 4.092, cached: 0.26 }, "97e7137608deb4831b0b1ac03aa5c0992d0bd1a19107ebe53f747d69e26e5fd3"],
  ["zai-org/GLM-5V-Turbo", "glm-5v-turbo", { input: 1.2, output: 4, cached: 0.24 }, "a06f897c4e7407e1de2f9e1512cf5a071168573c1a765d6d40cf9fe6fcc9e811"],
];

// These five cards publish exact max_tokens ceilings in their request schema.
// The Qwen card also spells out the exact context length in its description.
const primaryLimits = {
  "deepseek-ai/DeepSeek-V4.1-Flash-1017": { maxOutput: 393216 },
  "MiniMaxAI/MiniMax-M3.1-Flash": { maxOutput: 131072 },
  "moonshotai/Kimi-K3.1-Pro": { maxOutput: 262144 },
  "Qwen/Qwen3.8-27B": { maxOutput: 262144, contextWindow: 262144 },
  "tencent/Hy4-preview": { maxOutput: 262144 },
};

export const siliconFlowTariffs = rows.map(([id, slug, pricing, sha256]) => ({
  provider: "siliconflow", retainPrevious: true, preserveCatalogHistory: true,
  source: { url: `https://www.siliconflow.com/models/${slug}`, sha256, verifiedAtUtc: "2026-12-06T09:29:53.006Z" },
  documentation: "https://www.siliconflow.com/pricing",
  ...(Object.hasOwn(primaryLimits, id) && {
    capabilities: primaryLimits[id],
    limits: { unverifiedCapabilityFields: primaryLimits[id].contextWindow ? ["maxInput"] : ["maxInput", "contextWindow"] },
  }),
  note: "SiliconFlow international serverless text token rates in USD per million. Cache writes have no published token tariff.",
  models: { [id]: pricing },
}));
