// Generated from a complete, hash-verified models.dev v1 observation.
// Run scripts/import-modelsdev-pricing.mjs with the recorded source evidence.
// No entitlement, currency conversion, modality billing, or invoice is inferred.
export default {
  "format": "kitsune-modelsdev-pricing-observation-v2",
  "source": {
    "url": "https://models.dev/api.json",
    "snapshotDate": "2026-12-22",
    "verifiedAtUtc": "2026-12-22T16:49:33.000Z",
    "sha256": "5509bd16af0353f1d5e9b9a7d366093fac92a5c0752d9b15284da53ee580329d",
    "retrieval": "validated-https-response"
  },
  "products": {
    "openai": "openai",
    "anthropic": "anthropic",
    "gemini": "google",
    "deepseek": "deepseek",
    "xai": "xai",
    "mistral": "mistral",
    "groq": "groq",
    "cohere": "cohere",
    "openrouter": "openrouter",
    "vercel-ai-gateway": "vercel",
    "chutes": "chutes",
    "cloudflare-ai": "cloudflare-workers-ai",
    "together": "togetherai",
    "fireworks": "fireworks-ai",
    "nebius": "nebius",
    "cerebras": "cerebras",
    "siliconflow": "siliconflow",
    "xiaomi-mimo": "xiaomi",
    "venice": "venice",
    "github": "github-copilot",
    "glm": "zai-coding-plan",
    "glm-cn": "zhipuai-coding-plan",
    "nvidia": "nvidia",
    "ollama": "ollama-cloud",
    "alicode-intl": "alibaba-coding-plan",
    "alicode": "alibaba-coding-plan-cn",
    "alitp-intl": "alibaba-token-plan",
    "kimi": "kimi-code-plan-cn",
    "alims-intl": "alibaba",
    "kilo-gateway": "kilo",
    "clinepass": "cline-pass",
    "minimax": "minimax",
    "minimax-cn": "minimax-cn",
    "morph": "morph",
    "opencode-zen": "opencode",
    "opencode-go": "opencode-go",
    "paraloncloud": "paraloncloud",
    "perplexity": "perplexity",
    "perplexity-agent": "perplexity-agent",
    "poolside": "poolside",
    "sambanova": "sambanova",
    "tokenrouter": "tokenrouter",
    "vertex": "google-vertex",
    "vertex-partner": "google-vertex",
    "kimchi": "kimchi",
    "volcengine-ark": "volcengine-coding-plan"
  },
  "references": {
    "openai": {
      "gpt-daybreak-red-latest": {
        "cost": {
          "input": 12.5,
          "output": 75,
          "cache_read": 1.25,
          "cache_write": 15.625
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.4,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.4,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-4o-mini": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6.3-astra": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10,
          "input_audio": 8,
          "tiers": [
            {
              "input": 16,
              "output": 60,
              "cache_read": 0.8,
              "cache_write": 20,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 16,
            "output": 60,
            "cache_read": 0.8,
            "cache_write": 20
          }
        },
        "input": [
          "text",
          "image",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.4-pro": {
        "cost": {
          "input": 30,
          "output": 180,
          "tiers": [
            {
              "input": 60,
              "output": 270,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 60,
            "output": 270
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-4o": {
        "cost": {
          "input": 2.5,
          "output": 10,
          "cache_read": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6-astra": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5,
          "tiers": [
            {
              "input": 20,
              "output": 75,
              "cache_read": 2,
              "cache_write": 25,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 20,
            "output": 75,
            "cache_read": 2,
            "cache_write": 25
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6.2-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.2,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.2,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.4": {
        "cost": {
          "input": 2.5,
          "output": 15,
          "cache_read": 0.25,
          "tiers": [
            {
              "input": 5,
              "output": 22.5,
              "cache_read": 0.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 5,
            "output": 22.5,
            "cache_read": 0.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6.2-sol-healthcare": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.2,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.2,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.6-sol": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5,
          "cache_write": 6.25,
          "tiers": [
            {
              "input": 10,
              "output": 45,
              "cache_read": 1,
              "cache_write": 12.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 10,
            "output": 45,
            "cache_read": 1,
            "cache_write": 12.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.6-terra": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-4o-2024-08-06": {
        "cost": {
          "input": 2.5,
          "output": 10,
          "cache_read": 1.25
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.2": {
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.6": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5,
          "cache_write": 6.25,
          "tiers": [
            {
              "input": 10,
              "output": 45,
              "cache_read": 1,
              "cache_write": 12.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 10,
            "output": 45,
            "cache_read": 1,
            "cache_write": 12.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6.2-astra": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10,
          "tiers": [
            {
              "input": 16,
              "output": 60,
              "cache_read": 0.8,
              "cache_write": 20,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 16,
            "output": 60,
            "cache_read": 0.8,
            "cache_write": 20
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6-astra-healthcare": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "tiers": [
            {
              "input": 20,
              "output": 75,
              "cache_read": 2,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 20,
            "output": 75,
            "cache_read": 2
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.6-luna": {
        "cost": {
          "input": 0.2,
          "output": 1.2,
          "cache_read": 0.02,
          "cache_write": 0.25,
          "tiers": [
            {
              "input": 0.4,
              "output": 1.8,
              "cache_read": 0.04,
              "cache_write": 0.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.4,
            "output": 1.8,
            "cache_read": 0.04,
            "cache_write": 0.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.2-pro": {
        "cost": {
          "input": 21,
          "output": 168
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-4.1-mini": {
        "cost": {
          "input": 0.4,
          "output": 1.6,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-daybreak-blue-latest": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5,
          "cache_write": 6.25,
          "tiers": [
            {
              "input": 10,
              "output": 45,
              "cache_read": 1,
              "cache_write": 12.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 10,
            "output": 45,
            "cache_read": 1,
            "cache_write": 12.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6.3-astra-healthcare": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10,
          "tiers": [
            {
              "input": 16,
              "output": 60,
              "cache_read": 0.8,
              "cache_write": 20,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 16,
            "output": 60,
            "cache_read": 0.8,
            "cache_write": 20
          }
        },
        "input": [
          "text",
          "image",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.4-mini": {
        "cost": {
          "input": 0.75,
          "output": 4.5,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.3-codex": {
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6.2-astra-healthcare": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10,
          "tiers": [
            {
              "input": 16,
              "output": 60,
              "cache_read": 0.8,
              "cache_write": 20,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 16,
            "output": 60,
            "cache_read": 0.8,
            "cache_write": 20
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6-luna-healthcare": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125,
          "tiers": [
            {
              "input": 0.2,
              "output": 0.75,
              "cache_read": 0.02,
              "cache_write": 0.25,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.2,
            "output": 0.75,
            "cache_read": 0.02,
            "cache_write": 0.25
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-4.1": {
        "cost": {
          "input": 2,
          "output": 8,
          "cache_read": 0.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6.1-sol-healthcare": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.2,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.2
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "text-embedding-3-small": {
        "cost": {
          "input": 0.02,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6.1-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.2,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.2,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6-luna": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125,
          "tiers": [
            {
              "input": 0.2,
              "output": 0.75,
              "cache_read": 0.02,
              "cache_write": 0.25,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.2,
            "output": 0.75,
            "cache_read": 0.02,
            "cache_write": 0.25
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6.1-terra": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.05,
          "cache_write": 1.25,
          "tiers": [
            {
              "input": 2,
              "output": 7.5,
              "cache_read": 0.1,
              "cache_write": 2.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 2,
            "output": 7.5,
            "cache_read": 0.1,
            "cache_write": 2.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.4-nano": {
        "cost": {
          "input": 0.2,
          "output": 1.25,
          "cache_read": 0.02
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.5-pro": {
        "cost": {
          "input": 30,
          "output": 180,
          "tiers": [
            {
              "input": 60,
              "output": 270,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 60,
            "output": 270
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "text-embedding-ada-002": {
        "cost": {
          "input": 0.1,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.1": {
        "cost": {
          "input": 1.25,
          "output": 10,
          "cache_read": 0.125
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6.1-terra-healthcare": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.05,
          "cache_write": 1.25,
          "tiers": [
            {
              "input": 2,
              "output": 7.5,
              "cache_read": 0.1,
              "cache_write": 2.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 2,
            "output": 7.5,
            "cache_read": 0.1,
            "cache_write": 2.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.5": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 10,
              "output": 45,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 10,
            "output": 45,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-4o-2024-11-20": {
        "cost": {
          "input": 2.5,
          "output": 10,
          "cache_read": 1.25
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "text-embedding-3-large": {
        "cost": {
          "input": 0.13,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    },
    "anthropic": {
      "claude-opus-4-8": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-5-6": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-haiku-5-5": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125,
          "tiers": [
            {
              "input": 0.5,
              "output": 2.5,
              "cache_read": 0.05,
              "cache_write": 0.625,
              "tier": {
                "type": "context",
                "size": 100000
              }
            }
          ]
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-haiku-4-5-20251001": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.1,
          "cache_write": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-sonnet-5": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-fable-5": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-sonnet-5-6": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-4-5": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-5": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-fable-5-2": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.2,
          "cache_write": 10
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-4-5-20251101": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-haiku-4-5": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.1,
          "cache_write": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-4-7": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-4-6": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-sonnet-5-5": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-fable-5-1": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 0.25,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-sonnet-4-6": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3.75
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-5-5": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      }
    },
    "gemini": {
      "gemini-4-neon": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.15,
          "input_audio": 3
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-4-hydrogen": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.075,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-2.5-flash-lite": {
        "cost": {
          "input": 0.1,
          "output": 0.4,
          "cache_read": 0.01,
          "input_audio": 0.3
        },
        "input": [
          "text",
          "image",
          "audio",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "deep-research-max-preview-04-2026": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "gemini-3.1-flash-tts-preview": {
        "cost": {
          "input": 1,
          "output": 20
        },
        "input": [
          "text"
        ],
        "output": [
          "audio"
        ]
      },
      "gemini-3-pro-image": {
        "cost": {
          "input": 2,
          "output": 12
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "gemini-3.1-flash-image": {
        "cost": {
          "input": 0.5,
          "output": 3
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "gemma-4-31b-it": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deep-research-preview-04-2026": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "gemini-3.1-flash-lite-image": {
        "cost": {
          "input": 0.25,
          "output": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "gemini-2.5-pro": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "audio",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-helium": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.075,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-4-carbon": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "input_audio": 4
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-4-argon": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "input_audio": 4
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.1-pro-preview-customtools": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.8-flash": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-embedding-001": {
        "cost": {
          "input": 0.15,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.1-flash-live-preview": {
        "cost": {
          "input": 0.75,
          "output": 4.5,
          "input_audio": 3,
          "output_audio": 12
        },
        "input": [
          "text",
          "image",
          "video",
          "audio"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "gemini-3.5-flash-lite": {
        "cost": {
          "input": 0.3,
          "output": 2.5,
          "cache_read": 0.03,
          "input_audio": 0.3
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-flash-lite-latest": {
        "cost": {
          "input": 0.3,
          "output": 2.5,
          "cache_read": 0.03,
          "input_audio": 0.3
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-embedding-2": {
        "cost": {
          "input": 0.2,
          "output": 0,
          "input_audio": 6.5
        },
        "input": [
          "text",
          "image",
          "audio",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.6-flash": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.1-pro-preview": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.1-flash-lite": {
        "cost": {
          "input": 0.25,
          "output": 1.5,
          "cache_read": 0.025,
          "input_audio": 0.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.7-flash": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-2.5-flash-image": {
        "cost": {
          "input": 0.3,
          "output": 2.5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "gemma-4-26b-a4b-it": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3-flash-preview": {
        "cost": {
          "input": 0.5,
          "output": 3,
          "cache_read": 0.05,
          "input_audio": 1
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-flash-latest": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.5-live-translate-preview": {
        "cost": {
          "input": 3.5,
          "output": 21,
          "input_audio": 3.5,
          "output_audio": 21
        },
        "input": [
          "audio"
        ],
        "output": [
          "audio",
          "text"
        ]
      },
      "gemini-pro-latest": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-2.5-pro-preview-tts": {
        "cost": {
          "input": 1,
          "output": 20
        },
        "input": [
          "text"
        ],
        "output": [
          "audio"
        ]
      },
      "gemini-3.5-flash": {
        "cost": {
          "input": 1.5,
          "output": 9,
          "cache_read": 0.15,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-2.5-flash-preview-tts": {
        "cost": {
          "input": 0.5,
          "output": 10
        },
        "input": [
          "text"
        ],
        "output": [
          "audio"
        ]
      },
      "gemini-2.5-flash": {
        "cost": {
          "input": 0.3,
          "output": 2.5,
          "cache_read": 0.03,
          "input_audio": 0.3
        },
        "input": [
          "text",
          "image",
          "audio",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      }
    },
    "deepseek": {
      "deepseek-v4-flash-vision-exp": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "reasoning": 0.6,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "reasoning": 0.6,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "reasoning": 0.6,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-pro": {
        "cost": {
          "input": 0.66,
          "output": 1.98,
          "reasoning": 1.98,
          "cache_read": 0.022
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    },
    "xai": {
      "grok-4.6": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "grok-4.7": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "grok-4.20-0309-non-reasoning": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 2.5,
              "output": 5,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 2.5,
            "output": 5,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "grok-4.20-0309-reasoning": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 2.5,
              "output": 5,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 2.5,
            "output": 5,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "grok-4.20-multi-agent-0309": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 2.5,
              "output": 5,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 2.5,
            "output": 5,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "grok-4.3": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 2.5,
              "output": 5,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 2.5,
            "output": 5,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "grok-4.5": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.3,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 0.6,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 0.6
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      }
    },
    "mistral": {
      "ministral-3b-latest": {
        "cost": {
          "input": 0.1,
          "output": 0.1,
          "cache_read": 0.01
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-1-flash-1017": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.007
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistral-5-flash": {
        "cost": {
          "input": 0.21,
          "output": 0.6,
          "cache_read": 0.025
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "zai-glm-5-4": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.18
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "codestral-latest": {
        "cost": {
          "input": 0.3,
          "output": 0.9,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mistral-large-4": {
        "cost": {
          "input": 0.7,
          "output": 2.1,
          "cache_read": 0.07
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mistral-medium-latest": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "ministral-14b-2512": {
        "cost": {
          "input": 0.2,
          "output": 0.2,
          "cache_read": 0.02
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "magistral-medium-latest": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "zai-glm-5-3": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.14
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "mistral-5-nano": {
        "cost": {
          "input": 0.105,
          "output": 0.3,
          "cache_read": 0.0125
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mistral-medium-2604": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "ministral-8b-latest": {
        "cost": {
          "input": 0.15,
          "output": 0.15,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "codestral-2508": {
        "cost": {
          "input": 0.3,
          "output": 0.9,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mistral-large-2512": {
        "cost": {
          "input": 0.5,
          "output": 1.5,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mistral-embed": {
        "cost": {
          "input": 0.1,
          "output": 0,
          "cache_read": 0.01
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "mistral-small-latest": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mistral-small-2603": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "voxtral-small-latest": {
        "cost": {
          "input": 0.1,
          "output": 0.3,
          "cache_read": 0.01
        },
        "input": [
          "text",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "ministral-3b-2512": {
        "cost": {
          "input": 0.1,
          "output": 0.1,
          "cache_read": 0.01
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mistral-large-latest": {
        "cost": {
          "input": 0.7,
          "output": 2.1,
          "cache_read": 0.07
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "ministral-8b-2512": {
        "cost": {
          "input": 0.15,
          "output": 0.15,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "zai-glm-5-3-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "ministral-14b-latest": {
        "cost": {
          "input": 0.2,
          "output": 0.2,
          "cache_read": 0.02
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "voxtral-small-2507": {
        "cost": {
          "input": 0.1,
          "output": 0.3,
          "cache_read": 0.01
        },
        "input": [
          "text",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      }
    },
    "groq": {
      "allam-2-7b": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.8-27b": {
        "cost": {
          "input": 0.8,
          "output": 4
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "meta-llama/llama-prompt-guard-2-86m": {
        "cost": {
          "input": 0.04,
          "output": 0.04
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "meta-llama/llama-prompt-guard-2-22m": {
        "cost": {
          "input": 0.03,
          "output": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-oss-safeguard-20b": {
        "cost": {
          "input": 0.17,
          "output": 0.36,
          "cache_read": 0.09
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-oss-120b": {
        "cost": {
          "input": 0.33,
          "output": 0.71,
          "cache_read": 0.17
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-oss-20b": {
        "cost": {
          "input": 0.17,
          "output": 0.36,
          "cache_read": 0.09
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    },
    "cohere": {
      "north-small-translate-09-2026": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "command-r-08-2024": {
        "cost": {
          "input": 0.15,
          "output": 0.6
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "command-a-plus-05-2026": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "command-r-plus-08-2024": {
        "cost": {
          "input": 2.5,
          "output": 10
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "north-mini-code-1.0": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "command-a-translate-08-2025": {
        "cost": {
          "input": 2.5,
          "output": 10
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "c4ai-aya-expanse-32b": {
        "cost": {
          "input": 0.5,
          "output": 1.5
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "north-small-translate-1.0": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "north-mini-code-1-0": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "command-a-03-2025": {
        "cost": {
          "input": 2.5,
          "output": 10
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "command-r7b-arabic-02-2025": {
        "cost": {
          "input": 0.0375,
          "output": 0.15
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "command-a-vision-07-2025": {
        "cost": {
          "input": 2.5,
          "output": 10
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "command-r7b-12-2024": {
        "cost": {
          "input": 0.0375,
          "output": 0.15
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "command-a-reasoning-08-2025": {
        "cost": {
          "input": 2.5,
          "output": 10
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    },
    "openrouter": {
      "inference-net/schematron-v2-small": {
        "cost": {
          "input": 0.05,
          "output": 0.23,
          "cache_read": 0.05
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "inference-net/schematron-v2-turbo": {
        "cost": {
          "input": 0.03,
          "output": 0.15,
          "cache_read": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-4-neon": {
        "cost": {
          "input": 3,
          "output": 15,
          "reasoning": 15,
          "cache_read": 0.15,
          "input_audio": 3
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemma-3-4b-it": {
        "cost": {
          "input": 0.04,
          "output": 0.05,
          "cache_read": 0.02
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemma-4-26b-a4b-it:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-4-hydrogen": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "reasoning": 7.5,
          "cache_read": 0.075,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-2.5-flash-lite": {
        "cost": {
          "input": 0.1,
          "output": 0.4,
          "reasoning": 0.4,
          "cache_read": 0.01,
          "cache_write": 0.083333,
          "input_audio": 0.3
        },
        "input": [
          "text",
          "image",
          "audio",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3-pro-image": {
        "cost": {
          "input": 2,
          "output": 12,
          "reasoning": 12,
          "cache_read": 0.2,
          "cache_write": 0.375,
          "input_audio": 2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "google/gemma-4-31b-it:tee": {
        "cost": {
          "input": 0.096,
          "output": 0.296,
          "cache_read": 0.05664
        },
        "input": [
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "google/lyria-4": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "audio"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "google/gemini-3.1-flash-image-preview": {
        "cost": {
          "input": 0.5,
          "output": 3
        },
        "input": [
          "image",
          "text"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "google/gemini-3.1-flash-image": {
        "cost": {
          "input": 0.5,
          "output": 3
        },
        "input": [
          "image",
          "text"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "google/gemma-4-31b-it:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemma-4-31b-it": {
        "cost": {
          "input": 0.2,
          "output": 0.4
        },
        "input": [
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3-pro-image-preview": {
        "cost": {
          "input": 2,
          "output": 12,
          "reasoning": 12,
          "cache_read": 0.2,
          "cache_write": 0.375,
          "input_audio": 2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "google/gemini-3.1-flash-lite-image": {
        "cost": {
          "input": 0.25,
          "output": 1.5
        },
        "input": [
          "image",
          "text"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "google/gemma-3-12b-it": {
        "cost": {
          "input": 0.05,
          "output": 0.15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemma-3-27b-it": {
        "cost": {
          "input": 0.08,
          "output": 0.16
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-helium": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "reasoning": 7.5,
          "cache_read": 0.075,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-nano-banana-2.1": {
        "cost": {
          "input": 1.5,
          "output": 7.5
        },
        "input": [
          "image",
          "text"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "google/gemini-4-carbon": {
        "cost": {
          "input": 4,
          "output": 20,
          "reasoning": 20,
          "cache_read": 0.2,
          "input_audio": 4
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-4-argon": {
        "cost": {
          "input": 4,
          "output": 20,
          "reasoning": 20,
          "cache_read": 0.2,
          "input_audio": 4
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.1-pro-preview-customtools": {
        "cost": {
          "input": 2,
          "output": 12,
          "reasoning": 12,
          "cache_read": 0.2,
          "cache_write": 0.375,
          "input_audio": 2,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.8-flash": {
        "cost": {
          "input": 0.75,
          "output": 3.75,
          "reasoning": 3.75,
          "cache_read": 0.075,
          "cache_write": 0.041667,
          "input_audio": 0.75
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-omni-1.2-flash": {
        "cost": {
          "input": 1.5,
          "output": 9
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text",
          "video"
        ]
      },
      "google/gemini-3.5-flash-lite": {
        "cost": {
          "input": 0.3,
          "output": 2.5,
          "reasoning": 2.5,
          "cache_read": 0.03,
          "cache_write": 0.083333,
          "input_audio": 0.3
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemma-2-27b-it": {
        "cost": {
          "input": 0.65,
          "output": 0.65
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.6-flash": {
        "cost": {
          "input": 0.75,
          "output": 3.75,
          "reasoning": 3.75,
          "cache_read": 0.075,
          "cache_write": 0.041667,
          "input_audio": 0.75
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemma-4-26b-a4b-it:tee": {
        "cost": {
          "input": 0.032,
          "output": 0.117,
          "cache_read": 0.00864
        },
        "input": [
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-omni-1.1-flash": {
        "cost": {
          "input": 1.5,
          "output": 9
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text",
          "video"
        ]
      },
      "google/gemini-2.5-pro-preview": {
        "cost": {
          "input": 1.25,
          "output": 10,
          "reasoning": 10,
          "cache_read": 0.125,
          "cache_write": 0.375,
          "input_audio": 1.25,
          "tiers": [
            {
              "input": 2.5,
              "output": 15,
              "cache_read": 0.25,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 2.5,
            "output": 15,
            "cache_read": 0.25
          }
        },
        "input": [
          "pdf",
          "image",
          "text",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.1-flash-lite-preview": {
        "cost": {
          "input": 0.25,
          "output": 1.5,
          "reasoning": 1.5,
          "cache_read": 0.025,
          "cache_write": 0.083333,
          "input_audio": 0.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.1-pro-preview": {
        "cost": {
          "input": 2,
          "output": 12,
          "reasoning": 12,
          "cache_read": 0.2,
          "cache_write": 0.375,
          "input_audio": 2,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.1-flash-lite": {
        "cost": {
          "input": 0.25,
          "output": 1.5,
          "reasoning": 1.5,
          "cache_read": 0.025,
          "cache_write": 0.083333,
          "input_audio": 0.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.7-flash": {
        "cost": {
          "input": 0.75,
          "output": 3.75,
          "reasoning": 3.75,
          "cache_read": 0.075,
          "cache_write": 0.041667,
          "input_audio": 0.75
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-2.5-flash-image": {
        "cost": {
          "input": 0.3,
          "output": 2.5,
          "cache_read": 0.03,
          "cache_write": 0.083333,
          "input_audio": 1
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "google/gemma-4-26b-a4b-it": {
        "cost": {
          "input": 0.075,
          "output": 0.225,
          "cache_read": 0.0375
        },
        "input": [
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "google/lyria-3-clip-preview": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "google/gemini-nano-banana-3": {
        "cost": {
          "input": 1.5,
          "output": 7.5
        },
        "input": [
          "image",
          "text"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "google/gemini-3-flash-preview": {
        "cost": {
          "input": 0.5,
          "output": 3,
          "reasoning": 3,
          "cache_read": 0.05,
          "cache_write": 0.083333,
          "input_audio": 1
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/lyria-3-pro-preview": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "google/gemini-3.5-flash": {
        "cost": {
          "input": 1.5,
          "output": 9,
          "reasoning": 9,
          "cache_read": 0.15,
          "cache_write": 0.083333,
          "input_audio": 3
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "particle-ai/particle-1:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "particle-ai/particle-1": {
        "cost": {
          "input": 0.07,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-ember": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.004
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-wonder": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-glimmer-1.5": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.04
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-spark-1.3": {
        "cost": {
          "input": 1.25,
          "output": 4.25,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-spark-1.1": {
        "cost": {
          "input": 1.25,
          "output": 4.25,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-glimmer-30b": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.04
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-ember-1.1": {
        "cost": {
          "input": 0.07,
          "output": 0.35,
          "cache_read": 0.002
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-spark-1.2": {
        "cost": {
          "input": 1.25,
          "output": 4.25,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-spark-open": {
        "cost": {
          "input": 1.25,
          "output": 4.25,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "sao10k/l3-lunaris-8b": {
        "cost": {
          "input": 0.04,
          "output": 0.05
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3-super-120b-a12b": {
        "cost": {
          "input": 0.075,
          "output": 0.4
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3.5-lightning": {
        "cost": {
          "input": 0.025,
          "output": 0.1,
          "cache_read": 0.005
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image",
          "video",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3.5-lightning:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3.5-super-vl:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3-ultra-550b-a55b": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3-nano-30b-a3b": {
        "cost": {
          "input": 0.06,
          "output": 0.24,
          "cache_read": 0.012
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3-ultra-550b-a55b:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3.5-super-vl": {
        "cost": {
          "input": 0.15,
          "output": 0.47,
          "cache_read": 0.02
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "perceptron/perceptron-mk1": {
        "cost": {
          "input": 0.15,
          "output": 1.5
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "perceptron/perceptron-mk1.5": {
        "cost": {
          "input": 0.15,
          "output": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "~x-ai/grok-latest": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "scaledown/summarize": {
        "cost": {
          "input": 0.04,
          "output": 0
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "scaledown/toolcall:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "scaledown/extract": {
        "cost": {
          "input": 0.04,
          "output": 0
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "scaledown/toolcall-fast:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "cognitivecomputations/dolphin-mistral-24b-venice-edition": {
        "cost": {
          "input": 0.1,
          "output": 0.45
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "bytedance-seed/seed-2.0-mini": {
        "cost": {
          "input": 0.1,
          "output": 0.4,
          "tiers": [
            {
              "input": 0.2,
              "output": 0.8,
              "tier": {
                "type": "context",
                "size": 128000
              }
            }
          ]
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "bytedance-seed/seed-2-1-turbo": {
        "cost": {
          "input": 0.5,
          "output": 2.5
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "bytedance-seed/seed-2.0-lite": {
        "cost": {
          "input": 0.25,
          "output": 2,
          "tiers": [
            {
              "input": 0.5,
              "output": 4,
              "tier": {
                "type": "context",
                "size": 128000
              }
            }
          ]
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "perplexity/sonar-pro": {
        "cost": {
          "input": 3,
          "output": 15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "perplexity/sonar-reasoning-pro": {
        "cost": {
          "input": 2,
          "output": 8
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "perplexity/sonar": {
        "cost": {
          "input": 1,
          "output": 1
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "perplexity/sonar-pro-search": {
        "cost": {
          "input": 3,
          "output": 15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "perplexity/sonar-deep-research": {
        "cost": {
          "input": 2,
          "output": 8,
          "reasoning": 3
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "motif-technologies/motif-3": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "~anthropic/claude-opus-latest": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "~anthropic/claude-fable-latest": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.2,
          "cache_write": 10
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "~anthropic/claude-sonnet-latest": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "~anthropic/claude-haiku-latest": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125,
          "tiers": [
            {
              "input": 0.5,
              "output": 2.5,
              "cache_read": 0.05,
              "cache_write": 0.625,
              "tier": {
                "type": "context",
                "size": 100000
              }
            }
          ]
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "bytedance/ui-tars-1.5-7b": {
        "cost": {
          "input": 0.1,
          "output": 0.2,
          "cache_read": 0.1
        },
        "input": [
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "recursive/flint-v1.1:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openrouter/free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "juice/juice-1": {
        "cost": {
          "input": 3.2,
          "output": 17.6
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "~google/gemini-helium-latest": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "reasoning": 7.5,
          "cache_read": 0.075,
          "input_audio": 1.5
        },
        "input": [
          "audio",
          "pdf",
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "~google/gemini-flash-latest": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "reasoning": 7.5,
          "cache_read": 0.075,
          "input_audio": 1.5
        },
        "input": [
          "audio",
          "pdf",
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "~google/gemini-neon-latest": {
        "cost": {
          "input": 3,
          "output": 15,
          "reasoning": 15,
          "cache_read": 0.15,
          "input_audio": 3
        },
        "input": [
          "audio",
          "pdf",
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "~google/gemini-pro-latest": {
        "cost": {
          "input": 4,
          "output": 20,
          "reasoning": 20,
          "cache_read": 0.2,
          "input_audio": 4
        },
        "input": [
          "audio",
          "pdf",
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "~google/gemini-carbon-latest": {
        "cost": {
          "input": 4,
          "output": 20,
          "reasoning": 20,
          "cache_read": 0.2,
          "input_audio": 4
        },
        "input": [
          "audio",
          "pdf",
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "nousresearch/hermes-4-405b": {
        "cost": {
          "input": 1,
          "output": 3,
          "cache_read": 0.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "x-ai/grok-4.6": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "x-ai/grok-4.7": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "x-ai/grok-4.20": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 2.5,
              "output": 5,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 2.5,
            "output": 5,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "x-ai/grok-4.20-multi-agent": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 2.5,
              "output": 5,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 2.5,
            "output": 5,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "x-ai/grok-4.3": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 2.5,
              "output": 5,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 2.5,
            "output": 5,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "x-ai/grok-4.5": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.3,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 0.6,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 0.6
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen-plus": {
        "cost": {
          "input": 0.26,
          "output": 0.78,
          "cache_read": 0.052,
          "cache_write": 0.325,
          "tiers": [
            {
              "input": 0.78,
              "output": 2.34,
              "cache_read": 0.156,
              "cache_write": 0.975,
              "tier": {
                "type": "context",
                "size": 256000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.78,
            "output": 2.34,
            "cache_read": 0.156,
            "cache_write": 0.975
          }
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.5-397b-a17b": {
        "cost": {
          "input": 0.45,
          "output": 3,
          "cache_read": 0.22
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-235b-a22b-2507": {
        "cost": {
          "input": 0.14,
          "output": 0.8,
          "cache_read": 0.05
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-coder-next": {
        "cost": {
          "input": 0.12,
          "output": 0.8,
          "cache_read": 0.07
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-vl-30b-a3b-instruct": {
        "cost": {
          "input": 0.15,
          "output": 0.6
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.6-35b-a3b": {
        "cost": {
          "input": 0.12,
          "output": 0.9,
          "cache_read": 0.108
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-vl-8b-instruct": {
        "cost": {
          "input": 0.25,
          "output": 0.75,
          "cache_read": 0.12
        },
        "input": [
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-next-80b-a3b-instruct": {
        "cost": {
          "input": 0.1,
          "output": 1.1,
          "cache_read": 0.07
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen4-35b-a3b": {
        "cost": {
          "input": 0.02,
          "output": 0.15
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.5-27b": {
        "cost": {
          "input": 0.26,
          "output": 2.6
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen-2.5-72b-instruct": {
        "cost": {
          "input": 0.36,
          "output": 0.4
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-vl-235b-a22b-instruct": {
        "cost": {
          "input": 0.21,
          "output": 1.9,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.7-flash": {
        "cost": {
          "input": 0.03,
          "output": 0.13,
          "cache_read": 0.006,
          "cache_write": 0.038,
          "tiers": [
            {
              "input": 0.1,
              "output": 0.4,
              "cache_read": 0.02,
              "cache_write": 0.125,
              "tier": {
                "type": "context",
                "size": 32000
              }
            },
            {
              "input": 0.2,
              "output": 0.8,
              "cache_read": 0.04,
              "cache_write": 0.25,
              "tier": {
                "type": "context",
                "size": 256000
              }
            }
          ]
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen4-35b-a3b:tee": {
        "cost": {
          "input": 0.029,
          "output": 0.175,
          "cache_read": 0.00145
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-coder-30b-a3b-instruct": {
        "cost": {
          "input": 0.15,
          "output": 0.6
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.6-27b:tee": {
        "cost": {
          "input": 0.31,
          "output": 3.04,
          "cache_read": 0.1178
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-32b": {
        "cost": {
          "input": 0.08,
          "output": 0.28
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen4-max": {
        "cost": {
          "input": 1.425,
          "output": 4.275,
          "cache_read": 0.07125,
          "cache_write": 1.78125
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.5-plus-20260420": {
        "cost": {
          "input": 0.3,
          "output": 1.8,
          "cache_write": 0.375,
          "tiers": [
            {
              "input": 0.375,
              "output": 2.25,
              "cache_write": 0.46875,
              "tier": {
                "type": "context",
                "size": 256000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.375,
            "output": 2.25,
            "cache_write": 0.46875
          }
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.8-27b": {
        "cost": {
          "input": 0.06,
          "output": 1.96,
          "cache_read": 0.059
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.8-max-0902": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-coder-flash": {
        "cost": {
          "input": 0.195,
          "output": 0.975,
          "cache_read": 0.039,
          "cache_write": 0.24375,
          "tiers": [
            {
              "input": 0.325,
              "output": 1.625,
              "cache_read": 0.065,
              "cache_write": 0.40625,
              "tier": {
                "type": "context",
                "size": 32000
              }
            },
            {
              "input": 0.52,
              "output": 2.6,
              "cache_read": 0.104,
              "cache_write": 0.65,
              "tier": {
                "type": "context",
                "size": 128000
              }
            }
          ]
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.8-max-prime": {
        "cost": {
          "input": 4,
          "output": 12,
          "cache_read": 0.5
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.5-122b-a10b": {
        "cost": {
          "input": 0.26,
          "output": 2.08
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-coder": {
        "cost": {
          "input": 0.3,
          "output": 1,
          "cache_read": 0.1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.5-plus-02-15": {
        "cost": {
          "input": 0.26,
          "output": 1.56,
          "tiers": [
            {
              "input": 0.325,
              "output": 1.95,
              "tier": {
                "type": "context",
                "size": 256000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.325,
            "output": 1.95
          }
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.5-35b-a3b": {
        "cost": {
          "input": 0.065,
          "output": 0.75,
          "cache_read": 0.0325
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-30b-a3b": {
        "cost": {
          "input": 0.12,
          "output": 0.5
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.5-9b": {
        "cost": {
          "input": 0.085,
          "output": 0.125,
          "cache_read": 0.0765
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.6-plus": {
        "cost": {
          "input": 0.325,
          "output": 1.95,
          "cache_write": 0.40625,
          "tiers": [
            {
              "input": 1.3,
              "output": 3.9,
              "cache_write": 1.625,
              "tier": {
                "type": "context",
                "size": 256000
              }
            }
          ],
          "context_over_200k": {
            "input": 1.3,
            "output": 3.9,
            "cache_write": 1.625
          }
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen2.5-vl-72b-instruct": {
        "cost": {
          "input": 0.8,
          "output": 1,
          "cache_read": 0.4
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-30b-a3b-instruct-2507": {
        "cost": {
          "input": 0.1,
          "output": 0.3,
          "cache_read": 0.1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.8-2.4t-a95b": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.8-omni-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.47,
          "cache_read": 0.016
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.8-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.47,
          "cache_read": 0.016,
          "cache_write": 0.2
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-14b": {
        "cost": {
          "input": 0.12,
          "output": 0.24
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.5-27b:tee": {
        "cost": {
          "input": 0.225,
          "output": 1.88,
          "cache_read": 0.05625
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.8-27b:tee": {
        "cost": {
          "input": 0.04,
          "output": 1.25,
          "cache_read": 0.01632
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.6-27b": {
        "cost": {
          "input": 0.45,
          "output": 3.2,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.5-flash-02-23": {
        "cost": {
          "input": 0.065,
          "output": 0.26
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen-2.5-coder-32b-instruct": {
        "cost": {
          "input": 0.66,
          "output": 1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.6-flash": {
        "cost": {
          "input": 0.1875,
          "output": 1.125,
          "cache_write": 0.234375,
          "tiers": [
            {
              "input": 0.75,
              "output": 3,
              "cache_write": 0.9375,
              "tier": {
                "type": "context",
                "size": 256000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.75,
            "output": 3,
            "cache_write": 0.9375
          }
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.7-max": {
        "cost": {
          "input": 1.475,
          "output": 4.425,
          "cache_read": 0.295,
          "cache_write": 1.84375
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.7-plus": {
        "cost": {
          "input": 0.32,
          "output": 1.28,
          "cache_read": 0.064,
          "cache_write": 0.4,
          "tiers": [
            {
              "input": 0.96,
              "output": 3.84,
              "cache_read": 0.192,
              "cache_write": 1.2,
              "tier": {
                "type": "context",
                "size": 256000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.96,
            "output": 3.84,
            "cache_read": 0.192,
            "cache_write": 1.2
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "~openai/gpt-sol-latest": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.2,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.2,
            "cache_write": 5
          }
        },
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "~openai/gpt-astra-latest": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10,
          "tiers": [
            {
              "input": 16,
              "output": 60,
              "cache_read": 0.8,
              "cache_write": 20,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 16,
            "output": 60,
            "cache_read": 0.8,
            "cache_write": 20
          }
        },
        "input": [
          "pdf",
          "image",
          "text",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "~openai/gpt-mini-latest": {
        "cost": {
          "input": 0.75,
          "output": 4.5,
          "cache_read": 0.075
        },
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "~openai/gpt-luna-latest": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125,
          "tiers": [
            {
              "input": 0.2,
              "output": 0.75,
              "cache_read": 0.02,
              "cache_write": 0.25,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.2,
            "output": 0.75,
            "cache_read": 0.02,
            "cache_write": 0.25
          }
        },
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "~openai/gpt-terra-latest": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.05,
          "cache_write": 1.25,
          "tiers": [
            {
              "input": 2,
              "output": 7.5,
              "cache_read": 0.1,
              "cache_write": 2.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 2,
            "output": 7.5,
            "cache_read": 0.1,
            "cache_write": 2.5
          }
        },
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "baidu/ernie-light-dt-1.0-intl": {
        "cost": {
          "input": 1.13,
          "output": 3.94,
          "cache_read": 0.113
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "baidu/ernie-5.5-flash-preview": {
        "cost": {
          "input": 0.28,
          "output": 1.13,
          "cache_read": 0.028
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nex-agi/nex-ic": {
        "cost": {
          "input": 0.6,
          "output": 2.4,
          "cache_read": 0.012
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "inclusionai/ling-3.2-air": {
        "cost": {
          "input": 0.5,
          "output": 1,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "inclusionai/ling-3.0-flash": {
        "cost": {
          "input": 0.021,
          "output": 0.063,
          "cache_read": 0.0042
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "inclusionai/ling-3.2-flash": {
        "cost": {
          "input": 0.3,
          "output": 0.9,
          "cache_read": 0.06
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "inclusionai/ling-3.1-flash": {
        "cost": {
          "input": 0.075,
          "output": 0.225,
          "cache_read": 0.015
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "inclusionai/lingsante-3.1-air-vl": {
        "cost": {
          "input": 0.12,
          "output": 0.36,
          "cache_read": 0.024
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash-1214": {
        "cost": {
          "input": 0.034,
          "output": 0.46,
          "cache_read": 0.009
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4-flash-vision-exp": {
        "cost": {
          "input": 0.2156,
          "output": 0.6468,
          "cache_read": 0.00686
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash-1017": {
        "cost": {
          "input": 0.098,
          "output": 0.294,
          "cache_read": 0.00294
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4-flash": {
        "cost": {
          "input": 0.09,
          "output": 0.18,
          "cache_read": 0.018
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-chat-v3.1": {
        "cost": {
          "input": 0.25,
          "output": 0.95,
          "cache_read": 0.13
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash-1017:tee": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-chat-v3-0324": {
        "cost": {
          "input": 0.25,
          "output": 1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v3.2": {
        "cost": {
          "input": 0.26,
          "output": 0.38,
          "cache_read": 0.13
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v3.2-exp": {
        "cost": {
          "input": 0.27,
          "output": 0.41
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4-pro-0813": {
        "cost": {
          "input": 0.66,
          "output": 1.98,
          "cache_read": 0.022
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-r1-0528": {
        "cost": {
          "input": 0.5,
          "output": 2.15,
          "cache_read": 0.35
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash-1214:tee": {
        "cost": {
          "input": 0.55,
          "output": 1.4,
          "cache_read": 0.077
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v3.1-terminus": {
        "cost": {
          "input": 0.27,
          "output": 1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-chat": {
        "cost": {
          "input": 0.2574,
          "output": 1.0287
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash": {
        "cost": {
          "input": 0.13,
          "output": 0.59,
          "cache_read": 0.002
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4-flash-0731": {
        "cost": {
          "input": 0.06,
          "output": 0.18,
          "cache_read": 0.015
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4-pro": {
        "cost": {
          "input": 0.888188,
          "output": 1.5082,
          "cache_read": 0.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "tngtech/deepseek-r1t2-chimera": {
        "cost": {
          "input": 1,
          "output": 2.625,
          "cache_read": 0.02
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "ricursiveai/ripple-65b-preview": {
        "cost": {
          "input": 0.2,
          "output": 0.6,
          "cache_read": 0.02
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-4.1": {
        "cost": {
          "input": 15,
          "output": 75,
          "cache_read": 1.5,
          "cache_write": 18.75
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-haiku-4.5": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.1,
          "cache_write": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-5.6": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-5.5": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-sonnet-5": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-fable-5.2": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.2,
          "cache_write": 10
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-fable-5": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-sonnet-5.5": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-sonnet-4.6": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3.75
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-5": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-4.7": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-sonnet-4.5": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3.75
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-4.5": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-4.8": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-4.6": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-sonnet-5.6": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-fable-5.1": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 0.25,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-haiku-5.5": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125,
          "tiers": [
            {
              "input": 0.5,
              "output": 2.5,
              "cache_read": 0.05,
              "cache_write": 0.625,
              "tier": {
                "type": "context",
                "size": 100000
              }
            }
          ]
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "relace/relace-apply-3": {
        "cost": {
          "input": 0.85,
          "output": 1.25
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "relace/relace-search": {
        "cost": {
          "input": 1,
          "output": 3
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "reflection/beam-1.0-501b-a23b": {
        "cost": {
          "input": 0.125,
          "output": 0.4,
          "cache_read": 0.015
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "morph/morph-v3-large": {
        "cost": {
          "input": 0.9,
          "output": 1.9
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "morph/morph-v3-fast": {
        "cost": {
          "input": 0.8,
          "output": 1.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "prime-intellect/intellect-4:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "prime-intellect/intellect-4": {
        "cost": {
          "input": 0.1,
          "output": 0.4,
          "cache_read": 0.01
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "radixark/daisyrose-27b": {
        "cost": {
          "input": 0.2,
          "output": 2.5,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "sakana/fugu-ultra-v2": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 10,
              "output": 45,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 10,
            "output": 45,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "sakana/fugu-max": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "sakana/sakana-namazu": {
        "cost": {
          "input": 1.9,
          "output": 6,
          "cache_read": 0.3
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "sakana/fugu-ultra": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 10,
              "output": 45,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 10,
            "output": 45,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "microsoft/phi-4": {
        "cost": {
          "input": 0.07,
          "output": 0.14
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "aion-labs/aion-3.0-mini": {
        "cost": {
          "input": 0.7,
          "output": 1.4,
          "cache_read": 0.18
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "aion-labs/aion-3.5": {
        "cost": {
          "input": 3,
          "output": 6,
          "cache_read": 0.75
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "aion-labs/aion-rp-llama-3.1-8b": {
        "cost": {
          "input": 0.8,
          "output": 1.6
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "aion-labs/aion-3.5-mini": {
        "cost": {
          "input": 0.7,
          "output": 1.4,
          "cache_read": 0.18
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "aion-labs/aion-2.0": {
        "cost": {
          "input": 0.8,
          "output": 1.6,
          "cache_read": 0.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "aion-labs/aion-3.0": {
        "cost": {
          "input": 3,
          "output": 6,
          "cache_read": 0.75
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "~deepseek/deepseek-pro-latest": {
        "cost": {
          "input": 0.66,
          "output": 1.98,
          "cache_read": 0.022
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "~deepseek/deepseek-flash-latest": {
        "cost": {
          "input": 0.034,
          "output": 0.46,
          "cache_read": 0.009
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "~deepseek/deepseek-v4-flash-latest": {
        "cost": {
          "input": 0.06,
          "output": 0.18,
          "cache_read": 0.015
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "~deepseek/deepseek-flash-latest:tee": {
        "cost": {
          "input": 0.55,
          "output": 1.4,
          "cache_read": 0.077
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "amazon/ergo-1.0": {
        "cost": {
          "input": 1,
          "output": 3,
          "cache_read": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "amazon/nova-micro-v1": {
        "cost": {
          "input": 0.035,
          "output": 0.14
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "amazon/nova-2-lite-v1": {
        "cost": {
          "input": 0.33,
          "output": 2.75
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "amazon/nova-pro-v1": {
        "cost": {
          "input": 0.8,
          "output": 3.2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "amazon/nova-lite-v1": {
        "cost": {
          "input": 0.06,
          "output": 0.24
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "amazon/ergo-1.0:tee": {
        "cost": {
          "input": 0.85,
          "output": 2.65,
          "cache_read": 0.028475
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "rekaai/reka-edge": {
        "cost": {
          "input": 0.1,
          "output": 0.1
        },
        "input": [
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "rekaai/reka-flash-3": {
        "cost": {
          "input": 0.1,
          "output": 0.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "writer/palmyra-x5": {
        "cost": {
          "input": 0.6,
          "output": 6
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "ibm-granite/granite-4.2-8b": {
        "cost": {
          "input": 0.06,
          "output": 0.15,
          "cache_read": 0.015
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "meta-llama/llama-4-maverick": {
        "cost": {
          "input": 0.35,
          "output": 1,
          "cache_read": 0.17
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "meta-llama/llama-3.1-70b-instruct": {
        "cost": {
          "input": 0.72,
          "output": 0.72
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "meta-llama/llama-guard-4-12b": {
        "cost": {
          "input": 0.18,
          "output": 0.18
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "meta-llama/llama-3.2-3b-instruct": {
        "cost": {
          "input": 0.05,
          "output": 0.33
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "meta-llama/llama-4-scout": {
        "cost": {
          "input": 0.1,
          "output": 0.3
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "meta-llama/llama-3.1-8b-instruct": {
        "cost": {
          "input": 0.05,
          "output": 0.08,
          "cache_read": 0.025
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "meta-llama/llama-3.3-70b-instruct": {
        "cost": {
          "input": 0.59,
          "output": 0.79,
          "cache_read": 0.295
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "kt/midm-k-3.0-pro": {
        "cost": {
          "input": 0.2,
          "output": 0.8,
          "cache_read": 0.04
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "upstage/solar-pro-4-contributor": {
        "cost": {
          "input": 0.09,
          "output": 0.36,
          "cache_read": 0.018
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "upstage/solar-pro4": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "upstage/solar-mini-4-5": {
        "cost": {
          "input": 0.03,
          "output": 0.12,
          "cache_read": 0.003
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "stepfun/step-5": {
        "cost": {
          "input": 1,
          "output": 2.7,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "stepfun/step-3.7-flash": {
        "cost": {
          "input": 0.2,
          "output": 1.15,
          "cache_read": 0.04
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/mistral-5-flash": {
        "cost": {
          "input": 0.084,
          "output": 0.24,
          "cache_read": 0.01
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/mistral-small-24b-instruct-2501": {
        "cost": {
          "input": 0.05,
          "output": 0.08
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/ministral-14b-2512": {
        "cost": {
          "input": 0.2,
          "output": 0.2,
          "cache_read": 0.02
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/pixtral-large-2502": {
        "cost": {
          "input": 2,
          "output": 6
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/mistral-5-nano": {
        "cost": {
          "input": 0.042,
          "output": 0.12,
          "cache_read": 0.005
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/mistral-medium-3-5": {
        "cost": {
          "input": 1.5,
          "output": 7.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/codestral-2508": {
        "cost": {
          "input": 0.3,
          "output": 0.9,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/mistral-large-2512": {
        "cost": {
          "input": 0.5,
          "output": 1.5,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/mistral-large-4-0": {
        "cost": {
          "input": 0.7,
          "output": 2.1,
          "cache_read": 0.07
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/mistral-nemo": {
        "cost": {
          "input": 0.029,
          "output": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/mistral-small-3.2-24b-instruct": {
        "cost": {
          "input": 0.075,
          "output": 0.2
        },
        "input": [
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/voxtral-small-24b-2507": {
        "cost": {
          "input": 0.1,
          "output": 0.3,
          "cache_read": 0.01
        },
        "input": [
          "text",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/mistral-small-2603": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/ministral-3b-2512": {
        "cost": {
          "input": 0.1,
          "output": 0.1,
          "cache_read": 0.01
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/ministral-8b-2512": {
        "cost": {
          "input": 0.15,
          "output": 0.15,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/mistral-small-3.1-24b-instruct": {
        "cost": {
          "input": 0.351,
          "output": 0.555
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "xiaomi/mimo-v2.6-flash": {
        "cost": {
          "input": 0.14,
          "output": 0.28,
          "cache_read": 0.0028
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "xiaomi/mimo-v2.6-pro": {
        "cost": {
          "input": 0.435,
          "output": 0.87,
          "cache_read": 0.0036
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "xiaomi/mimo-v2.6-flash-mopd": {
        "cost": {
          "input": 0.5,
          "output": 1,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "xiaomi/mimo-v2.6-pro-ultraspeed": {
        "cost": {
          "input": 4.35,
          "output": 8.7,
          "cache_read": 0.036
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "elorian/glimpse": {
        "cost": {
          "input": 0.6,
          "output": 3,
          "cache_read": 0.06
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k3": {
        "cost": {
          "input": 0.192,
          "output": 15.9,
          "cache_read": 0.182
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k2.6": {
        "cost": {
          "input": 0.65,
          "output": 3.41,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k3.1-pro:tee": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.4
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k2.5": {
        "cost": {
          "input": 0.6,
          "output": 3,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k2.7-code": {
        "cost": {
          "input": 0.63,
          "output": 3.5,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k3:tee": {
        "cost": {
          "input": 1.85,
          "output": 9.5,
          "cache_read": 0.140045
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k3.1-pro": {
        "cost": {
          "input": 0.2298,
          "output": 8.991,
          "cache_read": 0.17205
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "fireworks/ember-1": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "tencent/hy4": {
        "cost": {
          "input": 0.417,
          "output": 1.2505,
          "cache_read": 0.021
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "tencent/hy-mt2-30b-a3b": {
        "cost": {
          "input": 0.074,
          "output": 0.295
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "tencent/hy-mt2-1.8b": {
        "cost": {
          "input": 0.044,
          "output": 0.177
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "tencent/hy-mt2-7b": {
        "cost": {
          "input": 0.074,
          "output": 0.295
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "tencent/hy4-flash": {
        "cost": {
          "input": 0.07,
          "output": 0.281,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "~moonshotai/kimi-pro-latest": {
        "cost": {
          "input": 0.2298,
          "output": 8.991,
          "cache_read": 0.17205
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "~moonshotai/kimi-latest:tee": {
        "cost": {
          "input": 1.85,
          "output": 9.5,
          "cache_read": 0.140045
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "~moonshotai/kimi-pro-latest:tee": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.4
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "~moonshotai/kimi-latest": {
        "cost": {
          "input": 0.192,
          "output": 15.9,
          "cache_read": 0.182
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "subquadratic/subq-savant-1.5": {
        "cost": {
          "input": 0.05,
          "output": 0.25,
          "cache_read": 0.005
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.6-terra-pro": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.1-codex-max": {
        "cost": {
          "input": 1.25,
          "output": 10,
          "cache_read": 0.125
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.2-astra-pro": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10,
          "tiers": [
            {
              "input": 16,
              "output": 60,
              "cache_read": 0.8,
              "cache_write": 20,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 16,
            "output": 60,
            "cache_read": 0.8,
            "cache_write": 20
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4o-mini-2024-07-18": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.4,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.4,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-oss-safeguard-20b": {
        "cost": {
          "input": 0.17,
          "output": 0.36,
          "cache_read": 0.09
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4o-mini": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5": {
        "cost": {
          "input": 1.25,
          "output": 10,
          "cache_read": 0.125
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.1-codex": {
        "cost": {
          "input": 1.25,
          "output": 10,
          "cache_read": 0.13
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.3-astra": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10,
          "tiers": [
            {
              "input": 16,
              "output": 60,
              "cache_read": 0.8,
              "cache_write": 20,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 16,
            "output": 60,
            "cache_read": 0.8,
            "cache_write": 20
          }
        },
        "input": [
          "text",
          "image",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.4-pro": {
        "cost": {
          "input": 30,
          "output": 180,
          "tiers": [
            {
              "input": 60,
              "output": 270,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 60,
            "output": 270
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4o": {
        "cost": {
          "input": 2.5,
          "output": 10,
          "cache_read": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-astra": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5,
          "tiers": [
            {
              "input": 20,
              "output": 75,
              "cache_read": 2,
              "cache_write": 25,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 20,
            "output": 75,
            "cache_read": 2,
            "cache_write": 25
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5-mini": {
        "cost": {
          "input": 0.25,
          "output": 2,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.1-sol-pro": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.2,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.2,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.2-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.2,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.2,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.4": {
        "cost": {
          "input": 2.5,
          "output": 15,
          "cache_read": 0.25,
          "tiers": [
            {
              "input": 5,
              "output": 22.5,
              "cache_read": 0.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 5,
            "output": 22.5,
            "cache_read": 0.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.4-image-2": {
        "cost": {
          "input": 8,
          "output": 15,
          "cache_read": 2
        },
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "image",
          "text"
        ]
      },
      "openai/gpt-audio-mini": {
        "cost": {
          "input": 0.6,
          "output": 2.4,
          "input_audio": 0.6,
          "output_audio": 2.4
        },
        "input": [
          "text",
          "audio"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "openai/gpt-5.6-sol": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5,
          "cache_write": 6.25,
          "tiers": [
            {
              "input": 10,
              "output": 45,
              "cache_read": 1,
              "cache_write": 12.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 10,
            "output": 45,
            "cache_read": 1,
            "cache_write": 12.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.6-terra": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4o-2024-08-06": {
        "cost": {
          "input": 2.5,
          "output": 10,
          "cache_read": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-oss-120b": {
        "cost": {
          "input": 0.09,
          "output": 0.36
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.2": {
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        },
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.6-luna-pro": {
        "cost": {
          "input": 0.2,
          "output": 1.2,
          "cache_read": 0.02,
          "cache_write": 0.25,
          "tiers": [
            {
              "input": 0.4,
              "output": 1.8,
              "cache_read": 0.04,
              "cache_write": 0.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.4,
            "output": 1.8,
            "cache_read": 0.04,
            "cache_write": 0.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.2-astra": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10,
          "tiers": [
            {
              "input": 16,
              "output": 60,
              "cache_read": 0.8,
              "cache_write": 20,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 16,
            "output": 60,
            "cache_read": 0.8,
            "cache_write": 20
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.6-luna": {
        "cost": {
          "input": 0.2,
          "output": 1.2,
          "cache_read": 0.02,
          "cache_write": 0.25,
          "tiers": [
            {
              "input": 0.4,
              "output": 1.8,
              "cache_read": 0.04,
              "cache_write": 0.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.4,
            "output": 1.8,
            "cache_read": 0.04,
            "cache_write": 0.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.2-sol-pro": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.2,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.2,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.2-pro": {
        "cost": {
          "input": 21,
          "output": 168
        },
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-astra-pro": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5,
          "tiers": [
            {
              "input": 20,
              "output": 75,
              "cache_read": 2,
              "cache_write": 25,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 20,
            "output": 75,
            "cache_read": 2,
            "cache_write": 25
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4.1-mini": {
        "cost": {
          "input": 0.4,
          "output": 1.6,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.6-sol-pro": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5,
          "cache_write": 6.25,
          "tiers": [
            {
              "input": 10,
              "output": 45,
              "cache_read": 1,
              "cache_write": 12.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 10,
            "output": 45,
            "cache_read": 1,
            "cache_write": 12.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4.1-nano": {
        "cost": {
          "input": 0.1,
          "output": 0.4,
          "cache_read": 0.03
        },
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-chat-latest": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-audio": {
        "cost": {
          "input": 2.5,
          "output": 10,
          "input_audio": 32,
          "output_audio": 64
        },
        "input": [
          "text",
          "audio"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "openai/gpt-5.4-mini": {
        "cost": {
          "input": 0.75,
          "output": 4.5,
          "cache_read": 0.075
        },
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.2-codex": {
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-oss-20b": {
        "cost": {
          "input": 0.03,
          "output": 0.13,
          "cache_read": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.3-codex": {
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-sol-pro": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.4,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.4,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4o-2024-05-13": {
        "cost": {
          "input": 5,
          "output": 15
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4.1": {
        "cost": {
          "input": 2,
          "output": 8,
          "cache_read": 0.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.1-terra-pro": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.05,
          "cache_write": 1.25,
          "tiers": [
            {
              "input": 2,
              "output": 7.5,
              "cache_read": 0.1,
              "cache_write": 2.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 2,
            "output": 7.5,
            "cache_read": 0.1,
            "cache_write": 2.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.1-codex-mini": {
        "cost": {
          "input": 0.25,
          "output": 2,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-luna-pro": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125,
          "tiers": [
            {
              "input": 0.2,
              "output": 0.75,
              "cache_read": 0.02,
              "cache_write": 0.25,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.2,
            "output": 0.75,
            "cache_read": 0.02,
            "cache_write": 0.25
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.1-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.2,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.2,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-luna": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125,
          "tiers": [
            {
              "input": 0.2,
              "output": 0.75,
              "cache_read": 0.02,
              "cache_write": 0.25,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.2,
            "output": 0.75,
            "cache_read": 0.02,
            "cache_write": 0.25
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.1-terra": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.05,
          "cache_write": 1.25,
          "tiers": [
            {
              "input": 2,
              "output": 7.5,
              "cache_read": 0.1,
              "cache_write": 2.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 2,
            "output": 7.5,
            "cache_read": 0.1,
            "cache_write": 2.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.4-nano": {
        "cost": {
          "input": 0.2,
          "output": 1.25,
          "cache_read": 0.02
        },
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.5-pro": {
        "cost": {
          "input": 30,
          "output": 180,
          "tiers": [
            {
              "input": 60,
              "output": 270,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 60,
            "output": 270
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5-nano": {
        "cost": {
          "input": 0.05,
          "output": 0.4,
          "cache_read": 0.01
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.1": {
        "cost": {
          "input": 1.25,
          "output": 10,
          "cache_read": 0.125
        },
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.5": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 10,
              "output": 45,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 10,
            "output": 45,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4o-2024-11-20": {
        "cost": {
          "input": 2.5,
          "output": 10,
          "cache_read": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.3-flash": {
        "cost": {
          "input": 0.11,
          "output": 0.6,
          "cache_read": 0.02
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.3-prime": {
        "cost": {
          "input": 1.68,
          "output": 5.28,
          "cache_read": 0.336
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-4.6v": {
        "cost": {
          "input": 0.3,
          "output": 0.9,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.2": {
        "cost": {
          "input": 0.62,
          "output": 2.42,
          "cache_read": 0.14
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.3:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.1:tee": {
        "cost": {
          "input": 1.25,
          "output": 4,
          "cache_read": 0.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.1": {
        "cost": {
          "input": 0.966,
          "output": 3.036,
          "cache_read": 0.1794
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-4.5-air": {
        "cost": {
          "input": 0.2,
          "output": 1.1,
          "cache_read": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.3": {
        "cost": {
          "input": 0.0774,
          "output": 1.554,
          "cache_read": 0.0765
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.3:tee": {
        "cost": {
          "input": 1.8,
          "output": 5.75,
          "cache_read": 0.45
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-4.7-flash": {
        "cost": {
          "input": 0.0605,
          "output": 0.4
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.3-flashx-legal": {
        "cost": {
          "input": 0.37,
          "output": 1.25,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5v-turbo": {
        "cost": {
          "input": 1.2,
          "output": 4,
          "cache_read": 0.24
        },
        "input": [
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-4.6": {
        "cost": {
          "input": 0.5,
          "output": 2,
          "cache_read": 0.1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-4.7": {
        "cost": {
          "input": 0.4,
          "output": 1.75,
          "cache_read": 0.08
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.3-flashx": {
        "cost": {
          "input": 0.37,
          "output": 1.25,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.3-flash:tee": {
        "cost": {
          "input": 0.08,
          "output": 0.5,
          "cache_read": 0.012
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.4": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5": {
        "cost": {
          "input": 0.6,
          "output": 1.92,
          "cache_read": 0.12
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "thinkingmachines/inkling-2-mini:tee": {
        "cost": {
          "input": 0.06,
          "output": 0.24,
          "cache_read": 0.02838
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "thinkingmachines/inkling-small": {
        "cost": {
          "input": 0.45,
          "output": 1.2,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "thinkingmachines/inkling-2-mini": {
        "cost": {
          "input": 0.02475,
          "output": 0.099,
          "cache_read": 0.01176
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "thinkingmachines/inkling-2-small": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "thinkingmachines/inkling-2-small:tee": {
        "cost": {
          "input": 0.3,
          "output": 1,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "thinkingmachines/inkling": {
        "cost": {
          "input": 1.2,
          "output": 5,
          "cache_read": 0.27
        },
        "input": [
          "text",
          "image",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "thedrummer/unslopnemo-12b": {
        "cost": {
          "input": 0.4,
          "output": 0.4
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "thedrummer/cydonia-24b-v4.1": {
        "cost": {
          "input": 0.3,
          "output": 0.5,
          "cache_read": 0.15
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "thedrummer/skyfall-36b-v2": {
        "cost": {
          "input": 0.55,
          "output": 0.8,
          "cache_read": 0.25
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "liquid/lfm-2.5-24b-a2b": {
        "cost": {
          "input": 0.05,
          "output": 0.7,
          "cache_read": 0.025
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "liquid/lfm-3-1.7b": {
        "cost": {
          "input": 0.08,
          "output": 0.2,
          "cache_read": 0.02
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "liquid/lfm-3-1.7b:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "~z-ai/glm-latest": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "~z-ai/glm-latest:tee": {
        "cost": {
          "input": 1.8,
          "output": 5.75,
          "cache_read": 0.45
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "~z-ai/glm-flash-latest:tee": {
        "cost": {
          "input": 0.08,
          "output": 0.5,
          "cache_read": 0.012
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "~z-ai/glm-flash-latest": {
        "cost": {
          "input": 0.11,
          "output": 0.6,
          "cache_read": 0.02
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "gryphe/mythomax-l2-13b": {
        "cost": {
          "input": 0.08,
          "output": 0.11
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "minimax/minimax-m4": {
        "cost": {
          "input": 0.8,
          "output": 3.1,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "minimax/minimax-m2.7": {
        "cost": {
          "input": 0.6,
          "output": 1.8
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "minimax/minimax-m2.5": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "minimax/minimax-m3.1-flash": {
        "cost": {
          "input": 0.075,
          "output": 0.3,
          "cache_read": 0.0075
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "minimax/minimax-m3": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "cohere/command-r-08-2024": {
        "cost": {
          "input": 0.15,
          "output": 0.6
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "cohere/command-r-plus-08-2024": {
        "cost": {
          "input": 2.5,
          "output": 10
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "cohere/command-a": {
        "cost": {
          "input": 2.5,
          "output": 10
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "cohere/command-a-plus": {
        "cost": {
          "input": 0.3,
          "output": 1.5,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "cohere/command-r7b-12-2024": {
        "cost": {
          "input": 0.0375,
          "output": 0.15
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "prism-ml/ternary-bonsai-2-9b": {
        "cost": {
          "input": 0.08,
          "output": 0.13,
          "cache_read": 0.04
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "prism-ml/ternary-bonsai-2-27b": {
        "cost": {
          "input": 0.075,
          "output": 0.5,
          "cache_read": 0.0375
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      }
    },
    "vercel-ai-gateway": {
      "inference-net/schematron-v2-small": {
        "cost": {
          "input": 0.05,
          "output": 0.23,
          "cache_read": 0.05
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "inference-net/schematron-v2-turbo": {
        "cost": {
          "input": 0.03,
          "output": 0.15,
          "cache_read": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "spacexai/grok-4.20-reasoning": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 2.5,
              "output": 5,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200001
              }
            }
          ],
          "context_over_200k": {
            "input": 2.5,
            "output": 5,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "spacexai/grok-4.20-non-reasoning": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 2.5,
              "output": 5,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200001
              }
            }
          ],
          "context_over_200k": {
            "input": 2.5,
            "output": 5,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "spacexai/grok-4.20-non-reasoning-beta": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 2.5,
              "output": 5,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200001
              }
            }
          ],
          "context_over_200k": {
            "input": 2.5,
            "output": 5,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "spacexai/grok-4.6": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 200001
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "spacexai/grok-4.7": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 200001
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "spacexai/grok-4.20-multi-agent": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 2.5,
              "output": 5,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200001
              }
            }
          ],
          "context_over_200k": {
            "input": 2.5,
            "output": 5,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "spacexai/grok-4.3": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 2.5,
              "output": 5,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200001
              }
            }
          ],
          "context_over_200k": {
            "input": 2.5,
            "output": 5,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "spacexai/grok-4.5": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.3,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 0.6,
              "tier": {
                "type": "context",
                "size": 200001
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 0.6
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "spacexai/grok-4.20-reasoning-beta": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 2.5,
              "output": 5,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200001
              }
            }
          ],
          "context_over_200k": {
            "input": 2.5,
            "output": 5,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "spacexai/grok-4.20-multi-agent-beta": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 2.5,
              "output": 5,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200001
              }
            }
          ],
          "context_over_200k": {
            "input": 2.5,
            "output": 5,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-4-neon-fast": {
        "cost": {
          "input": 6,
          "output": 30,
          "cache_read": 0.3
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3-flash": {
        "cost": {
          "input": 0.5,
          "output": 3,
          "cache_read": 0.05,
          "input_audio": 1
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-4-neon": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.8-live": {
        "cost": {
          "input": 0.75,
          "output": 4.5,
          "input_audio": 3,
          "output_audio": 12
        },
        "input": [
          "text",
          "audio"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "google/gemini-4-hydrogen": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-2.5-flash-lite": {
        "cost": {
          "input": 0.1,
          "output": 0.4,
          "cache_read": 0.01,
          "input_audio": 0.3
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3-pro-image": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "google/gemini-3.1-flash-image": {
        "cost": {
          "input": 0.5,
          "output": 3,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "google/gemma-4-31b-it": {
        "cost": {
          "input": 0.14,
          "output": 0.4
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.1-flash-lite-image": {
        "cost": {
          "input": 0.25,
          "output": 1.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "google/gemini-3.8-live-extended-thinking": {
        "cost": {
          "input": 0.75,
          "output": 4.5,
          "input_audio": 3,
          "output_audio": 12
        },
        "input": [
          "text",
          "audio"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "google/gemini-2.5-pro": {
        "cost": {
          "input": 1.25,
          "output": 10,
          "cache_read": 0.125,
          "tiers": [
            {
              "input": 2.5,
              "output": 15,
              "cache_read": 0.25,
              "tier": {
                "type": "context",
                "size": 200001
              }
            }
          ],
          "context_over_200k": {
            "input": 2.5,
            "output": 15,
            "cache_read": 0.25
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-omni-flash-preview": {
        "cost": {
          "input": 1.5,
          "output": 9,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "video"
        ]
      },
      "google/gemini-helium": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-nano-banana-2.1": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "google/gemini-4-carbon": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-4-argon": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.8-flash": {
        "cost": {
          "input": 0.75,
          "output": 3.75,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-omni-1.2-flash": {
        "cost": {
          "input": 1.5,
          "output": 9
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "video"
        ]
      },
      "google/gemini-3.5-flash-lite": {
        "cost": {
          "input": 0.3,
          "output": 2.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.6-flash": {
        "cost": {
          "input": 0.75,
          "output": 3.75,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.1-pro-preview": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200001
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.1-flash-lite": {
        "cost": {
          "input": 0.25,
          "output": 1.5,
          "cache_read": 0.03,
          "input_audio": 0.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.7-flash": {
        "cost": {
          "input": 0.75,
          "output": 3.75,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-2.5-flash-image": {
        "cost": {
          "input": 0.3,
          "output": 2.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "google/gemini-3.5-transcribe": {
        "cost": {
          "input": 2,
          "output": 12,
          "input_audio": 2
        },
        "input": [
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemma-4-26b-a4b-it": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-nano-banana-3": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "google/gemini-3.5-flash": {
        "cost": {
          "input": 1.5,
          "output": 9,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-2.5-flash": {
        "cost": {
          "input": 0.3,
          "output": 2.5,
          "cache_read": 0.03,
          "input_audio": 1
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-ember": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.004
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "meta/llama-4-maverick": {
        "cost": {
          "input": 0.24,
          "output": 0.97
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-wonder-1.0": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-glimmer-1.5": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.04
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-spark-1.3": {
        "cost": {
          "input": 1.25,
          "output": 4.25,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "meta/llama-3.1-70b": {
        "cost": {
          "input": 0.72,
          "output": 0.72
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-spark-1.1": {
        "cost": {
          "input": 1.25,
          "output": 4.25,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-glimmer-30b": {
        "cost": {
          "input": 0.35,
          "output": 1.5,
          "cache_read": 0.04
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "meta/llama-3.3-70b": {
        "cost": {
          "input": 0.72,
          "output": 0.72
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "meta/llama-guard-4-12b": {
        "cost": {
          "input": 0.18,
          "output": 0.18
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-ember-1.1": {
        "cost": {
          "input": 0.07,
          "output": 0.35,
          "cache_read": 0.002
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-spark-1.2": {
        "cost": {
          "input": 1.25,
          "output": 4.25,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "meta/llama-4-scout": {
        "cost": {
          "input": 0.17,
          "output": 0.66
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-spark-open": {
        "cost": {
          "input": 1.25,
          "output": 4.25,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "meta/llama-3.1-8b": {
        "cost": {
          "input": 0.22,
          "output": 0.22
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai/glm-4.5": {
        "cost": {
          "input": 0.6,
          "output": 2.2,
          "cache_read": 0.11
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai/glm-5.3-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "zai/glm-4.5v": {
        "cost": {
          "input": 0.6,
          "output": 1.8,
          "cache_read": 0.11
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "zai/glm-5.2": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.14
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai/glm-5.3-fast": {
        "cost": {
          "input": 2.1,
          "output": 6.6,
          "cache_read": 0.21
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai/glm-5.1": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai/glm-4.5-air": {
        "cost": {
          "input": 0.2,
          "output": 1.1,
          "cache_read": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai/glm-5.3": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.14
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai/glm-4.7-flash": {
        "cost": {
          "input": 0.07,
          "output": 0.4
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai/glm-5.3-flashx-legal": {
        "cost": {
          "input": 0.37,
          "output": 1.25,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "zai/glm-5v-turbo": {
        "cost": {
          "input": 1.2,
          "output": 4,
          "cache_read": 0.24
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "zai/glm-5.2-fast": {
        "cost": {
          "input": 2.8,
          "output": 8.8,
          "cache_read": 0.56
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai/glm-4.6": {
        "cost": {
          "input": 0.6,
          "output": 2.2,
          "cache_read": 0.11
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai/glm-4.7": {
        "cost": {
          "input": 0.6,
          "output": 2.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai/glm-5.3-flashx": {
        "cost": {
          "input": 0.37,
          "output": 1.25,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "zai/glm-4.7-flashx": {
        "cost": {
          "input": 0.06,
          "output": 0.4,
          "cache_read": 0.01
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai/glm-5-turbo": {
        "cost": {
          "input": 1.2,
          "output": 4,
          "cache_read": 0.24
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai/glm-5.4": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.18
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "zai/glm-5": {
        "cost": {
          "input": 1,
          "output": 3.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "paperinstruments/ultramarine-1-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3-super-120b-a12b": {
        "cost": {
          "input": 0.15,
          "output": 0.65
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3.5-lightning": {
        "cost": {
          "input": 0.06,
          "output": 0.16,
          "cache_read": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-nano-9b-v2": {
        "cost": {
          "input": 0.06,
          "output": 0.23
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3-ultra-550b-a55b": {
        "cost": {
          "input": 0.6,
          "output": 2.4,
          "cache_read": 0.12
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3.5-lightning-free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-nano-12b-v2-vl": {
        "cost": {
          "input": 0.2,
          "output": 0.6
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3.5-super-vl": {
        "cost": {
          "input": 0.2,
          "output": 0.5,
          "cache_read": 0.04
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "scaledown/scaledown-summarize-1": {
        "cost": {
          "input": 0.05,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "scaledown/toolcall": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "scaledown/scaledown-extract-1": {
        "cost": {
          "input": 0.05,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "scaledown/extract-1": {
        "cost": {
          "input": 0.05,
          "output": 0
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "stealth/glyph-cluster": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen3-coder-next": {
        "cost": {
          "input": 0.5,
          "output": 1.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen3.6-35b-a3b": {
        "cost": {
          "input": 0.375,
          "output": 2.25
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen3-next-80b-a3b-instruct": {
        "cost": {
          "input": 0.09,
          "output": 1.1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen4-35b-a3b": {
        "cost": {
          "input": 0.06,
          "output": 0.36,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen3.7-flash": {
        "cost": {
          "input": 0.03,
          "output": 0.13,
          "cache_read": 0.006,
          "cache_write": 0.038,
          "tiers": [
            {
              "input": 0.1,
              "output": 0.4,
              "cache_read": 0.02,
              "cache_write": 0.125,
              "tier": {
                "type": "context",
                "size": 32000
              }
            },
            {
              "input": 0.2,
              "output": 0.8,
              "cache_read": 0.04,
              "cache_write": 0.25,
              "tier": {
                "type": "context",
                "size": 256000
              }
            }
          ]
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen3-vl-instruct": {
        "cost": {
          "input": 0.2,
          "output": 0.88,
          "cache_read": 0.11
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen3.8-max": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen4-max": {
        "cost": {
          "input": 1.5,
          "output": 4.5,
          "cache_read": 0.075,
          "cache_write": 1.875
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen3.8-27b": {
        "cost": {
          "input": 0.5,
          "output": 3,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen3.8-max-0902": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen3.5-plus": {
        "cost": {
          "input": 0.4,
          "output": 2.4,
          "cache_read": 0.04,
          "cache_write": 0.5,
          "tiers": [
            {
              "input": 0.5,
              "output": 3,
              "cache_read": 0.05,
              "cache_write": 0.625,
              "tier": {
                "type": "context",
                "size": 256001
              }
            }
          ],
          "context_over_200k": {
            "input": 0.5,
            "output": 3,
            "cache_read": 0.05,
            "cache_write": 0.625
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen3.8-max-prime": {
        "cost": {
          "input": 4,
          "output": 12,
          "cache_read": 0.5,
          "cache_write": 5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen-3-30b": {
        "cost": {
          "input": 0.12,
          "output": 0.5
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen3.5-flash": {
        "cost": {
          "input": 0.1,
          "output": 0.4,
          "cache_read": 0.01,
          "cache_write": 0.125
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen3.6-plus": {
        "cost": {
          "input": 0.5,
          "output": 3,
          "cache_read": 0.05,
          "cache_write": 0.625,
          "tiers": [
            {
              "input": 2,
              "output": 6,
              "cache_read": 0.2,
              "cache_write": 2.5,
              "tier": {
                "type": "context",
                "size": 256000
              }
            }
          ],
          "context_over_200k": {
            "input": 2,
            "output": 6,
            "cache_read": 0.2,
            "cache_write": 2.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen3.8-2.4t-a95b": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen3.8-omni-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.47,
          "cache_read": 0.016
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen3.8-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.47,
          "cache_read": 0.016,
          "cache_write": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen-3-32b": {
        "cost": {
          "input": 0.15,
          "output": 0.6
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen-3-14b": {
        "cost": {
          "input": 0.12,
          "output": 0.24
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen3-coder-30b-a3b": {
        "cost": {
          "input": 0.15,
          "output": 0.6
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen3.6-27b": {
        "cost": {
          "input": 0.6,
          "output": 3.6
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen3.7-max": {
        "cost": {
          "input": 2.5,
          "output": 7.5,
          "cache_read": 0.5,
          "cache_write": 3.125
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "alibaba/qwen3.7-plus": {
        "cost": {
          "input": 0.4,
          "output": 1.6,
          "cache_read": 0.08,
          "cache_write": 0.5,
          "tiers": [
            {
              "input": 1.2,
              "output": 4.8,
              "cache_read": 0.24,
              "cache_write": 1.5,
              "tier": {
                "type": "context",
                "size": 256000
              }
            }
          ],
          "context_over_200k": {
            "input": 1.2,
            "output": 4.8,
            "cache_read": 0.24,
            "cache_write": 1.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "perplexity/sonar": {
        "cost": {
          "input": 0.25,
          "output": 2.5,
          "cache_write": 0.0625
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "inception/mercury-3": {
        "cost": {
          "input": 0.1,
          "output": 0.35,
          "cache_read": 0.01
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "quiverai/arrow-2.5": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.4,
          "cache_write": 5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "quiverai/arrow-2-telos": {
        "cost": {
          "input": 6,
          "output": 30,
          "cache_read": 0.6,
          "cache_write": 7.5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "quiverai/arrow-2.5-telos": {
        "cost": {
          "input": 6,
          "output": 30,
          "cache_read": 0.6,
          "cache_write": 7.5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "quiverai/arrow-2": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.4,
          "cache_write": 5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "bytedance/seed-2.1-turbo": {
        "cost": {
          "input": 0.5,
          "output": 2.5,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "recursive/flint-v1.1": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "juice/juice-1": {
        "cost": {
          "input": 4,
          "output": 22
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mixedbread/toast-1": {
        "cost": {
          "input": 0.3,
          "output": 0.72,
          "cache_read": 0.036
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "inclusionai/ling-3.0-flash": {
        "cost": {
          "input": 0.021,
          "output": 0.063,
          "cache_read": 0.0042
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "inclusionai/ling-3.0-flash-vl": {
        "cost": {
          "input": 0.075,
          "output": 0.22,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "inclusionai/ling-3.0-flash-fin": {
        "cost": {
          "input": 0.075,
          "output": 0.22,
          "cache_read": 0.015
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "inclusionai/ling-3.1-flash": {
        "cost": {
          "input": 0.3,
          "output": 0.9,
          "cache_read": 0.06
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "inclusionai/ling-3.1-flash-1019": {
        "cost": {
          "input": 0.3,
          "output": 0.9,
          "cache_read": 0.06
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "inclusionai/ling-3.0-flash-sante": {
        "cost": {
          "input": 0.075,
          "output": 0.22,
          "cache_read": 0.015
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "interfaze/interfaze-beta": {
        "cost": {
          "input": 1.5,
          "output": 3.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash-1214": {
        "cost": {
          "input": 0.25,
          "output": 1,
          "cache_read": 0.005
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4-flash-vision-exp": {
        "cost": {
          "input": 0.2156,
          "output": 0.6468,
          "cache_read": 0.0068
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash-1017": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.007
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4-flash": {
        "cost": {
          "input": 0.13,
          "output": 0.26,
          "cache_read": 0.028
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-r1": {
        "cost": {
          "input": 1.35,
          "output": 5.4
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash-1017-fast": {
        "cost": {
          "input": 0.6,
          "output": 2.4,
          "cache_read": 0.014
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v3.2-thinking": {
        "cost": {
          "input": 0.62,
          "output": 1.85
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash-1017-ultrafast": {
        "cost": {
          "input": 1.2,
          "output": 4.8,
          "cache_read": 0.024
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash-1214-fast": {
        "cost": {
          "input": 0.5,
          "output": 2,
          "cache_read": 0.01
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash-1214-ultrafast": {
        "cost": {
          "input": 0.375,
          "output": 1.5,
          "cache_read": 0.0075
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v3.2": {
        "cost": {
          "input": 0.62,
          "output": 1.85
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v3.1": {
        "cost": {
          "input": 0.25,
          "output": 0.95,
          "cache_read": 0.13
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash-fast": {
        "cost": {
          "input": 0.6,
          "output": 2.4,
          "cache_read": 0.014
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4-pro-0813": {
        "cost": {
          "input": 1.32,
          "output": 3.96,
          "cache_read": 0.132
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.007
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4-flash-0731": {
        "cost": {
          "input": 0.13,
          "output": 0.26,
          "cache_read": 0.028
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4-pro": {
        "cost": {
          "input": 1.32,
          "output": 3.96,
          "cache_read": 0.132
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-haiku-4.5": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.1,
          "cache_write": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-5.6": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-5.5": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-sonnet-5": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-fable-5.2": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.2,
          "cache_write": 10
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-fable-5": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-sonnet-5.5": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-sonnet-4.6": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3.75
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-4.8-fast": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-5": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-5.5-fast": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-4.7": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-sonnet-4.5": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3.75,
          "tiers": [
            {
              "input": 6,
              "output": 22.5,
              "cache_read": 0.6,
              "cache_write": 7.5,
              "tier": {
                "type": "context",
                "size": 200001
              }
            }
          ],
          "context_over_200k": {
            "input": 6,
            "output": 22.5,
            "cache_read": 0.6,
            "cache_write": 7.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-4.5": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-4.8": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-4.6": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-sonnet-5.6": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-fable-5.1": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 0.25,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-5-fast": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-fable-5.2-fast": {
        "cost": {
          "input": 16,
          "output": 80,
          "cache_read": 0.4,
          "cache_write": 20
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-haiku-5.5": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125,
          "tiers": [
            {
              "input": 0.5,
              "output": 2.5,
              "cache_read": 0.05,
              "cache_write": 0.625,
              "tier": {
                "type": "context",
                "size": 100001
              }
            }
          ]
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "reflection/beam": {
        "cost": {
          "input": 0.125,
          "output": 0.4,
          "cache_read": 0.015
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "reflection/beam-contributor": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "morph/morph-v3-large": {
        "cost": {
          "input": 0.9,
          "output": 1.9
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "morph/morph-v3-fast": {
        "cost": {
          "input": 0.8,
          "output": 1.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "meituan/longcat-2.5": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "sakana/namazu": {
        "cost": {
          "input": 1.9,
          "output": 6,
          "cache_read": 0.3
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "sakana/fugu-ultra-v2": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 10,
              "output": 45,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 272001
              }
            }
          ],
          "context_over_200k": {
            "input": 10,
            "output": 45,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "sakana/fugu-max": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "sakana/fugu-ultra": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 10,
              "output": 45,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 272001
              }
            }
          ],
          "context_over_200k": {
            "input": 10,
            "output": 45,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "humansand/ampersand-v0.1": {
        "cost": {
          "input": 1,
          "output": 5.2,
          "cache_read": 0.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "mistral/mistral-5-flash": {
        "cost": {
          "input": 0.21,
          "output": 0.6,
          "cache_read": 0.025
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mistral/mistral-large-4": {
        "cost": {
          "input": 0.7,
          "output": 2.1,
          "cache_read": 0.07
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistral/mistral-large-3": {
        "cost": {
          "input": 0.5,
          "output": 1.5,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistral/ministral-14b": {
        "cost": {
          "input": 0.2,
          "output": 0.2,
          "cache_read": 0.02
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mistral/mistral-5-nano": {
        "cost": {
          "input": 0.105,
          "output": 0.3,
          "cache_read": 0.0125
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mistral/mistral-small": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistral/mistral-medium-3.5": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistral/ministral-8b": {
        "cost": {
          "input": 0.15,
          "output": 0.15,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistral/mistral-nemo": {
        "cost": {
          "input": 0.029,
          "output": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "mistral/codestral": {
        "cost": {
          "input": 0.3,
          "output": 0.9,
          "cache_read": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "mistral/ministral-3b": {
        "cost": {
          "input": 0.1,
          "output": 0.1,
          "cache_read": 0.01
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "callstack/apex": {
        "cost": {
          "input": 0.5,
          "output": 3,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "amazon/ergo-1.0": {
        "cost": {
          "input": 1,
          "output": 3,
          "cache_read": 0.03,
          "cache_write": 1.25
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "amazon/nova-2-lite": {
        "cost": {
          "input": 0.33,
          "output": 2.75,
          "cache_read": 0.0825
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "amazon/nova-micro": {
        "cost": {
          "input": 0.035,
          "output": 0.14,
          "cache_read": 0.0087
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "amazon/nova-lite": {
        "cost": {
          "input": 0.06,
          "output": 0.24,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "amazon/nova-pro": {
        "cost": {
          "input": 0.8,
          "output": 3.2,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "stepfun/step-5": {
        "cost": {
          "input": 1,
          "output": 2.7,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "stepfun/step-5-preview": {
        "cost": {
          "input": 1,
          "output": 2.7,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "stepfun/step-3.7-flash": {
        "cost": {
          "input": 0.2,
          "output": 1.15,
          "cache_read": 0.04
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "xiaomi/mimo-v2.6-flash": {
        "cost": {
          "input": 0.14,
          "output": 0.28,
          "cache_read": 0.0028
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "xiaomi/mimo-v2.6-pro": {
        "cost": {
          "input": 0.435,
          "output": 0.87,
          "cache_read": 0.0036
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "xiaomi/mimo-v2.6-pro-ultraspeed": {
        "cost": {
          "input": 4.35,
          "output": 8.7,
          "cache_read": 0.036
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "elorian/glimpse": {
        "cost": {
          "input": 0.6,
          "output": 3,
          "cache_read": 0.06
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k3": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k3.1-pro-highspeed": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k2.6": {
        "cost": {
          "input": 0.95,
          "output": 4,
          "cache_read": 0.16
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k3-fast": {
        "cost": {
          "input": 6,
          "output": 22.5,
          "cache_read": 0.6
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k2.5": {
        "cost": {
          "input": 0.6,
          "output": 3
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k2.7-code-highspeed": {
        "cost": {
          "input": 1.9,
          "output": 8,
          "cache_read": 0.38
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k2.7-code": {
        "cost": {
          "input": 0.95,
          "output": 4,
          "cache_read": 0.19
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k3.1-pro": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "fireworks/ember-1": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "tencent/hy4": {
        "cost": {
          "input": 0.417,
          "output": 1.2505,
          "cache_read": 0.021
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "tencent/hy4-preview": {
        "cost": {
          "input": 0.834,
          "output": 2.501,
          "cache_read": 0.042
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "tencent/hy-mt2-plus": {
        "cost": {
          "input": 0.074,
          "output": 0.295
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "tencent/hy-mt2-lite": {
        "cost": {
          "input": 0.044,
          "output": 0.177
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "tencent/hy-mt2-pro": {
        "cost": {
          "input": 0.074,
          "output": 0.295
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "tencent/hy4-flash": {
        "cost": {
          "input": 0.07,
          "output": 0.281,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "tencent/hy3": {
        "cost": {
          "input": 0.14,
          "output": 0.58,
          "cache_read": 0.035
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "subquadratic/subq-savant-1.4": {
        "cost": {
          "input": 0.05,
          "output": 0.25,
          "cache_read": 0.005
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "subquadratic/subq-savant-1.5": {
        "cost": {
          "input": 0.05,
          "output": 0.25,
          "cache_read": 0.005
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5-codex": {
        "cost": {
          "input": 1.25,
          "output": 10,
          "cache_read": 0.13
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.4-fast": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.1-terra-fast": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.2,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272001
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.2,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.4-mini-fast": {
        "cost": {
          "input": 1.5,
          "output": 9,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/o3-mini": {
        "cost": {
          "input": 1.1,
          "output": 4.4,
          "cache_read": 0.55
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-realtime-2.1": {
        "cost": {
          "input": 4,
          "output": 24,
          "cache_read": 0.4,
          "input_audio": 32,
          "output_audio": 64
        },
        "input": [
          "text",
          "audio"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "openai/gpt-5.6-sol-fast": {
        "cost": {
          "input": 10,
          "output": 60,
          "cache_read": 1,
          "cache_write": 12.5,
          "tiers": [
            {
              "input": 20,
              "output": 90,
              "cache_read": 2,
              "cache_write": 25,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 20,
            "output": 90,
            "cache_read": 2,
            "cache_write": 25
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.1-codex-max": {
        "cost": {
          "input": 1.25,
          "output": 10,
          "cache_read": 0.125
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.4,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272001
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.4,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.1-thinking": {
        "cost": {
          "input": 1.25,
          "output": 10,
          "cache_read": 0.125
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-oss-safeguard-20b": {
        "cost": {
          "input": 0.07,
          "output": 0.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.3-astra-fast": {
        "cost": {
          "input": 16,
          "output": 80,
          "cache_read": 0.8,
          "cache_write": 20,
          "tiers": [
            {
              "input": 32,
              "output": 120,
              "cache_read": 1.6,
              "cache_write": 40,
              "tier": {
                "type": "context",
                "size": 272001
              }
            }
          ],
          "context_over_200k": {
            "input": 32,
            "output": 120,
            "cache_read": 1.6,
            "cache_write": 40
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-sol-fast": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.4,
          "cache_write": 5,
          "tiers": [
            {
              "input": 8,
              "output": 30,
              "cache_read": 0.8,
              "cache_write": 10,
              "tier": {
                "type": "context",
                "size": 272001
              }
            }
          ],
          "context_over_200k": {
            "input": 8,
            "output": 30,
            "cache_read": 0.8,
            "cache_write": 10
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4o-mini": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4o-mini-fast": {
        "cost": {
          "input": 0.25,
          "output": 1,
          "cache_read": 0.125
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5": {
        "cost": {
          "input": 1.25,
          "output": 10,
          "cache_read": 0.13
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.1-codex": {
        "cost": {
          "input": 1.25,
          "output": 10,
          "cache_read": 0.13
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-realtime-2": {
        "cost": {
          "input": 4,
          "output": 24,
          "cache_read": 0.4,
          "input_audio": 32,
          "output_audio": 64
        },
        "input": [
          "text",
          "audio"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "openai/gpt-5.1-thinking-fast": {
        "cost": {
          "input": 2.5,
          "output": 20,
          "cache_read": 0.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4.1-mini-fast": {
        "cost": {
          "input": 0.7,
          "output": 2.8,
          "cache_read": 0.175
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.2-sol-fast": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5,
          "tiers": [
            {
              "input": 8,
              "output": 30,
              "cache_read": 0.4,
              "cache_write": 10,
              "tier": {
                "type": "context",
                "size": 272001
              }
            }
          ],
          "context_over_200k": {
            "input": 8,
            "output": 30,
            "cache_read": 0.4,
            "cache_write": 10
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.3-astra": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10,
          "tiers": [
            {
              "input": 16,
              "output": 60,
              "cache_read": 0.8,
              "cache_write": 20,
              "tier": {
                "type": "context",
                "size": 272001
              }
            }
          ],
          "context_over_200k": {
            "input": 16,
            "output": 60,
            "cache_read": 0.8,
            "cache_write": 20
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.4-pro": {
        "cost": {
          "input": 30,
          "output": 180,
          "tiers": [
            {
              "input": 60,
              "output": 270,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 60,
            "output": 270
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4o": {
        "cost": {
          "input": 2.5,
          "output": 10,
          "cache_read": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-astra": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5,
          "tiers": [
            {
              "input": 20,
              "output": 75,
              "cache_read": 2,
              "cache_write": 25,
              "tier": {
                "type": "context",
                "size": 272001
              }
            }
          ],
          "context_over_200k": {
            "input": 20,
            "output": 75,
            "cache_read": 2,
            "cache_write": 25
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5-mini": {
        "cost": {
          "input": 0.25,
          "output": 2,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.2-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.2,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272001
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.2,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4o-mini-transcribe": {
        "cost": {
          "input": 3,
          "output": 5,
          "input_audio": 3
        },
        "input": [
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.4": {
        "cost": {
          "input": 2.5,
          "output": 15,
          "cache_read": 0.25,
          "tiers": [
            {
              "input": 5,
              "output": 22.5,
              "cache_read": 0.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 5,
            "output": 22.5,
            "cache_read": 0.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-oss-safeguard-120b": {
        "cost": {
          "input": 0.15,
          "output": 0.6
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-astra-fast": {
        "cost": {
          "input": 20,
          "output": 100,
          "cache_read": 2,
          "cache_write": 25,
          "tiers": [
            {
              "input": 40,
              "output": 150,
              "cache_read": 4,
              "cache_write": 50,
              "tier": {
                "type": "context",
                "size": 272001
              }
            }
          ],
          "context_over_200k": {
            "input": 40,
            "output": 150,
            "cache_read": 4,
            "cache_write": 50
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4.1-fast": {
        "cost": {
          "input": 3.5,
          "output": 14,
          "cache_read": 0.875
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.6-sol": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5,
          "cache_write": 6.25,
          "tiers": [
            {
              "input": 10,
              "output": 45,
              "cache_read": 1,
              "cache_write": 12.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 10,
            "output": 45,
            "cache_read": 1,
            "cache_write": 12.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.6-terra": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-oss-120b": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.2": {
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.2-astra": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10,
          "tiers": [
            {
              "input": 16,
              "output": 60,
              "cache_read": 0.8,
              "cache_write": 20,
              "tier": {
                "type": "context",
                "size": 272001
              }
            }
          ],
          "context_over_200k": {
            "input": 16,
            "output": 60,
            "cache_read": 0.8,
            "cache_write": 20
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-realtime-mini": {
        "cost": {
          "input": 0.6,
          "output": 2.4,
          "cache_read": 0.06,
          "input_audio": 10,
          "output_audio": 20
        },
        "input": [
          "text",
          "audio"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "openai/gpt-5.6-luna": {
        "cost": {
          "input": 0.2,
          "output": 1.2,
          "cache_read": 0.02,
          "cache_write": 0.25,
          "tiers": [
            {
              "input": 0.4,
              "output": 1.8,
              "cache_read": 0.04,
              "cache_write": 0.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.4,
            "output": 1.8,
            "cache_read": 0.04,
            "cache_write": 0.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.2-fast": {
        "cost": {
          "input": 3.5,
          "output": 28,
          "cache_read": 0.35
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.5-fast": {
        "cost": {
          "input": 12.5,
          "output": 75,
          "cache_read": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.2-pro": {
        "cost": {
          "input": 21,
          "output": 168
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4.1-mini": {
        "cost": {
          "input": 0.4,
          "output": 1.6,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4.1-nano": {
        "cost": {
          "input": 0.1,
          "output": 0.4,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.4-mini": {
        "cost": {
          "input": 0.75,
          "output": 4.5,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4o-transcribe": {
        "cost": {
          "input": 6,
          "output": 10,
          "input_audio": 6
        },
        "input": [
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-luna-fast": {
        "cost": {
          "input": 0.2,
          "output": 1,
          "cache_read": 0.02,
          "cache_write": 0.25,
          "tiers": [
            {
              "input": 0.4,
              "output": 1.5,
              "cache_read": 0.04,
              "cache_write": 0.5,
              "tier": {
                "type": "context",
                "size": 272001
              }
            }
          ],
          "context_over_200k": {
            "input": 0.4,
            "output": 1.5,
            "cache_read": 0.04,
            "cache_write": 0.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.2-codex": {
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-oss-20b": {
        "cost": {
          "input": 0.03,
          "output": 0.14
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.3-codex": {
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4o-fast": {
        "cost": {
          "input": 4.25,
          "output": 17,
          "cache_read": 2.125
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4.1": {
        "cost": {
          "input": 2,
          "output": 8,
          "cache_read": 0.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.3-codex-fast": {
        "cost": {
          "input": 3.5,
          "output": 28,
          "cache_read": 0.35
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-realtime-1.5": {
        "cost": {
          "input": 4,
          "output": 16,
          "cache_read": 0.4,
          "input_audio": 32,
          "output_audio": 64
        },
        "input": [
          "text",
          "audio"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "openai/gpt-5.1-codex-mini": {
        "cost": {
          "input": 0.25,
          "output": 2,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.1-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.2,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272001
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.2,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-luna": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125,
          "tiers": [
            {
              "input": 0.2,
              "output": 0.75,
              "cache_read": 0.02,
              "cache_write": 0.25,
              "tier": {
                "type": "context",
                "size": 272001
              }
            }
          ],
          "context_over_200k": {
            "input": 0.2,
            "output": 0.75,
            "cache_read": 0.02,
            "cache_write": 0.25
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.1-terra": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.05,
          "cache_write": 1.25,
          "tiers": [
            {
              "input": 2,
              "output": 7.5,
              "cache_read": 0.1,
              "cache_write": 2.5,
              "tier": {
                "type": "context",
                "size": 272001
              }
            }
          ],
          "context_over_200k": {
            "input": 2,
            "output": 7.5,
            "cache_read": 0.1,
            "cache_write": 2.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.4-nano": {
        "cost": {
          "input": 0.2,
          "output": 1.25,
          "cache_read": 0.02
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.2-astra-fast": {
        "cost": {
          "input": 16,
          "output": 80,
          "cache_read": 0.8,
          "cache_write": 20,
          "tiers": [
            {
              "input": 32,
              "output": 120,
              "cache_read": 1.6,
              "cache_write": 40,
              "tier": {
                "type": "context",
                "size": 272001
              }
            }
          ],
          "context_over_200k": {
            "input": 32,
            "output": 120,
            "cache_read": 1.6,
            "cache_write": 40
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.5-pro": {
        "cost": {
          "input": 30,
          "output": 180,
          "tiers": [
            {
              "input": 60,
              "output": 270,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 60,
            "output": 270
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5-nano": {
        "cost": {
          "input": 0.05,
          "output": 0.4,
          "cache_read": 0.01
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.6-luna-fast": {
        "cost": {
          "input": 0.4,
          "output": 2.4,
          "cache_read": 0.04,
          "cache_write": 0.5,
          "tiers": [
            {
              "input": 0.8,
              "output": 3.6,
              "cache_read": 0.08,
              "cache_write": 1,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.8,
            "output": 3.6,
            "cache_read": 0.08,
            "cache_write": 1
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.6-terra-fast": {
        "cost": {
          "input": 4,
          "output": 24,
          "cache_read": 0.4,
          "cache_write": 5,
          "tiers": [
            {
              "input": 8,
              "output": 36,
              "cache_read": 0.8,
              "cache_write": 10,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 8,
            "output": 36,
            "cache_read": 0.8,
            "cache_write": 10
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.1-sol-fast": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5,
          "tiers": [
            {
              "input": 8,
              "output": 30,
              "cache_read": 0.4,
              "cache_write": 10,
              "tier": {
                "type": "context",
                "size": 272001
              }
            }
          ],
          "context_over_200k": {
            "input": 8,
            "output": 30,
            "cache_read": 0.4,
            "cache_write": 10
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.5": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 10,
              "output": 45,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 10,
            "output": 45,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "thinkingmachines/inkling-small": {
        "cost": {
          "input": 0.45,
          "output": 1.2,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "thinkingmachines/inkling-2-mini": {
        "cost": {
          "input": 0.075,
          "output": 0.3,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "thinkingmachines/inkling-2-small": {
        "cost": {
          "input": 0.3,
          "output": 1,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "liquid/lfm2.5-24b-a2b": {
        "cost": {
          "input": 0.05,
          "output": 0.7,
          "cache_read": 0.025
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "particle/particle-1": {
        "cost": {
          "input": 0.07,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "minimax/minimax-m4": {
        "cost": {
          "input": 0.8,
          "output": 3.1,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "minimax/minimax-m2.5": {
        "cost": {
          "input": 0.3,
          "output": 1.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "minimax/minimax-m3.1-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "minimax/minimax-m2.1": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.15
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "minimax/minimax-m3": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06,
          "tiers": [
            {
              "input": 1.2,
              "output": 4.8,
              "cache_read": 0.24,
              "tier": {
                "type": "context",
                "size": 512000
              }
            }
          ],
          "context_over_200k": {
            "input": 1.2,
            "output": 4.8,
            "cache_read": 0.24
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "cohere/command-a": {
        "cost": {
          "input": 2.5,
          "output": 10
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    },
    "chutes": {
      "google/gemma-4-26B-A4B-it-TEE": {
        "cost": {
          "input": 0.04,
          "output": 0.146,
          "cache_read": 0.0108
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemma-4-31B-turbo-TEE": {
        "cost": {
          "input": 0.12,
          "output": 0.37,
          "cache_read": 0.0708
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "zai-org/GLM-5.1-TEE": {
        "cost": {
          "input": 1.25,
          "output": 4,
          "cache_read": 0.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai-org/GLM-5.3": {
        "cost": {
          "input": 1.225,
          "output": 3.85,
          "cache_read": 0.245
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai-org/GLM-5.2-TEE": {
        "cost": {
          "input": 1.25,
          "output": 3.95,
          "cache_read": 0.125
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai-org/GLM-5.2-Fast": {
        "cost": {
          "input": 2.45,
          "output": 7.7,
          "cache_read": 0.49
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "dealignai/DeepSeek-V4.1-Flash-1214-UNCENSORED-TEE": {
        "cost": {
          "input": 0.55,
          "output": 1.4,
          "cache_read": 0.077
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "dealignai/GLM-5.3-Flash-UNCENSORED-TEE": {
        "cost": {
          "input": 0.165,
          "output": 0.55,
          "cache_read": 0.076065
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "coder3101/gemma-4-31B-it-heretic-TEE": {
        "cost": {
          "input": 0.4,
          "output": 1.2,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3.8-Max-0902": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3.8-2.4T-A95B": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3.5-27B-TEE": {
        "cost": {
          "input": 0.225,
          "output": 1.88,
          "cache_read": 0.05625
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3.6-27B-TEE": {
        "cost": {
          "input": 0.31,
          "output": 3.04,
          "cache_read": 0.1178
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen4-Max": {
        "cost": {
          "input": 1.5,
          "output": 4.5,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3.8-27B-TEE": {
        "cost": {
          "input": 0.075,
          "output": 1.56,
          "cache_read": 0.0204
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen4-35B-A3B-TEE": {
        "cost": {
          "input": 0.036,
          "output": 0.22,
          "cache_read": 0.0018
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "Amazon-FMR/Ergo-TEE": {
        "cost": {
          "input": 0.85,
          "output": 2.65,
          "cache_read": 0.028475
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "sn120/SN120-I-9B-TEE": {
        "cost": {
          "input": 0.0306,
          "output": 0.1223,
          "cache_read": 0.00306
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V4.1-Flash-1017": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V4-Pro-0813": {
        "cost": {
          "input": 0.85,
          "output": 2.65,
          "cache_read": 0.15
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V4.1-Flash-1214-TEE": {
        "cost": {
          "input": 0.55,
          "output": 1.4,
          "cache_read": 0.077
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/Kimi-K2.7-Code": {
        "cost": {
          "input": 0.832,
          "output": 3.5,
          "cache_read": 0.167
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/Kimi-K3-TEE": {
        "cost": {
          "input": 1.85,
          "output": 9.5,
          "cache_read": 0.140045
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "thinkingmachines/Inkling-2-Mini-TEE": {
        "cost": {
          "input": 0.06,
          "output": 0.24,
          "cache_read": 0.02838
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "orcarouter/Qwen3.8-27B-Uncensored-TEE": {
        "cost": {
          "input": 0.06,
          "output": 1.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      }
    },
    "cloudflare-ai": {
      "@cf/google/gemma-4-26b-a4b-it": {
        "cost": {
          "input": 0.1,
          "output": 0.3,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "@cf/zai-org/glm-5.3": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "@cf/zai-org/glm-4.7-flash": {
        "cost": {
          "input": 0.0605,
          "output": 0.4
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "@cf/meta/llama-3.2-11b-vision-instruct": {
        "cost": {
          "input": 0.0485,
          "output": 0.676
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "@cf/meta/llama-3.3-70b-instruct-fp8-fast": {
        "cost": {
          "input": 0.293,
          "output": 2.253
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "@cf/meta/llama-4-scout-17b-16e-instruct": {
        "cost": {
          "input": 0.27,
          "output": 0.85
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "@cf/meta/llama-guard-3-8b": {
        "cost": {
          "input": 0.484,
          "output": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "@cf/daily-co/phonellm-mini-alpha-2": {
        "cost": {
          "input": 0.0011,
          "output": 0.0011
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "@cf/aisingapore/gemma-sea-lion-v4-27b-it": {
        "cost": {
          "input": 0.351,
          "output": 0.555
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "@cf/qwen/qwen3.8-27b": {
        "cost": {
          "input": 0.45,
          "output": 3.2,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "@cf/qwen/qwen2.5-coder-32b-instruct": {
        "cost": {
          "input": 0.66,
          "output": 1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "@cf/mistral/mistral-7b-instruct-v0.2-lora": {
        "cost": {
          "input": 0,
          "output": 0.0001
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "@cf/deepseek-ai/deepseek-v4.1-flash-1214": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "@cf/deepseek-ai/deepseek-v4.1-flash-1017": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "@cf/ibm-granite/granite-4.0-h-micro": {
        "cost": {
          "input": 0.017,
          "output": 0.112
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "@cf/mistralai/mistral-small-3.1-24b-instruct": {
        "cost": {
          "input": 0.351,
          "output": 0.555
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "@cf/openai/gpt-oss-120b": {
        "cost": {
          "input": 0.35,
          "output": 0.75
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "@cf/openai/gpt-oss-20b": {
        "cost": {
          "input": 0.2,
          "output": 0.3
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "@cf/thinkingmachines/inkling-2-small": {
        "cost": {
          "input": 0.3,
          "output": 1,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      }
    },
    "together": {
      "zai-org/GLM-5.3": {
        "cost": {
          "input": 1.26,
          "output": 3.96,
          "cache_read": 0.234
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai-org/GLM-5.3-Flash": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "zai-org/GLM-5.2": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/NVIDIA-Nemotron-3.5-Super-VL": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.02
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "meta-models/Muse-Spark-Open-816B-A42B": {
        "cost": {
          "input": 1.25,
          "output": 4.25,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "meta-models/Muse-Glimmer-30B": {
        "cost": {
          "input": 0.35,
          "output": 1.5,
          "cache_read": 0.04
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3.5-9B": {
        "cost": {
          "input": 0.17,
          "output": 0.25
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V4.1-Flash-1214-fast": {
        "cost": {
          "input": 0.48,
          "output": 1.92,
          "cache_read": 0.0096
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V4.1-Flash-1214": {
        "cost": {
          "input": 0.24,
          "output": 0.96,
          "cache_read": 0.0048
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V4.1-Flash-1017-fast": {
        "cost": {
          "input": 0.6,
          "output": 2.4,
          "cache_read": 0.012
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V4.1-Flash-1017": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V4.1-Flash-1214-spot": {
        "cost": {
          "input": 0.06,
          "output": 0.24,
          "cache_read": 0.0012
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V4.1-Flash": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V4.1-Flash-1017-spot": {
        "cost": {
          "input": 0.2,
          "output": 0.8,
          "cache_read": 0.004
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "stepfun-ai/Step-5": {
        "cost": {
          "input": 1,
          "output": 2.7,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/Kimi-K3": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/Kimi-K3.1-Pro": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "tencent/Hy4": {
        "cost": {
          "input": 0.834,
          "output": 2.501,
          "cache_read": 0.042
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMaxAI/MiniMax-M3.1-Flash": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "thinkingmachines/Inkling-2-Small": {
        "cost": {
          "input": 0.3,
          "output": 1,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "ricursive-ai/Ripple-65B-Preview": {
        "cost": {
          "input": 0.2,
          "output": 0.6,
          "cache_read": 0.02
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "elorian-labs/glimpse-1.0": {
        "cost": {
          "input": 0.6,
          "output": 3,
          "cache_read": 0.06
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      }
    },
    "fireworks": {
      "accounts/fireworks/models/minimax-m4": {
        "cost": {
          "input": 0.8,
          "output": 3.1,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/models/kimi-k3": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/models/glm-5p3-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/models/nemotron-3-ultra-nvfp4": {
        "cost": {
          "input": 0.6,
          "output": 2.4,
          "cache_read": 0.12
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/models/deepseek-v4p1-flash-1017": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/models/qwen3p8-2p4t-a95b": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/models/inkling-2-mini": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/models/deepseek-v4p1-flash-1214": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/models/nemotron-lightning-3p5-30b-a3b": {
        "cost": {
          "input": 0.05,
          "output": 0.2,
          "cache_read": 0.01
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/models/deepseek-v4p1-flash": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/models/qwen3p8-max": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/models/qwen4-max": {
        "cost": {
          "input": 1.5,
          "output": 4.5,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/models/ultramarine-1-flash-us": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/models/minimax-m3p1-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/models/ultramarine-1-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/models/glm-5p3": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/models/inkling-2-small": {
        "cost": {
          "input": 0.3,
          "output": 1,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/models/ember-1": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/models/hy4-flash": {
        "cost": {
          "input": 0.07,
          "output": 0.281,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/models/minimax-m3": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/models/muse-spark-open": {
        "cost": {
          "input": 1.25,
          "output": 4.25,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/models/kimi-k3p1-pro": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/kimi-k3p1-pro-ultrafast": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/deepseek-v4p1-flash-1017-flex-spot": {
        "cost": {
          "input": 0.075,
          "output": 0.3,
          "cache_read": 0.0015
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/glm-latest": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/kimi-k3p1-pro-spot": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/glm-5p3-us-spot": {
        "cost": {
          "input": 1.05,
          "output": 3.3,
          "cache_read": 0.195
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/kimi-k3p1-pro-us-spot": {
        "cost": {
          "input": 1.25,
          "output": 6.25,
          "cache_read": 0.125
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/qwen-max-latest": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/kimi-k3-us": {
        "cost": {
          "input": 4.5,
          "output": 22.5,
          "cache_read": 0.45
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/nemotron-3-ultra-nvfp4-spot": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/deepseek-v4p1-flash-us": {
        "cost": {
          "input": 0.45,
          "output": 1.8,
          "cache_read": 0.009
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/glm-5p3-us": {
        "cost": {
          "input": 2.1,
          "output": 6.6,
          "cache_read": 0.39
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/kimi-fast-latest": {
        "cost": {
          "input": 4.5,
          "output": 22.5,
          "cache_read": 0.45
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/glm-5p3-flex-spot": {
        "cost": {
          "input": 0.35,
          "output": 1.1,
          "cache_read": 0.065
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/nemotron-lightning-3p5-30b-a3b-spot": {
        "cost": {
          "input": 0.025,
          "output": 0.1,
          "cache_read": 0.005
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/glm-5p3-spot": {
        "cost": {
          "input": 0.7,
          "output": 2.2,
          "cache_read": 0.13
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/glm-5p3-flash-us-spot": {
        "cost": {
          "input": 0.1125,
          "output": 0.375,
          "cache_read": 0.0225
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/muse-spark-open-spot": {
        "cost": {
          "input": 0.625,
          "output": 2.125,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/deepseek-v4p1-flash-1214-spot": {
        "cost": {
          "input": 0.075,
          "output": 0.3,
          "cache_read": 0.0015
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/glm-5p3-flash-us": {
        "cost": {
          "input": 0.225,
          "output": 0.75,
          "cache_read": 0.045
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/deepseek-flash-latest": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/deepseek-v4p1-flash-1214-ultrafast": {
        "cost": {
          "input": 0.375,
          "output": 1.5,
          "cache_read": 0.0075
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/glm-5p3-flash-flex": {
        "cost": {
          "input": 0.075,
          "output": 0.25,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/deepseek-v4p1-flash-1214-us-spot": {
        "cost": {
          "input": 0.09375,
          "output": 0.375,
          "cache_read": 0.001875
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/inkling-2-mini-spot": {
        "cost": {
          "input": 0.075,
          "output": 0.25,
          "cache_read": 0.0075
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/glm-5p3-flash-flex-spot": {
        "cost": {
          "input": 0.0375,
          "output": 0.125,
          "cache_read": 0.0075
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/deepseek-v4p1-flash-spot": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/deepseek-v4p1-flash-1017-us": {
        "cost": {
          "input": 0.45,
          "output": 1.8,
          "cache_read": 0.009
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/qwen4-max-spot": {
        "cost": {
          "input": 0.75,
          "output": 2.25,
          "cache_read": 0.0375
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/kimi-latest": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/kimi-k3-fast": {
        "cost": {
          "input": 4.5,
          "output": 22.5,
          "cache_read": 0.45
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/glm-5p3-flash-ultrafast": {
        "cost": {
          "input": 0.375,
          "output": 1.25,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/deepseek-v4p1-flash-1017-ultrafast": {
        "cost": {
          "input": 1.2,
          "output": 4.8,
          "cache_read": 0.024
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/kimi-k3p1-pro-us": {
        "cost": {
          "input": 2.5,
          "output": 12.5,
          "cache_read": 0.25
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/deepseek-v4p1-flash-1214-us": {
        "cost": {
          "input": 0.1875,
          "output": 0.75,
          "cache_read": 0.00375
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/deepseek-v4p1-flash-1214-flex": {
        "cost": {
          "input": 0.075,
          "output": 0.6,
          "cache_read": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/deepseek-v4p1-flash-1214-flex-spot": {
        "cost": {
          "input": 0.0375,
          "output": 0.3,
          "cache_read": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/deepseek-v4p1-flash-us-spot": {
        "cost": {
          "input": 0.225,
          "output": 0.9,
          "cache_read": 0.0045
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/deepseek-v4p1-flash-1017-us-spot": {
        "cost": {
          "input": 0.225,
          "output": 0.9,
          "cache_read": 0.0045
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/glm-fast-latest": {
        "cost": {
          "input": 2.1,
          "output": 6.6,
          "cache_read": 0.39
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/glm-flash-latest": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/kimi-k3-us-spot": {
        "cost": {
          "input": 2.25,
          "output": 11.25,
          "cache_read": 0.225
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/deepseek-v4p1-flash-1017-spot": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/kimi-k3-spot": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/glm-5p3-flash-spot": {
        "cost": {
          "input": 0.075,
          "output": 0.25,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/deepseek-v4p1-flash-1017-flex": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/glm-5p3-fast": {
        "cost": {
          "input": 2.1,
          "output": 6.6,
          "cache_read": 0.39
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/glm-5p3-flex": {
        "cost": {
          "input": 0.7,
          "output": 2.2,
          "cache_read": 0.13
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/minimax-m3p1-flash-spot": {
        "cost": {
          "input": 0.075,
          "output": 0.3,
          "cache_read": 0.0075
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/minimax-latest": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/ember-1-spot": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "accounts/fireworks/routers/hy4-flash-spot": {
        "cost": {
          "input": 0.035,
          "output": 0.1405,
          "cache_read": 0.0015
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      }
    },
    "nebius": {
      "google/gemma-3-27b-it": {
        "cost": {
          "input": 0.1,
          "output": 0.3,
          "cache_read": 0.04
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "zai-org/GLM-5.3": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai-org/GLM-5.3-Flash": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "zai-org/GLM-5.2": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.14
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai-org/GLM-5.4": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3-super-120b-a12b": {
        "cost": {
          "input": 0.3,
          "output": 0.9,
          "cache_read": 0.06
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/NVIDIA-Nemotron-3-Nano-30B-A3B": {
        "cost": {
          "input": 0.06,
          "output": 0.24,
          "cache_read": 0.012
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/Nemotron-3-Ultra-550b-a55b": {
        "cost": {
          "input": 1,
          "output": 3,
          "cache_read": 0.12
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/Nemotron-3_5-Lightning": {
        "cost": {
          "input": 0.06,
          "output": 0.24,
          "cache_read": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/Nemotron-3.5-Super-VL": {
        "cost": {
          "input": 0.3,
          "output": 0.9,
          "cache_read": 0.06
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "meta-models/muse-spark-open": {
        "cost": {
          "input": 1.25,
          "output": 4.25,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3-30B-A3B-Instruct-2507": {
        "cost": {
          "input": 0.1,
          "output": 0.3,
          "cache_read": 0.1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3-Embedding-8B": {
        "cost": {
          "input": 0.01,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3.8-27B": {
        "cost": {
          "input": 0.45,
          "output": 3,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "reflection/beam": {
        "cost": {
          "input": 0.25,
          "output": 1,
          "cache_read": 0.05
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "NousResearch/Hermes-4-405B": {
        "cost": {
          "input": 1,
          "output": 3,
          "reasoning": 3,
          "cache_read": 0.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V4.1-Flash-1017-fast": {
        "cost": {
          "input": 0.6,
          "output": 2.4,
          "cache_read": 0.012
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V4.1-Flash-1017": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V4-Pro-0813": {
        "cost": {
          "input": 1.32,
          "output": 3.96,
          "cache_read": 0.04
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/Kimi-K3": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/Kimi-K3.1-Pro": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMaxAI/MiniMax-M3": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMaxAI/MiniMax-M3.1-Flash": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-oss-120b": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "reasoning": 0.6,
          "cache_read": 0.1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "thinkingmachines/Inkling-2-Small": {
        "cost": {
          "input": 0.3,
          "output": 1,
          "cache_read": 0.06
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      }
    },
    "cerebras": {
      "qwen-3.8-27b": {
        "cost": {
          "input": 0.99,
          "output": 1.49,
          "cache_read": 0.99
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-oss-120b": {
        "cost": {
          "input": 0.35,
          "output": 0.75,
          "cache_read": 0.35
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "inkling-2-small": {
        "cost": {
          "input": 0.19,
          "output": 1.5,
          "cache_read": 0.19
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      }
    },
    "siliconflow": {
      "google/gemma-4-12B-it": {
        "cost": {
          "input": 0.1,
          "output": 0.3
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemma-4-31B-it": {
        "cost": {
          "input": 0.75,
          "output": 1,
          "cache_read": 0.25
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemma-4-26B-A4B-it": {
        "cost": {
          "input": 0.14,
          "output": 0.4,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "zai-org/GLM-5.3": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai-org/GLM-5.3-Flash": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03,
          "cache_write": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "zai-org/GLM-5.2": {
        "cost": {
          "input": 1.302,
          "output": 4.092,
          "cache_read": 0.26,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai-org/GLM-5V-Turbo": {
        "cost": {
          "input": 1.2,
          "output": 4,
          "cache_read": 0.24,
          "cache_write": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "zai-org/GLM-5": {
        "cost": {
          "input": 0.95,
          "output": 2.55,
          "cache_read": 0.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai-org/GLM-5.1": {
        "cost": {
          "input": 1.19,
          "output": 3.74,
          "cache_read": 0.6,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai-org/GLM-4.5-Air": {
        "cost": {
          "input": 0.14,
          "output": 0.86
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3-VL-32B-Thinking": {
        "cost": {
          "input": 0.2,
          "output": 1.5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3-VL-32B-Instruct": {
        "cost": {
          "input": 0.2,
          "output": 0.6
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3-8B": {
        "cost": {
          "input": 0.06,
          "output": 0.06
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3.8-2.4T-A95B": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3-30B-A3B-Instruct-2507": {
        "cost": {
          "input": 0.09,
          "output": 0.3
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3.5-9B": {
        "cost": {
          "input": 0.1,
          "output": 0.15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen2.5-7B-Instruct": {
        "cost": {
          "input": 0.05,
          "output": 0.05
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen2.5-72B-Instruct": {
        "cost": {
          "input": 0.59,
          "output": 0.59
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3-Coder-30B-A3B-Instruct": {
        "cost": {
          "input": 0.07,
          "output": 0.28
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3-Coder-480B-A35B-Instruct": {
        "cost": {
          "input": 0.25,
          "output": 1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3-32B": {
        "cost": {
          "input": 0.14,
          "output": 0.57
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3.6-27B": {
        "cost": {
          "input": 0.3,
          "output": 3.2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3.5-35B-A3B": {
        "cost": {
          "input": 0.24,
          "output": 1.8,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3-VL-8B-Instruct": {
        "cost": {
          "input": 0.18,
          "output": 0.68
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3-14B": {
        "cost": {
          "input": 0.07,
          "output": 0.28
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3.6-35B-A3B": {
        "cost": {
          "input": 0.24,
          "output": 1.8,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3.5-27B": {
        "cost": {
          "input": 0.25,
          "output": 2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3.5-397B-A17B": {
        "cost": {
          "input": 0.39,
          "output": 2.34
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3-VL-30B-A3B-Instruct": {
        "cost": {
          "input": 0.29,
          "output": 1
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3.5-122B-A10B": {
        "cost": {
          "input": 0.26,
          "output": 2.08
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "Qwen/Qwen3-VL-30B-A3B-Thinking": {
        "cost": {
          "input": 0.29,
          "output": 1
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "inclusionAI/Ling-flash-2.0": {
        "cost": {
          "input": 0.14,
          "output": 0.57
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nex-agi/Nex-N2-Pro": {
        "cost": {
          "input": 0.5,
          "output": 2.5,
          "cache_read": 0.25
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "meituan-longcat/LongCat-2.0": {
        "cost": {
          "input": 0.75,
          "output": 2.95,
          "cache_read": 0.015
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V4-Flash-0731": {
        "cost": {
          "input": 0.22,
          "output": 0.66,
          "cache_read": 0.014
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V4-Pro-0813": {
        "cost": {
          "input": 1.32,
          "output": 3.96,
          "cache_read": 0.044
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V4-Flash": {
        "cost": {
          "input": 0.13,
          "output": 0.28,
          "cache_read": 0.028
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V3": {
        "cost": {
          "input": 0.25,
          "output": 1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V4-Flash-Vision-Exp": {
        "cost": {
          "input": 0.44,
          "output": 1.32,
          "cache_read": 0.028
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V3.1-Terminus": {
        "cost": {
          "input": 0.27,
          "output": 1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V3.2-Exp": {
        "cost": {
          "input": 0.27,
          "output": 0.41
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V3.2": {
        "cost": {
          "input": 0.27,
          "output": 0.42,
          "cache_read": 0.135
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V3.1": {
        "cost": {
          "input": 0.27,
          "output": 1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-V4-Pro": {
        "cost": {
          "input": 1.50162,
          "output": 3.135,
          "cache_read": 0.135
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/DeepSeek-R1": {
        "cost": {
          "input": 0.5,
          "output": 2.18
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "ByteDance-Seed/Seed-OSS-36B-Instruct": {
        "cost": {
          "input": 0.21,
          "output": 0.57
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "stepfun-ai/Step-3.5-Flash": {
        "cost": {
          "input": 0.1,
          "output": 0.3
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/Kimi-K3": {
        "cost": {
          "input": 2.7,
          "output": 13.5,
          "cache_read": 0.27
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/Kimi-K2.5": {
        "cost": {
          "input": 0.45,
          "output": 2.25,
          "cache_read": 0.07
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/Kimi-K2.7-Code": {
        "cost": {
          "input": 0.85916,
          "output": 3.8,
          "cache_read": 0.17993
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/Kimi-K2.6": {
        "cost": {
          "input": 0.77,
          "output": 3.4,
          "cache_read": 0.14
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "tencent/Hy3": {
        "cost": {
          "input": 0.132,
          "output": 0.528,
          "cache_read": 0.033
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "tencent/Hunyuan-A13B-Instruct": {
        "cost": {
          "input": 0.14,
          "output": 0.57
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMaxAI/MiniMax-M3": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMaxAI/MiniMax-M2.5": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-oss-120b": {
        "cost": {
          "input": 0.05,
          "output": 0.45
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-oss-20b": {
        "cost": {
          "input": 0.04,
          "output": 0.18
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    },
    "xiaomi-mimo": {
      "mimo-v2.6-flash": {
        "cost": {
          "input": 0.14,
          "output": 0.28,
          "cache_read": 0.0028
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "mimo-v2.6-pro": {
        "cost": {
          "input": 0.435,
          "output": 0.87,
          "cache_read": 0.0036
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "mimo-v2.6-pro-ultraspeed": {
        "cost": {
          "input": 4.35,
          "output": 8.7,
          "cache_read": 0.036
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      }
    },
    "venice": {
      "qwen-3-8-flash": {
        "cost": {
          "input": 0.14,
          "output": 0.49,
          "cache_read": 0.014
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "olafangensan-glm-4.7-flash-heretic": {
        "cost": {
          "input": 0.035,
          "output": 0.2,
          "cache_read": 0.0175
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "venice-uncensored-role-play": {
        "cost": {
          "input": 0.25,
          "output": 1
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-4-8": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "obliteratus-kimi-k3-1-pro": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia-nemotron-3-5-super-vl-120b-a12b": {
        "cost": {
          "input": 0.2,
          "output": 0.5,
          "cache_read": 0.04
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-1-flash-1017": {
        "cost": {
          "input": 0.22,
          "output": 0.89,
          "cache_read": 0.006
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3-5-flash": {
        "cost": {
          "input": 1.55,
          "output": 9.45,
          "cache_read": 0.155,
          "cache_write": 0.086
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "minimax-m4": {
        "cost": {
          "input": 1,
          "output": 3.875,
          "cache_read": 0.0625
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-56-luna": {
        "cost": {
          "input": 0.2,
          "output": 1.2,
          "cache_read": 0.02,
          "cache_write": 0.25,
          "tiers": [
            {
              "input": 0.4,
              "output": 1.8,
              "cache_read": 0.04,
              "cache_write": 0.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.4,
            "output": 1.8,
            "cache_read": 0.04,
            "cache_write": 0.5
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k3": {
        "cost": {
          "input": 3.75,
          "output": 18.75,
          "cache_read": 0.375
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-1-flash-1017-uncensored": {
        "cost": {
          "input": 0.165,
          "output": 0.66,
          "cache_read": 0.004125
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistral-5-flash": {
        "cost": {
          "input": 0.084,
          "output": 0.24,
          "cache_read": 0.01
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-4-neon": {
        "cost": {
          "input": 3.75,
          "output": 18.75,
          "cache_read": 0.1875
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen-3-6-plus": {
        "cost": {
          "input": 0.3125,
          "output": 1.875,
          "cache_read": 0.03125,
          "cache_write": 0.39,
          "tiers": [
            {
              "input": 1.25,
              "output": 3.75,
              "cache_read": 0.03125,
              "cache_write": 0.39,
              "tier": {
                "type": "context",
                "size": 256000
              }
            }
          ],
          "context_over_200k": {
            "input": 1.25,
            "output": 3.75,
            "cache_read": 0.03125,
            "cache_write": 0.39
          }
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3-5-35b-a3b": {
        "cost": {
          "input": 0.15,
          "output": 1,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-5-6": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "zai-org-glm-5-2": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "claude-haiku-5-5": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125,
          "tiers": [
            {
              "input": 0.5,
              "output": 2.5,
              "cache_read": 0.05,
              "cache_write": 0.625,
              "tier": {
                "type": "context",
                "size": 100000
              }
            }
          ]
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-61-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.2,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.2,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "grok-4-20-multi-agent": {
        "cost": {
          "input": 1.42,
          "output": 2.83,
          "cache_read": 0.23,
          "tiers": [
            {
              "input": 2.83,
              "output": 5.67,
              "cache_read": 0.45,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 2.83,
            "output": 5.67,
            "cache_read": 0.45
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k2-6": {
        "cost": {
          "input": 0.75,
          "output": 3.5,
          "cache_read": 0.16
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-62-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.2,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.2,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "google-gemma-3-27b-it": {
        "cost": {
          "input": 0.12,
          "output": 0.2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-flash": {
        "cost": {
          "input": 0.138,
          "output": 0.275,
          "cache_read": 0.028
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-4-hydrogen": {
        "cost": {
          "input": 1.875,
          "output": 9.375,
          "cache_read": 0.09375
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "hy4": {
        "cost": {
          "input": 1.0425,
          "output": 3.12625,
          "cache_read": 0.0525
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "claude-sonnet-5": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3-6-flash": {
        "cost": {
          "input": 0.9375,
          "output": 4.6875,
          "cache_read": 0.09375
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-61-terra": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.05,
          "cache_write": 1.25,
          "tiers": [
            {
              "input": 2,
              "output": 7.5,
              "cache_read": 0.1,
              "cache_write": 2.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 2,
            "output": 7.5,
            "cache_read": 0.1,
            "cache_write": 2.5
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-55-pro": {
        "cost": {
          "input": 30,
          "output": 180,
          "tiers": [
            {
              "input": 60,
              "output": 270,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 60,
            "output": 270
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "claude-fable-5": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "muse-wonder": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.25
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia-nemotron-3-ultra-550b-a55b": {
        "cost": {
          "input": 0.5,
          "output": 2.2,
          "cache_read": 0.1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3-7-flash": {
        "cost": {
          "input": 0.9375,
          "output": 4.6875,
          "cache_read": 0.09375
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-61-sol-ultrafast": {
        "cost": {
          "input": 12,
          "output": 60,
          "cache_read": 0.6,
          "cache_write": 15,
          "tiers": [
            {
              "input": 24,
              "output": 90,
              "cache_read": 1.2,
              "cache_write": 30,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 24,
            "output": 90,
            "cache_read": 1.2,
            "cache_write": 30
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "grok-4-5": {
        "cost": {
          "input": 2.27,
          "output": 6.8,
          "cache_read": 0.34,
          "tiers": [
            {
              "input": 4.53,
              "output": 13.6,
              "cache_read": 0.68,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4.53,
            "output": 13.6,
            "cache_read": 0.68
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "amazon-ergo-1-0": {
        "cost": {
          "input": 1,
          "output": 3,
          "cache_read": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "inkling-2-mini": {
        "cost": {
          "input": 0.12,
          "output": 0.5,
          "cache_read": 0.024
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai-glm-5v-turbo": {
        "cost": {
          "input": 1.5,
          "output": 5,
          "cache_read": 0.3
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5-3-flash-uncensored": {
        "cost": {
          "input": 0.0825,
          "output": 0.275,
          "cache_read": 0.0165
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistral-5-nano": {
        "cost": {
          "input": 0.042,
          "output": 0.12,
          "cache_read": 0.005
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3-coder-480b-a35b-instruct-turbo": {
        "cost": {
          "input": 0.35,
          "output": 1.5,
          "cache_read": 0.04
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-1-flash": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.0075
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "abliteration-abliterated-model-large-flash-v2": {
        "cost": {
          "input": 0.625,
          "output": 1.25,
          "cache_read": 0.0625
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "abliteration-abliterated-model-large-flash": {
        "cost": {
          "input": 0.625,
          "output": 1.25,
          "cache_read": 0.0625
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-6-astra": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5,
          "tiers": [
            {
              "input": 20,
              "output": 75,
              "cache_read": 2,
              "cache_write": 25,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 20,
            "output": 75,
            "cache_read": 2,
            "cache_write": 25
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "llama-3.2-3b": {
        "cost": {
          "input": 0.15,
          "output": 0.6
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-flash-0731-fast": {
        "cost": {
          "input": 0.35,
          "output": 0.7,
          "cache_read": 0.0875
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-54-mini": {
        "cost": {
          "input": 0.75,
          "output": 4.5,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "google-gemma-4-26b-a4b-it": {
        "cost": {
          "input": 0.13,
          "output": 0.4,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "muse-glimmer-1-5": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.04
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-1-flash-1214": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.0075
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-55": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 10,
              "output": 45,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 10,
            "output": 45,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "claude-sonnet-5-6": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "minimax-m3-1-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-4-5": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai-glm-5-3-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen-3-8-27b": {
        "cost": {
          "input": 0.225,
          "output": 1.6
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-56-sol": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5,
          "cache_write": 6.25,
          "tiers": [
            {
              "input": 10,
              "output": 45,
              "cache_read": 1,
              "cache_write": 12.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 10,
            "output": 45,
            "cache_read": 1,
            "cache_write": 12.5
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-5": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "claude-fable-5-2": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.2,
          "cache_write": 10
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-6-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.4,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.4,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-1-flash-uncensored": {
        "cost": {
          "input": 0.165,
          "output": 0.66,
          "cache_read": 0.004125
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3-5-397b-a17b": {
        "cost": {
          "input": 0.75,
          "output": 4.5
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k3-fast-api": {
        "cost": {
          "input": 4.5,
          "output": 22.5,
          "cache_read": 0.45
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "grok-4-6": {
        "cost": {
          "input": 2.27,
          "output": 6.8,
          "cache_read": 0.57,
          "tiers": [
            {
              "input": 4.53,
              "output": 13.6,
              "cache_read": 1.13,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4.53,
            "output": 13.6,
            "cache_read": 1.13
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3-235b-a22b-instruct-2507": {
        "cost": {
          "input": 0.15,
          "output": 0.75
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-6-astra-pro": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5,
          "tiers": [
            {
              "input": 20,
              "output": 75,
              "cache_read": 2,
              "cache_write": 25,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 20,
            "output": 75,
            "cache_read": 2,
            "cache_write": 25
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-helium": {
        "cost": {
          "input": 1.875,
          "output": 9.375,
          "cache_read": 0.09375
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-52": {
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-4o-mini-2024-07-18": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia-nemotron-3-5-lightning-30b-a3b": {
        "cost": {
          "input": 0.075,
          "output": 0.3
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-4-carbon": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.25
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-4-argon": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.25
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "llama-3.3-70b": {
        "cost": {
          "input": 0.7,
          "output": 2.8
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "zai-org-glm-4.6": {
        "cost": {
          "input": 0.43,
          "output": 1.75,
          "cache_read": 0.08
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-54-pro": {
        "cost": {
          "input": 30,
          "output": 180,
          "tiers": [
            {
              "input": 60,
              "output": 270,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 60,
            "output": 270
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3-next-80b": {
        "cost": {
          "input": 0.35,
          "output": 1.9
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai-glm-5-3": {
        "cost": {
          "input": 1.75,
          "output": 5.5,
          "cache_read": 0.325
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "grok-4-3": {
        "cost": {
          "input": 1.42,
          "output": 2.83,
          "cache_read": 0.23,
          "tiers": [
            {
              "input": 2.83,
              "output": 5.67,
              "cache_read": 0.45,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 2.83,
            "output": 5.67,
            "cache_read": 0.45
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-4o-2024-11-20": {
        "cost": {
          "input": 2.5,
          "output": 10,
          "cache_read": 1.25
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "seed-2-1-turbo": {
        "cost": {
          "input": 0.625,
          "output": 3.125,
          "cache_read": 0.125
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen-4-35b-a3b": {
        "cost": {
          "input": 0.04,
          "output": 0.3
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-56-terra": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "minimax-m3-preview": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "abliteration-abliterated-model-large-v2": {
        "cost": {
          "input": 1.5,
          "output": 2.5,
          "cache_read": 0.15
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-54": {
        "cost": {
          "input": 2.5,
          "output": 15,
          "cache_read": 0.25,
          "tiers": [
            {
              "input": 5,
              "output": 22.5,
              "cache_read": 0.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 5,
            "output": 22.5,
            "cache_read": 0.5
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen-4-max": {
        "cost": {
          "input": 1.875,
          "output": 5.625,
          "cache_read": 0.09375
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "xiaomi-mimo-v2-6-flash": {
        "cost": {
          "input": 0.14,
          "output": 0.28,
          "cache_read": 0.0028
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-5-5-fast": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-53-codex": {
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3-1-pro-preview": {
        "cost": {
          "input": 2.5,
          "output": 15,
          "cache_read": 0.5,
          "cache_write": 0.5,
          "tiers": [
            {
              "input": 5,
              "output": 22.5,
              "cache_read": 0.5,
              "cache_write": 0.5,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 5,
            "output": 22.5,
            "cache_read": 0.5,
            "cache_write": 0.5
          }
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "google-gemma-4-31b-it": {
        "cost": {
          "input": 0.12,
          "output": 0.36,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen-3-8-2-4t-a95b": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "venice-uncensored-1-2": {
        "cost": {
          "input": 0.1,
          "output": 0.45
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-oss-120b": {
        "cost": {
          "input": 0.07,
          "output": 0.3
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k3-1-pro-highspeed": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.375
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3-vl-235b-a22b": {
        "cost": {
          "input": 0.21,
          "output": 1.9,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v3.2": {
        "cost": {
          "input": 0.26,
          "output": 0.38,
          "cache_read": 0.13
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen-3-7-max": {
        "cost": {
          "input": 2.7,
          "output": 8.05,
          "cache_read": 0.27,
          "cache_write": 3.35
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "grok-4-20": {
        "cost": {
          "input": 1.42,
          "output": 2.83,
          "cache_read": 0.23,
          "tiers": [
            {
              "input": 2.83,
              "output": 5.67,
              "cache_read": 0.45,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 2.83,
            "output": 5.67,
            "cache_read": 0.45
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3-6-27b": {
        "cost": {
          "input": 0.32,
          "output": 3.2
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "zai-org-glm-4.7": {
        "cost": {
          "input": 0.4,
          "output": 1.75,
          "cache_read": 0.08
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-pro-0813": {
        "cost": {
          "input": 1.65,
          "output": 4.95,
          "cache_read": 0.165
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "grok-4-7": {
        "cost": {
          "input": 2.27,
          "output": 6.8,
          "cache_read": 0.57,
          "tiers": [
            {
              "input": 4.53,
              "output": 13.6,
              "cache_read": 1.13,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4.53,
            "output": 13.6,
            "cache_read": 1.13
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-1-flash-1017-ultrafast": {
        "cost": {
          "input": 1.5,
          "output": 6,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k3-1-pro": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "aion-labs-aion-3-0-mini": {
        "cost": {
          "input": 0.4375,
          "output": 0.875,
          "cache_read": 0.1125
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-56-luna-pro": {
        "cost": {
          "input": 0.2,
          "output": 1.2,
          "cache_read": 0.02,
          "cache_write": 0.25,
          "tiers": [
            {
              "input": 0.4,
              "output": 1.8,
              "cache_read": 0.04,
              "cache_write": 0.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.4,
            "output": 1.8,
            "cache_read": 0.04,
            "cache_write": 0.5
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-4-7": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "aion-labs-aion-3-5": {
        "cost": {
          "input": 1.875,
          "output": 3.75,
          "cache_read": 0.46875
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "aion-labs-aion-3-0": {
        "cost": {
          "input": 1.875,
          "output": 3.75,
          "cache_read": 0.46875
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen-3-7-plus": {
        "cost": {
          "input": 0.5,
          "output": 2,
          "cache_read": 0.05,
          "cache_write": 0.625,
          "tiers": [
            {
              "input": 1.5,
              "output": 6,
              "cache_read": 0.15,
              "cache_write": 1.875,
              "tier": {
                "type": "context",
                "size": 256000
              }
            }
          ],
          "context_over_200k": {
            "input": 1.5,
            "output": 6,
            "cache_read": 0.15,
            "cache_write": 1.875
          }
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3-flash-preview": {
        "cost": {
          "input": 0.7,
          "output": 3.75,
          "cache_read": 0.07
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-6-luna": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125,
          "tiers": [
            {
              "input": 0.2,
              "output": 0.75,
              "cache_read": 0.02,
              "cache_write": 0.25,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.2,
            "output": 0.75,
            "cache_read": 0.02,
            "cache_write": 0.25
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-63-astra": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10,
          "tiers": [
            {
              "input": 16,
              "output": 60,
              "cache_read": 0.8,
              "cache_write": 20,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 16,
            "output": 60,
            "cache_read": 0.8,
            "cache_write": 20
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-56-terra-pro": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-62-astra-pro": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10,
          "tiers": [
            {
              "input": 16,
              "output": 60,
              "cache_read": 0.8,
              "cache_write": 20,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 16,
            "output": 60,
            "cache_read": 0.8,
            "cache_write": 20
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3-5-flash-lite": {
        "cost": {
          "input": 0.375,
          "output": 3.125,
          "cache_read": 0.0375
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-4-6": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "muse-spark-open": {
        "cost": {
          "input": 1.5625,
          "output": 5.3125,
          "cache_read": 0.1875
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "aion-labs-aion-3-5-mini": {
        "cost": {
          "input": 0.4375,
          "output": 0.875,
          "cache_read": 0.1125
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-62-astra": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10,
          "tiers": [
            {
              "input": 16,
              "output": 60,
              "cache_read": 0.8,
              "cache_write": 20,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 16,
            "output": 60,
            "cache_read": 0.8,
            "cache_write": 20
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistral-small-3-2-24b-instruct": {
        "cost": {
          "input": 0.075,
          "output": 0.2
        },
        "input": [
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "claude-sonnet-5-5": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "claude-fable-5-1": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 0.25,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen-3-8-max": {
        "cost": {
          "input": 2.5,
          "output": 7.5,
          "cache_read": 0.3125,
          "cache_write": 3.125
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-5-fast": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "claude-sonnet-4-6": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3.75
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-62-sol-pro": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.2,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.2,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-5-5": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai-gpt-56-sol-pro": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5,
          "cache_write": 6.25,
          "tiers": [
            {
              "input": 10,
              "output": 45,
              "cache_read": 1,
              "cache_write": 12.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 10,
            "output": 45,
            "cache_read": 1,
            "cache_write": 12.5
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-flash-0731": {
        "cost": {
          "input": 0.13,
          "output": 0.26,
          "cache_read": 0.028
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-pro": {
        "cost": {
          "input": 1.65,
          "output": 3.301,
          "cache_read": 0.33
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3-6-35b-a3b": {
        "cost": {
          "input": 0.1,
          "output": 1
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3-8-flash": {
        "cost": {
          "input": 0.9375,
          "output": 4.6875,
          "cache_read": 0.09375
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      }
    },
    "github": {
      "claude-haiku-4.5": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.1,
          "cache_write": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-5.6": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-4-neon": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.4,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.4,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-5.5": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-4-hydrogen": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-sonnet-5": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-fable-5.2": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.2,
          "cache_write": 10
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-sonnet-5.5": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6.3-astra": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10,
          "tiers": [
            {
              "input": 16,
              "output": 60,
              "cache_read": 0.8,
              "cache_write": 20,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 16,
            "output": 60,
            "cache_read": 0.8,
            "cache_write": 20
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6-astra": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5,
          "tiers": [
            {
              "input": 20,
              "output": 75,
              "cache_read": 2,
              "cache_write": 25,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 20,
            "output": 75,
            "cache_read": 2,
            "cache_write": 25
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-sonnet-4.6": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3.75
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6.2-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.2,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.2,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "grok-4.7": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.6-sol": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.4,
          "cache_write": 5,
          "tiers": [
            {
              "input": 8,
              "output": 30,
              "cache_read": 0.8,
              "cache_write": 10,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 8,
            "output": 30,
            "cache_read": 0.8,
            "cache_write": 10
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6.2-astra": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10,
          "tiers": [
            {
              "input": 16,
              "output": 60,
              "cache_read": 0.8,
              "cache_write": 20,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 16,
            "output": 60,
            "cache_read": 0.8,
            "cache_write": 20
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.6-luna": {
        "cost": {
          "input": 0.2,
          "output": 1.2,
          "cache_read": 0.02,
          "cache_write": 0.25,
          "tiers": [
            {
              "input": 0.4,
              "output": 1.8,
              "cache_read": 0.04,
              "cache_write": 0.5,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.4,
            "output": 1.8,
            "cache_read": 0.04,
            "cache_write": 0.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-helium": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-4-carbon": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.3-codex": {
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mai-code-2": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "grok-4.5": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-4.8": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6.1-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.2,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.2,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6-luna": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125,
          "tiers": [
            {
              "input": 0.2,
              "output": 0.75,
              "cache_read": 0.02,
              "cache_write": 0.25,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.2,
            "output": 0.75,
            "cache_read": 0.02,
            "cache_write": 0.25
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6.1-terra": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.05,
          "cache_write": 1.25,
          "tiers": [
            {
              "input": 2,
              "output": 7.5,
              "cache_read": 0.1,
              "cache_write": 2.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 2,
            "output": 7.5,
            "cache_read": 0.1,
            "cache_write": 2.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-sonnet-5.6": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.4-nano": {
        "cost": {
          "input": 0.2,
          "output": 1.25,
          "cache_read": 0.02
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mai-code-2-flash": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "claude-fable-5.1": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 0.25,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k3.1-pro": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "claude-haiku-5.5": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125,
          "tiers": [
            {
              "input": 0.5,
              "output": 2.5,
              "cache_read": 0.05,
              "cache_write": 0.625,
              "tier": {
                "type": "context",
                "size": 100000
              }
            }
          ]
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      }
    },
    "glm": {
      "glm-5.3-flash": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.3": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.4": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      }
    },
    "glm-cn": {
      "glm-5.3-flash": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.3": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.4": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      }
    },
    "nvidia": {
      "poolside/laguna-xs-2.1": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3.5-lightning-30b-a3b": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/llama-3.1-nemotron-safety-guard-8b-v3": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/magpie-tts-zeroshot": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "audio"
        ],
        "output": [
          "audio"
        ]
      },
      "nvidia/synthetic-video-detector": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image",
          "video",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3-ultra-550b-a55b": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/riva-translate-4b-instruct-v2": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/studiovoice": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "audio"
        ],
        "output": [
          "audio"
        ]
      },
      "nvidia/nemotron-3.5-super-vl-120b-a12b": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3.5-bolt-e4b": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/ising-calibration-1.5-31b": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/active-speaker-detection": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen-image": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "image"
        ]
      },
      "qwen/qwen4-35b-a3b": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen-image-edit": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "image"
        ]
      },
      "black-forest-labs/flux_2-klein-4b": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "image"
        ]
      },
      "stepfun-ai/step-5-preview": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k3.1-pro": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.3-flash": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "thinkingmachines/inkling-2-mini": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "thinkingmachines/inkling-2-small": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "minimaxai/minimax-m3.1-flash": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      }
    },
    "ollama": {
      "mimo-v2.6-flash": {
        "cost": {
          "input": 0.14,
          "output": 0.28,
          "cache_read": 0.0028
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mimo-v2.6-pro": {
        "cost": {
          "input": 0.435,
          "output": 0.87,
          "cache_read": 0.0036
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-pro:0813": {
        "cost": {
          "input": 0.66,
          "output": 1.98,
          "cache_read": 0.022
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.3-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "nemotron-3-super": {
        "cost": {
          "input": 0.015,
          "output": 0.6,
          "cache_read": 0.015
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k3": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistral-large-4": {
        "cost": {
          "input": 0.68,
          "output": 2.09,
          "cache_read": 0.07
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "hy4": {
        "cost": {
          "input": 0.834,
          "output": 2.501,
          "cache_read": 0.042
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4.1-flash:1017": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.2": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "minimax-m2.7": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.3": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "minimax-m3.1-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "nemotron-3-ultra": {
        "cost": {
          "input": 0.1,
          "output": 3,
          "cache_read": 0.1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-oss:120b": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.014
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k2.6": {
        "cost": {
          "input": 0.95,
          "output": 4,
          "cache_read": 0.16
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "inkling-2-small": {
        "cost": {
          "input": 0.3,
          "output": 1,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "ergo": {
        "cost": {
          "input": 1.1,
          "output": 3.3,
          "cache_read": 0.033
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "mistral-large-3:675b": {
        "cost": {
          "input": 0.5,
          "output": 1.5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gemma4:31b": {
        "cost": {
          "input": 0.14,
          "output": 0.4,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "minimax-m3": {
        "cost": {
          "input": 0.6,
          "output": 2.4,
          "cache_read": 0.12
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "muse-spark-open": {
        "cost": {
          "input": 1.25,
          "output": 4.25,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4.1-flash:1214": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-oss:20b": {
        "cost": {
          "input": 0.07,
          "output": 0.3,
          "cache_read": 0.035
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.4": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "nemotron-3-nano:30b": {
        "cost": {
          "input": 0.06,
          "output": 0.24
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k2.7-code": {
        "cost": {
          "input": 0.95,
          "output": 4,
          "cache_read": 0.19
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4.1-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k3.1-pro": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-pro": {
        "cost": {
          "input": 0.66,
          "output": 1.98,
          "cache_read": 0.022
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    },
    "alicode-intl": {
      "MiniMax-M2.5": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.5-plus": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.6-plus": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k2.5": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.7-plus": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      }
    },
    "alicode": {
      "MiniMax-M2.5": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.5-plus": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.6-plus": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k2.5": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.7-plus": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      }
    },
    "alitp-intl": {
      "deepseek-v4.1-flash-1214": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4.1-flash-1017": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen-image-2.0": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "image"
        ]
      },
      "happyhorse-1.1-i2v": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "image",
          "text"
        ],
        "output": [
          "video"
        ]
      },
      "glm-5.2": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.1": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.8-max": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.3": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "happyhorse-1.1-t2v": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "video"
        ]
      },
      "qwen4-max": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMax-M2.5": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k2.6": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.6-plus": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k2.5": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "happyhorse-1.1-r2v": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "image",
          "text"
        ],
        "output": [
          "video"
        ]
      },
      "deepseek-v4-pro-0813": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.8-flash": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "wan2.7-image-pro": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "image"
        ]
      },
      "qwen-image-2.0-pro": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "image"
        ]
      },
      "wan2.7-image": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "image"
        ]
      },
      "glm-5.4": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k2.7-code": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4.1-flash": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.6-flash": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.7-max": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-flash-0731": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k3.1-pro": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-pro": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.7-plus": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      }
    },
    "kimi": {
      "k3-256k": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-for-coding": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "k3": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "k3.1-pro-highspeed": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-for-coding-highspeed": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "k3.2-flash": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "k3.1-pro": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      }
    },
    "alims-intl": {
      "deepseek-v4.1-flash-1214": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen-plus": {
        "cost": {
          "input": 0.4,
          "output": 1.2,
          "reasoning": 4,
          "cache_read": 0.08,
          "cache_write": 0.5,
          "tiers": [
            {
              "input": 1.2,
              "output": 3.6,
              "reasoning": 12,
              "cache_read": 0.24,
              "cache_write": 1.5,
              "tier": {
                "type": "context",
                "size": 256000
              }
            }
          ],
          "context_over_200k": {
            "input": 1.2,
            "output": 3.6,
            "reasoning": 12,
            "cache_read": 0.24,
            "cache_write": 1.5
          }
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.5-397b-a17b": {
        "cost": {
          "input": 0.6,
          "output": 3.6
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.3-prime": {
        "cost": {
          "input": 2.8,
          "output": 8.8,
          "cache_read": 0.56
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k3": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k3.1-pro-prime": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.6-35b-a3b": {
        "cost": {
          "input": 0.375,
          "output": 2.25
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen-mt-lite": {
        "cost": {
          "input": 0.12,
          "output": 0.36
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3-omni-flash": {
        "cost": {
          "input": 0.43,
          "output": 1.66,
          "input_audio": 3.81,
          "output_audio": 15.11
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "qwen-flash-character": {
        "cost": {
          "input": 0.05,
          "output": 0.4,
          "cache_read": 0.01
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.2": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.28,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.2-fast-preview": {
        "cost": {
          "input": 2.8,
          "output": 8.8,
          "cache_read": 0.56
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen4-35b-a3b": {
        "cost": {
          "input": 0.06,
          "output": 0.36,
          "cache_read": 0.003,
          "cache_write": 0.075
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.5-27b": {
        "cost": {
          "input": 0.3,
          "output": 2.4
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen-plus-character-ja": {
        "cost": {
          "input": 0.5,
          "output": 1.4,
          "cache_read": 0.1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.7-flash": {
        "cost": {
          "input": 0.03,
          "output": 0.13,
          "cache_read": 0.006,
          "cache_write": 0.0375,
          "tiers": [
            {
              "input": 0.1,
              "output": 0.4,
              "cache_read": 0.02,
              "cache_write": 0.125,
              "tier": {
                "type": "context",
                "size": 32000
              }
            },
            {
              "input": 0.2,
              "output": 0.8,
              "cache_read": 0.04,
              "cache_write": 0.25,
              "tier": {
                "type": "context",
                "size": 256000
              }
            }
          ]
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen-plus-character": {
        "cost": {
          "input": 0.5,
          "output": 1.4,
          "cache_read": 0.1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.8-max": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "qwen-vl-ocr": {
        "cost": {
          "input": 0.07,
          "output": 0.16
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen-mt-plus": {
        "cost": {
          "input": 2.46,
          "output": 7.37
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen4-max": {
        "cost": {
          "input": 1.413,
          "output": 4.24,
          "cache_read": 0.071,
          "cache_write": 1.767
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.5-plus": {
        "cost": {
          "input": 0.4,
          "output": 2.4,
          "reasoning": 2.4,
          "cache_write": 0.5,
          "tiers": [
            {
              "input": 0.5,
              "output": 3,
              "cache_write": 0.625,
              "tier": {
                "type": "context",
                "size": 256000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.5,
            "output": 3,
            "cache_write": 0.625
          }
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3-coder-flash": {
        "cost": {
          "input": 0.3,
          "output": 1.5,
          "cache_read": 0.06,
          "cache_write": 0.375,
          "tiers": [
            {
              "input": 0.5,
              "output": 2.5,
              "cache_read": 0.1,
              "cache_write": 0.625,
              "tier": {
                "type": "context",
                "size": 32000
              }
            },
            {
              "input": 0.8,
              "output": 4,
              "cache_read": 0.16,
              "cache_write": 1,
              "tier": {
                "type": "context",
                "size": 128000
              }
            },
            {
              "input": 1.6,
              "output": 9.6,
              "cache_read": 0.32,
              "cache_write": 2,
              "tier": {
                "type": "context",
                "size": 256000
              }
            }
          ]
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen-mt-flash": {
        "cost": {
          "input": 0.16,
          "output": 0.49
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen-flash": {
        "cost": {
          "input": 0.05,
          "output": 0.4,
          "cache_read": 0.01,
          "cache_write": 0.0625,
          "tiers": [
            {
              "input": 0.25,
              "output": 2,
              "cache_read": 0.05,
              "cache_write": 0.3125,
              "tier": {
                "type": "context",
                "size": 256000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.25,
            "output": 2,
            "cache_read": 0.05,
            "cache_write": 0.3125
          }
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.5-122b-a10b": {
        "cost": {
          "input": 0.4,
          "output": 3.2
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3-vl-plus": {
        "cost": {
          "input": 0.2,
          "output": 1.6,
          "cache_read": 0.04,
          "cache_write": 0.25,
          "tiers": [
            {
              "input": 0.3,
              "output": 2.4,
              "cache_read": 0.06,
              "cache_write": 0.375,
              "tier": {
                "type": "context",
                "size": 32000
              }
            },
            {
              "input": 0.6,
              "output": 4.8,
              "cache_read": 0.12,
              "cache_write": 0.75,
              "tier": {
                "type": "context",
                "size": 128000
              }
            }
          ]
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.5-35b-a3b": {
        "cost": {
          "input": 0.25,
          "output": 2
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3-vl-30b-a3b": {
        "cost": {
          "input": 0.2,
          "output": 0.8,
          "reasoning": 2.4
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.5-flash": {
        "cost": {
          "input": 0.1,
          "output": 0.4,
          "cache_read": 0.01,
          "cache_write": 0.125
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.6-plus": {
        "cost": {
          "input": 0.5,
          "output": 3,
          "cache_read": 0.05,
          "cache_write": 0.625,
          "tiers": [
            {
              "input": 2,
              "output": 6,
              "cache_read": 0.2,
              "cache_write": 2.5,
              "tier": {
                "type": "context",
                "size": 256000
              }
            }
          ],
          "context_over_200k": {
            "input": 2,
            "output": 6,
            "cache_read": 0.2,
            "cache_write": 2.5
          }
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.5-omni-plus": {
        "cost": {
          "input": 1.4,
          "output": 8.3,
          "input_audio": 11,
          "output_audio": 44
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "qwen3.8-omni-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.47,
          "cache_read": 0.016
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.8-flash": {
        "cost": {
          "input": 0.113,
          "output": 0.382,
          "cache_read": 0.014,
          "cache_write": 0.177
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.5-omni-flash": {
        "cost": {
          "input": 0.4,
          "output": 2.2,
          "input_audio": 3,
          "output_audio": 11.9
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "qwen-max": {
        "cost": {
          "input": 1.6,
          "output": 6.4,
          "cache_read": 0.32
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.6-27b": {
        "cost": {
          "input": 0.6,
          "output": 3.6
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.4": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.28
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.6-flash": {
        "cost": {
          "input": 0.25,
          "output": 1.5,
          "cache_read": 0.025,
          "cache_write": 0.3125,
          "tiers": [
            {
              "input": 1,
              "output": 4,
              "cache_read": 0.1,
              "cache_write": 1.25,
              "tier": {
                "type": "context",
                "size": 256000
              }
            }
          ],
          "context_over_200k": {
            "input": 1,
            "output": 4,
            "cache_read": 0.1,
            "cache_write": 1.25
          }
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.7-max": {
        "cost": {
          "input": 2.5,
          "output": 7.5,
          "cache_read": 0.5,
          "cache_write": 3.125
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-flash-0731": {
        "cost": {
          "input": 0.44,
          "output": 1.32,
          "cache_read": 0.044
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k3.1-pro": {
        "cost": {
          "input": 1.837,
          "output": 9.611,
          "cache_read": 0.184
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.7-plus": {
        "cost": {
          "input": 0.276,
          "output": 1.101,
          "cache_read": 0.056,
          "cache_write": 0.344,
          "tiers": [
            {
              "input": 0.826,
              "output": 3.301,
              "cache_read": 0.166,
              "cache_write": 1.032,
              "tier": {
                "type": "context",
                "size": 256000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.826,
            "output": 3.301,
            "cache_read": 0.166,
            "cache_write": 1.032
          }
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "kimi/kimi-k3": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "ZHIPU/GLM-5.3": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "ZHIPU/GLM-5.2": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "mindlab/macaron-v1.1-coding-venti": {
        "cost": {
          "input": 1.19,
          "output": 3.74,
          "cache_read": 0.22,
          "cache_write": 0.22
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mindlab/macaron-v1.1-venti": {
        "cost": {
          "input": 1.19,
          "output": 3.74,
          "cache_read": 0.22,
          "cache_write": 0.22
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "mindlab/macaron-v1.1-venti-pro": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 0.1
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mindlab/macaron-v1-tall": {
        "cost": {
          "input": 0.45,
          "output": 2.6,
          "cache_read": 0.08,
          "cache_write": 0.08
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    },
    "kilo-gateway": {
      "inference-net/schematron-v2-small": {
        "cost": {
          "input": 0.05,
          "output": 0.23,
          "cache_read": 0.05
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "inference-net/schematron-v2-turbo": {
        "cost": {
          "input": 0.03,
          "output": 0.15,
          "cache_read": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-4-neon-fast": {
        "cost": {
          "input": 6,
          "output": 30,
          "cache_read": 0.3
        },
        "input": [
          "text",
          "image",
          "pdf",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3-flash": {
        "cost": {
          "input": 0.5,
          "output": 3,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-4-neon": {
        "cost": {
          "input": 3,
          "output": 15,
          "reasoning": 15,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemma-3-4b-it": {
        "cost": {
          "input": 0.04,
          "output": 0.05,
          "cache_read": 0.02
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-4-hydrogen": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "reasoning": 7.5,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-2.5-flash-lite": {
        "cost": {
          "input": 0.1,
          "output": 0.4,
          "reasoning": 0.4,
          "cache_read": 0.01,
          "cache_write": 0.083333
        },
        "input": [
          "text",
          "image",
          "audio",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3-pro-image": {
        "cost": {
          "input": 2,
          "output": 12,
          "reasoning": 12,
          "cache_read": 0.2,
          "cache_write": 0.375
        },
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "google/gemma-4-31b-it:tee": {
        "cost": {
          "input": 0.096,
          "output": 0.296,
          "cache_read": 0.05664
        },
        "input": [
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "google/lyria-4": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "audio"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "google/gemini-3.1-flash-image-preview": {
        "cost": {
          "input": 0.5,
          "output": 3
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "google/gemini-3.1-flash-image": {
        "cost": {
          "input": 0.5,
          "output": 3,
          "cache_read": 0.05
        },
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "google/gemma-4-31b-it": {
        "cost": {
          "input": 0.14,
          "output": 0.4
        },
        "input": [
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3-pro-image-preview": {
        "cost": {
          "input": 2,
          "output": 12,
          "reasoning": 12,
          "cache_read": 0.2,
          "cache_write": 0.375
        },
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "google/gemini-3.1-flash-lite-image": {
        "cost": {
          "input": 0.25,
          "output": 1.5,
          "cache_read": 0.03
        },
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "google/gemma-3-12b-it": {
        "cost": {
          "input": 0.05,
          "output": 0.15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-2.5-pro": {
        "cost": {
          "input": 1.25,
          "output": 10,
          "cache_read": 0.125
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-omni-flash-preview": {
        "cost": {
          "input": 1.5,
          "output": 9
        },
        "input": [
          "text",
          "image",
          "pdf",
          "video"
        ],
        "output": [
          "text",
          "video"
        ]
      },
      "google/gemma-3-27b-it": {
        "cost": {
          "input": 0.08,
          "output": 0.16
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-helium": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "reasoning": 7.5,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-nano-banana-2.1": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15
        },
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "google/gemini-4-carbon": {
        "cost": {
          "input": 4,
          "output": 20,
          "reasoning": 20,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-4-argon": {
        "cost": {
          "input": 4,
          "output": 20,
          "reasoning": 20,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.1-pro-preview-customtools": {
        "cost": {
          "input": 2,
          "output": 12,
          "reasoning": 12,
          "cache_read": 0.2,
          "cache_write": 0.375
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.8-flash": {
        "cost": {
          "input": 0.75,
          "output": 3.75,
          "reasoning": 3.75,
          "cache_read": 0.075,
          "cache_write": 0.041667
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-omni-1.2-flash": {
        "cost": {
          "input": 1.5,
          "output": 9
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "video",
          "text"
        ]
      },
      "google/gemini-3.5-flash-lite": {
        "cost": {
          "input": 0.3,
          "output": 2.5,
          "reasoning": 2.5,
          "cache_read": 0.03,
          "cache_write": 0.083333
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemma-2-27b-it": {
        "cost": {
          "input": 0.65,
          "output": 0.65
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.6-flash": {
        "cost": {
          "input": 0.75,
          "output": 3.75,
          "reasoning": 3.75,
          "cache_read": 0.075,
          "cache_write": 0.041667
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemma-4-26b-a4b-it:tee": {
        "cost": {
          "input": 0.032,
          "output": 0.117,
          "cache_read": 0.00864
        },
        "input": [
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-omni-1.1-flash": {
        "cost": {
          "input": 1.5,
          "output": 9
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text",
          "video"
        ]
      },
      "google/gemini-3.1-flash-lite-preview": {
        "cost": {
          "input": 0.25,
          "output": 1.5,
          "reasoning": 1.5,
          "cache_read": 0.025,
          "cache_write": 0.083333
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.1-pro-preview": {
        "cost": {
          "input": 2,
          "output": 12,
          "reasoning": 12,
          "cache_read": 0.2,
          "cache_write": 0.375
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.1-flash-lite": {
        "cost": {
          "input": 0.25,
          "output": 1.5,
          "reasoning": 1.5,
          "cache_read": 0.03,
          "cache_write": 0.083333
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.7-flash": {
        "cost": {
          "input": 0.75,
          "output": 3.75,
          "reasoning": 3.75,
          "cache_read": 0.075,
          "cache_write": 0.041667
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-2.5-flash-image": {
        "cost": {
          "input": 0.3,
          "output": 2.5,
          "cache_read": 0.03,
          "cache_write": 0.083333
        },
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "google/gemma-4-26b-a4b-it": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015
        },
        "input": [
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "google/lyria-3-clip-preview": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "google/gemini-nano-banana-3": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15
        },
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "google/gemini-3-flash-preview": {
        "cost": {
          "input": 0.5,
          "output": 3,
          "reasoning": 3,
          "cache_read": 0.05,
          "cache_write": 0.083333
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/lyria-3-pro-preview": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "google/gemini-3.5-flash": {
        "cost": {
          "input": 1.5,
          "output": 9,
          "reasoning": 9,
          "cache_read": 0.15,
          "cache_write": 0.083333
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-2.5-flash": {
        "cost": {
          "input": 0.3,
          "output": 2.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "particle-ai/particle-1:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "particle-ai/particle-1": {
        "cost": {
          "input": 0.07,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-ember": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.004
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-wonder": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "meta/llama-4-maverick": {
        "cost": {
          "input": 0.24,
          "output": 0.97
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-glimmer-1.5": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.04
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-spark-1.3": {
        "cost": {
          "input": 1.25,
          "output": 4.25,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-spark-1.1": {
        "cost": {
          "input": 1.25,
          "output": 4.25,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-glimmer-30b": {
        "cost": {
          "input": 0.35,
          "output": 1.5,
          "cache_read": 0.04
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-ember-1.1": {
        "cost": {
          "input": 0.07,
          "output": 0.35,
          "cache_read": 0.002
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-spark-1.2": {
        "cost": {
          "input": 1.25,
          "output": 4.25,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "meta/llama-4-scout": {
        "cost": {
          "input": 0.17,
          "output": 0.66
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "meta/muse-spark-open": {
        "cost": {
          "input": 1.25,
          "output": 4.25,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "paperinstruments/ultramarine-1-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "sao10k/l3-lunaris-8b": {
        "cost": {
          "input": 0.04,
          "output": 0.05
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3-super-120b-a12b": {
        "cost": {
          "input": 0.15,
          "output": 0.65
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3.5-lightning": {
        "cost": {
          "input": 0.06,
          "output": 0.16,
          "cache_read": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image",
          "video",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3.5-lightning:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3.5-super-vl:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-nano-9b-v2": {
        "cost": {
          "input": 0.06,
          "output": 0.23
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3-ultra-550b-a55b": {
        "cost": {
          "input": 0.6,
          "output": 2.4,
          "cache_read": 0.12
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3-nano-30b-a3b": {
        "cost": {
          "input": 0.06,
          "output": 0.24,
          "cache_read": 0.012
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3-ultra-550b-a55b:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-nano-12b-v2-vl": {
        "cost": {
          "input": 0.2,
          "output": 0.6
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "nvidia/nemotron-3.5-super-vl": {
        "cost": {
          "input": 0.2,
          "output": 0.5,
          "cache_read": 0.04
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "perceptron/perceptron-mk1": {
        "cost": {
          "input": 0.15,
          "output": 1.5
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "perceptron/perceptron-mk1.5": {
        "cost": {
          "input": 0.15,
          "output": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "~x-ai/grok-latest": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "scaledown/summarize": {
        "cost": {
          "input": 0.04,
          "output": 0
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "scaledown/scaledown-summarize-1": {
        "cost": {
          "input": 0.05,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "scaledown/toolcall:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "scaledown/extract": {
        "cost": {
          "input": 0.04,
          "output": 0
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "scaledown/toolcall": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "scaledown/scaledown-extract-1": {
        "cost": {
          "input": 0.05,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "scaledown/toolcall-fast:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "cognitivecomputations/dolphin-mistral-24b-venice-edition": {
        "cost": {
          "input": 0.1,
          "output": 0.45
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "stealth/glyph-cluster": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "bytedance-seed/seed-2.0-mini": {
        "cost": {
          "input": 0.1,
          "output": 0.4
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "bytedance-seed/seed-2-1-turbo": {
        "cost": {
          "input": 0.5,
          "output": 2.5,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "bytedance-seed/seed-2.0-lite": {
        "cost": {
          "input": 0.25,
          "output": 2
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "perplexity/sonar-pro": {
        "cost": {
          "input": 3,
          "output": 15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "perplexity/sonar-reasoning-pro": {
        "cost": {
          "input": 2,
          "output": 8
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "perplexity/sonar": {
        "cost": {
          "input": 0.25,
          "output": 2.5,
          "cache_write": 0.0625
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "perplexity/sonar-pro-search": {
        "cost": {
          "input": 3,
          "output": 15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "perplexity/sonar-deep-research": {
        "cost": {
          "input": 2,
          "output": 8,
          "reasoning": 3
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "kilo-auto/balanced": {
        "cost": {
          "input": 0.325,
          "output": 1.95,
          "reasoning": 0,
          "cache_read": 0.0325,
          "cache_write": 0.40625
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "kilo-auto/small": {
        "cost": {
          "input": 0.05,
          "output": 0.4,
          "reasoning": 0,
          "cache_read": 0.005
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "kilo-auto/frontier": {
        "cost": {
          "input": 5,
          "output": 25,
          "reasoning": 0,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "kilo-auto/free": {
        "cost": {
          "input": 0,
          "output": 0,
          "reasoning": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "kilo-auto/efficient": {
        "cost": {
          "input": 0.325,
          "output": 1.95,
          "reasoning": 0,
          "cache_read": 0.0325,
          "cache_write": 0.40625
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "motif-technologies/motif-3": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "~anthropic/claude-opus-latest": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "~anthropic/claude-fable-latest": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.2,
          "cache_write": 10
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "~anthropic/claude-sonnet-latest": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "~anthropic/claude-haiku-latest": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "quiverai/arrow-2.5": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.4,
          "cache_write": 5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "quiverai/arrow-2-telos": {
        "cost": {
          "input": 6,
          "output": 30,
          "cache_read": 0.6,
          "cache_write": 7.5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "quiverai/arrow-2.5-telos": {
        "cost": {
          "input": 6,
          "output": 30,
          "cache_read": 0.6,
          "cache_write": 7.5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "quiverai/arrow-2": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.4,
          "cache_write": 5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "bytedance/ui-tars-1.5-7b": {
        "cost": {
          "input": 0.1,
          "output": 0.2,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "recursive/flint-v1.1": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "recursive/flint-v1.1:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openrouter/auto": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "audio",
          "image",
          "pdf",
          "text",
          "video"
        ],
        "output": [
          "image",
          "text"
        ]
      },
      "openrouter/free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openrouter/pareto-code": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "juice/juice-1": {
        "cost": {
          "input": 4,
          "output": 22
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "~google/gemini-helium-latest": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "reasoning": 7.5,
          "cache_read": 0.075
        },
        "input": [
          "audio",
          "pdf",
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "~google/gemini-flash-latest": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "reasoning": 7.5,
          "cache_read": 0.075
        },
        "input": [
          "audio",
          "pdf",
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "~google/gemini-neon-latest": {
        "cost": {
          "input": 3,
          "output": 15,
          "reasoning": 15,
          "cache_read": 0.15
        },
        "input": [
          "audio",
          "pdf",
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "~google/gemini-pro-latest": {
        "cost": {
          "input": 4,
          "output": 20,
          "reasoning": 20,
          "cache_read": 0.2
        },
        "input": [
          "audio",
          "pdf",
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "~google/gemini-carbon-latest": {
        "cost": {
          "input": 4,
          "output": 20,
          "reasoning": 20,
          "cache_read": 0.2
        },
        "input": [
          "audio",
          "pdf",
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "nousresearch/hermes-4-405b": {
        "cost": {
          "input": 1,
          "output": 3,
          "cache_read": 0.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "x-ai/grok-4.20-reasoning": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "x-ai/grok-4.20-non-reasoning": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "x-ai/grok-4.20-non-reasoning-beta": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "x-ai/grok-4.6": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "x-ai/grok-4.7": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "x-ai/grok-4.20": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "x-ai/grok-4.20-multi-agent": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "x-ai/grok-4.3": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "x-ai/grok-4.5": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.3
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "x-ai/grok-4.20-reasoning-beta": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "x-ai/grok-4.20-multi-agent-beta": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen-plus": {
        "cost": {
          "input": 0.26,
          "output": 0.78,
          "cache_read": 0.052,
          "cache_write": 0.325
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.5-397b-a17b": {
        "cost": {
          "input": 0.45,
          "output": 3,
          "cache_read": 0.22
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-235b-a22b-2507": {
        "cost": {
          "input": 0.14,
          "output": 0.8,
          "cache_read": 0.05
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-coder-next": {
        "cost": {
          "input": 0.5,
          "output": 1.2,
          "cache_read": 0.07
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-vl-30b-a3b-instruct": {
        "cost": {
          "input": 0.15,
          "output": 0.6
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.6-35b-a3b": {
        "cost": {
          "input": 0.375,
          "output": 2.25,
          "cache_read": 0.108
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-vl-8b-instruct": {
        "cost": {
          "input": 0.25,
          "output": 0.75,
          "cache_read": 0.12
        },
        "input": [
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-next-80b-a3b-instruct": {
        "cost": {
          "input": 0.09,
          "output": 1.1,
          "cache_read": 0.07
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen4-35b-a3b": {
        "cost": {
          "input": 0.06,
          "output": 0.36,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.5-27b": {
        "cost": {
          "input": 0.26,
          "output": 2.6
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen-2.5-72b-instruct": {
        "cost": {
          "input": 0.36,
          "output": 0.4
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-vl-235b-a22b-instruct": {
        "cost": {
          "input": 0.21,
          "output": 1.9,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.7-flash": {
        "cost": {
          "input": 0.03,
          "output": 0.13,
          "cache_read": 0.006,
          "cache_write": 0.038
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen4-35b-a3b:tee": {
        "cost": {
          "input": 0.029,
          "output": 0.175,
          "cache_read": 0.00145
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-coder-30b-a3b-instruct": {
        "cost": {
          "input": 0.15,
          "output": 0.6
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.6-27b:tee": {
        "cost": {
          "input": 0.31,
          "output": 3.04,
          "cache_read": 0.1178
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.8-max": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-32b": {
        "cost": {
          "input": 0.15,
          "output": 0.6
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen4-max": {
        "cost": {
          "input": 1.5,
          "output": 4.5,
          "cache_read": 0.075,
          "cache_write": 1.875
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.5-plus-20260420": {
        "cost": {
          "input": 0.3,
          "output": 1.8,
          "cache_write": 0.375
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.8-27b": {
        "cost": {
          "input": 0.5,
          "output": 3,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.8-max-0902": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.5-plus": {
        "cost": {
          "input": 0.4,
          "output": 2.4,
          "cache_read": 0.04,
          "cache_write": 0.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-coder-flash": {
        "cost": {
          "input": 0.195,
          "output": 0.975,
          "cache_read": 0.039,
          "cache_write": 0.24375
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.8-max-prime": {
        "cost": {
          "input": 4,
          "output": 12,
          "cache_read": 0.5,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.5-122b-a10b": {
        "cost": {
          "input": 0.26,
          "output": 2.08
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-coder": {
        "cost": {
          "input": 0.3,
          "output": 1,
          "cache_read": 0.1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.5-plus-02-15": {
        "cost": {
          "input": 0.26,
          "output": 1.56
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.5-35b-a3b": {
        "cost": {
          "input": 0.065,
          "output": 0.75,
          "cache_read": 0.0325
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-30b-a3b": {
        "cost": {
          "input": 0.12,
          "output": 0.5
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.5-9b": {
        "cost": {
          "input": 0.085,
          "output": 0.125,
          "cache_read": 0.0765
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.5-flash": {
        "cost": {
          "input": 0.1,
          "output": 0.4,
          "cache_read": 0.01,
          "cache_write": 0.125
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.6-plus": {
        "cost": {
          "input": 0.5,
          "output": 3,
          "cache_read": 0.05,
          "cache_write": 0.625
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen2.5-vl-72b-instruct": {
        "cost": {
          "input": 0.8,
          "output": 1,
          "cache_read": 0.4
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-30b-a3b-instruct-2507": {
        "cost": {
          "input": 0.1,
          "output": 0.3,
          "cache_read": 0.1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.8-2.4t-a95b": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.8-omni-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.47,
          "cache_read": 0.016
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.8-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.47,
          "cache_read": 0.016,
          "cache_write": 0.2
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3-14b": {
        "cost": {
          "input": 0.12,
          "output": 0.24
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.5-27b:tee": {
        "cost": {
          "input": 0.225,
          "output": 1.88,
          "cache_read": 0.05625
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.8-27b:tee": {
        "cost": {
          "input": 0.04,
          "output": 1.25,
          "cache_read": 0.01632
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.6-27b": {
        "cost": {
          "input": 0.6,
          "output": 3.6,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.5-flash-02-23": {
        "cost": {
          "input": 0.065,
          "output": 0.26
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen-2.5-coder-32b-instruct": {
        "cost": {
          "input": 0.66,
          "output": 1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.6-flash": {
        "cost": {
          "input": 0.1875,
          "output": 1.125,
          "cache_write": 0.234375
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.7-max": {
        "cost": {
          "input": 2.5,
          "output": 7.5,
          "cache_read": 0.5,
          "cache_write": 3.125
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen/qwen3.7-plus": {
        "cost": {
          "input": 0.4,
          "output": 1.6,
          "cache_read": 0.08,
          "cache_write": 0.5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "~recursive/flint-latest:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "~openai/gpt-sol-latest": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "~openai/gpt-astra-latest": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10
        },
        "input": [
          "pdf",
          "image",
          "text",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "~openai/gpt-mini-latest": {
        "cost": {
          "input": 0.75,
          "output": 4.5,
          "cache_read": 0.075
        },
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "~openai/gpt-luna-latest": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125
        },
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "~openai/gpt-terra-latest": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.05,
          "cache_write": 1.25
        },
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "baidu/ernie-light-dt-1.0-intl": {
        "cost": {
          "input": 1.13,
          "output": 3.94,
          "cache_read": 0.113
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "baidu/ernie-5.5-flash-preview": {
        "cost": {
          "input": 0.28,
          "output": 1.13,
          "cache_read": 0.028
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nex-agi/nex-ic": {
        "cost": {
          "input": 0.6,
          "output": 2.4,
          "cache_read": 0.012
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mixedbread/toast-1": {
        "cost": {
          "input": 0.3,
          "output": 0.72,
          "cache_read": 0.036
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "inclusionai/ling-3.2-air": {
        "cost": {
          "input": 0.5,
          "output": 1,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "inclusionai/ling-3.0-flash": {
        "cost": {
          "input": 0.021,
          "output": 0.063,
          "cache_read": 0.0042
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "inclusionai/ling-3.0-flash-vl": {
        "cost": {
          "input": 0.075,
          "output": 0.22,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "inclusionai/ling-3.0-flash-fin": {
        "cost": {
          "input": 0.075,
          "output": 0.22,
          "cache_read": 0.015
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "inclusionai/ling-3.2-flash": {
        "cost": {
          "input": 0.3,
          "output": 0.9,
          "cache_read": 0.06
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "inclusionai/ling-3.1-flash": {
        "cost": {
          "input": 0.3,
          "output": 0.9,
          "cache_read": 0.06
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "inclusionai/ling-3.1-flash-1019": {
        "cost": {
          "input": 0.3,
          "output": 0.9,
          "cache_read": 0.06
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "inclusionai/ling-3.0-flash-sante": {
        "cost": {
          "input": 0.075,
          "output": 0.22,
          "cache_read": 0.015
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "inclusionai/lingsante-3.1-air-vl": {
        "cost": {
          "input": 0.12,
          "output": 0.36,
          "cache_read": 0.024
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "interfaze/interfaze-beta": {
        "cost": {
          "input": 1.5,
          "output": 3.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash-1214": {
        "cost": {
          "input": 0.25,
          "output": 1,
          "cache_read": 0.005
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4-flash-vision-exp": {
        "cost": {
          "input": 0.2156,
          "output": 0.6468,
          "cache_read": 0.0068
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash-1017": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.007
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4-flash": {
        "cost": {
          "input": 0.13,
          "output": 0.26,
          "cache_read": 0.028
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-r1": {
        "cost": {
          "input": 1.35,
          "output": 5.4
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash-1017-fast": {
        "cost": {
          "input": 0.6,
          "output": 2.4,
          "cache_read": 0.014
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v3.2-thinking": {
        "cost": {
          "input": 0.62,
          "output": 1.85
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-chat-v3.1": {
        "cost": {
          "input": 0.25,
          "output": 0.95,
          "cache_read": 0.13
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash-1017:tee": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-chat-v3-0324": {
        "cost": {
          "input": 0.25,
          "output": 1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash-1017-ultrafast": {
        "cost": {
          "input": 1.2,
          "output": 4.8,
          "cache_read": 0.024
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash-1214-fast": {
        "cost": {
          "input": 0.5,
          "output": 2,
          "cache_read": 0.01
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash-1214-ultrafast": {
        "cost": {
          "input": 0.375,
          "output": 1.5,
          "cache_read": 0.0075
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v3.2": {
        "cost": {
          "input": 0.62,
          "output": 1.85,
          "cache_read": 0.13
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v3.2-exp": {
        "cost": {
          "input": 0.27,
          "output": 0.41
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash-fast": {
        "cost": {
          "input": 0.6,
          "output": 2.4,
          "cache_read": 0.014
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4-pro-0813": {
        "cost": {
          "input": 1.32,
          "output": 3.96,
          "cache_read": 0.132
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-r1-0528": {
        "cost": {
          "input": 0.5,
          "output": 2.15,
          "cache_read": 0.35
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash-1214:tee": {
        "cost": {
          "input": 0.55,
          "output": 1.4,
          "cache_read": 0.077
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v3.1-terminus": {
        "cost": {
          "input": 0.27,
          "output": 1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-chat": {
        "cost": {
          "input": 0.2574,
          "output": 1.0287
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4.1-flash": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.007
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4-flash-0731": {
        "cost": {
          "input": 0.13,
          "output": 0.26,
          "cache_read": 0.028
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek/deepseek-v4-pro": {
        "cost": {
          "input": 1.32,
          "output": 3.96,
          "cache_read": 0.132
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "tngtech/deepseek-r1t2-chimera": {
        "cost": {
          "input": 1,
          "output": 2.625,
          "cache_read": 0.02
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "ricursiveai/ripple-65b-preview": {
        "cost": {
          "input": 0.2,
          "output": 0.6,
          "cache_read": 0.02
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-4.1": {
        "cost": {
          "input": 15,
          "output": 75,
          "cache_read": 1.5,
          "cache_write": 18.75
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-haiku-4.5": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.1,
          "cache_write": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-5.6": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-5.5": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-sonnet-5": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-fable-5.2": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.2,
          "cache_write": 10
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-fable-5": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-sonnet-5.5": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-sonnet-4.6": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3.75
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-5": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-4.7": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-sonnet-4.5": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3.75
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-4.5": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-4.8": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-4.6": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-sonnet-5.6": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-fable-5.1": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 0.25,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-haiku-5.5": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "relace/relace-apply-3": {
        "cost": {
          "input": 0.85,
          "output": 1.25
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "relace/relace-search": {
        "cost": {
          "input": 1,
          "output": 3
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "reflection/beam-1.0-501b-a23b": {
        "cost": {
          "input": 0.125,
          "output": 0.4,
          "cache_read": 0.015
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "reflection/beam-contributor": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "morph/morph-v3-large": {
        "cost": {
          "input": 0.9,
          "output": 1.9
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "morph/morph-v3-fast": {
        "cost": {
          "input": 0.8,
          "output": 1.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "meituan/longcat-2.5": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "prime-intellect/intellect-4:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "prime-intellect/intellect-4": {
        "cost": {
          "input": 0.1,
          "output": 0.4,
          "cache_read": 0.01
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "radixark/daisyrose-27b": {
        "cost": {
          "input": 0.2,
          "output": 2.5,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "sakana/fugu-ultra-v2": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "sakana/fugu-max": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "sakana/sakana-namazu": {
        "cost": {
          "input": 1.9,
          "output": 6,
          "cache_read": 0.3
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "sakana/fugu-ultra": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "microsoft/phi-4": {
        "cost": {
          "input": 0.07,
          "output": 0.14
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "humansand/ampersand-v0.1": {
        "cost": {
          "input": 1,
          "output": 5.2,
          "cache_read": 0.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "callstack/apex": {
        "cost": {
          "input": 0.5,
          "output": 3,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "aion-labs/aion-3.0-mini": {
        "cost": {
          "input": 0.7,
          "output": 1.4,
          "cache_read": 0.18
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "aion-labs/aion-3.5": {
        "cost": {
          "input": 3,
          "output": 6,
          "cache_read": 0.75
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "aion-labs/aion-rp-llama-3.1-8b": {
        "cost": {
          "input": 0.8,
          "output": 1.6
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "aion-labs/aion-3.5-mini": {
        "cost": {
          "input": 0.7,
          "output": 1.4,
          "cache_read": 0.18
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "aion-labs/aion-2.0": {
        "cost": {
          "input": 0.8,
          "output": 1.6,
          "cache_read": 0.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "aion-labs/aion-3.0": {
        "cost": {
          "input": 3,
          "output": 6,
          "cache_read": 0.75
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "~deepseek/deepseek-pro-latest": {
        "cost": {
          "input": 1.32,
          "output": 3.96,
          "cache_read": 0.132
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "~deepseek/deepseek-flash-latest": {
        "cost": {
          "input": 0.25,
          "output": 1,
          "cache_read": 0.005
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "~deepseek/deepseek-v4-flash-latest": {
        "cost": {
          "input": 0.13,
          "output": 0.26,
          "cache_read": 0.028
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "~deepseek/deepseek-flash-latest:tee": {
        "cost": {
          "input": 0.55,
          "output": 1.4,
          "cache_read": 0.077
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "amazon/ergo-1.0": {
        "cost": {
          "input": 1,
          "output": 3,
          "cache_read": 0.03,
          "cache_write": 1.25
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "amazon/nova-micro-v1": {
        "cost": {
          "input": 0.035,
          "output": 0.14
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "amazon/nova-2-lite-v1": {
        "cost": {
          "input": 0.33,
          "output": 2.75
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "amazon/nova-micro": {
        "cost": {
          "input": 0.035,
          "output": 0.14,
          "cache_read": 0.0087
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "amazon/nova-pro-v1": {
        "cost": {
          "input": 0.8,
          "output": 3.2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "amazon/nova-lite": {
        "cost": {
          "input": 0.06,
          "output": 0.24,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "amazon/nova-lite-v1": {
        "cost": {
          "input": 0.06,
          "output": 0.24
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "amazon/nova-pro": {
        "cost": {
          "input": 0.8,
          "output": 3.2,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "amazon/ergo-1.0:tee": {
        "cost": {
          "input": 0.85,
          "output": 2.65,
          "cache_read": 0.028475
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "rekaai/reka-edge": {
        "cost": {
          "input": 0.1,
          "output": 0.1
        },
        "input": [
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "rekaai/reka-flash-3": {
        "cost": {
          "input": 0.1,
          "output": 0.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "writer/palmyra-x5": {
        "cost": {
          "input": 0.6,
          "output": 6
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "ibm-granite/granite-4.2-8b": {
        "cost": {
          "input": 0.06,
          "output": 0.15,
          "cache_read": 0.015
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "meta-llama/llama-4-maverick": {
        "cost": {
          "input": 0.35,
          "output": 1,
          "cache_read": 0.17
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "meta-llama/llama-3.1-70b-instruct": {
        "cost": {
          "input": 0.72,
          "output": 0.72
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "meta-llama/llama-guard-4-12b": {
        "cost": {
          "input": 0.18,
          "output": 0.18
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "meta-llama/llama-3.2-3b-instruct": {
        "cost": {
          "input": 0.05,
          "output": 0.33
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "meta-llama/llama-4-scout": {
        "cost": {
          "input": 0.1,
          "output": 0.3
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "meta-llama/llama-3.1-8b-instruct": {
        "cost": {
          "input": 0.05,
          "output": 0.08,
          "cache_read": 0.025
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "meta-llama/llama-3.3-70b-instruct": {
        "cost": {
          "input": 0.59,
          "output": 0.79,
          "cache_read": 0.295
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "kt/midm-k-3.0-pro": {
        "cost": {
          "input": 0.2,
          "output": 0.8,
          "cache_read": 0.04
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "upstage/solar-pro-4-contributor": {
        "cost": {
          "input": 0.09,
          "output": 0.36,
          "cache_read": 0.018
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "upstage/solar-pro4": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "upstage/solar-mini-4-5": {
        "cost": {
          "input": 0.03,
          "output": 0.12,
          "cache_read": 0.003
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "upstage/solar-mini-4-5-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "reasoning": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "stepfun/step-5": {
        "cost": {
          "input": 1,
          "output": 2.7,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "stepfun/step-5-preview": {
        "cost": {
          "input": 1,
          "output": 2.7,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "stepfun/step-3.7-flash": {
        "cost": {
          "input": 0.2,
          "output": 1.15,
          "cache_read": 0.04
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/mistral-5-flash": {
        "cost": {
          "input": 0.21,
          "output": 0.6,
          "cache_read": 0.025
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/mistral-small-24b-instruct-2501": {
        "cost": {
          "input": 0.05,
          "output": 0.08
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/ministral-14b-2512": {
        "cost": {
          "input": 0.2,
          "output": 0.2,
          "cache_read": 0.02
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/ministral-14b": {
        "cost": {
          "input": 0.2,
          "output": 0.2,
          "cache_read": 0.02
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/pixtral-large-2502": {
        "cost": {
          "input": 2,
          "output": 6
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/mistral-5-nano": {
        "cost": {
          "input": 0.105,
          "output": 0.3,
          "cache_read": 0.0125
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/mistral-medium-3-5": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/mistral-large-2512": {
        "cost": {
          "input": 0.5,
          "output": 1.5,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/mistral-small": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/ministral-8b": {
        "cost": {
          "input": 0.15,
          "output": 0.15,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/mistral-large-4-0": {
        "cost": {
          "input": 0.7,
          "output": 2.1,
          "cache_read": 0.07
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/mistral-nemo": {
        "cost": {
          "input": 0.029,
          "output": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/ministral-3b": {
        "cost": {
          "input": 0.1,
          "output": 0.1,
          "cache_read": 0.01
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/mistral-small-3.2-24b-instruct": {
        "cost": {
          "input": 0.075,
          "output": 0.2
        },
        "input": [
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/voxtral-small-24b-2507": {
        "cost": {
          "input": 0.1,
          "output": 0.3,
          "cache_read": 0.01
        },
        "input": [
          "text",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/mistral-small-2603": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/ministral-3b-2512": {
        "cost": {
          "input": 0.1,
          "output": 0.1,
          "cache_read": 0.01
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/ministral-8b-2512": {
        "cost": {
          "input": 0.15,
          "output": 0.15,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mistralai/mistral-small-3.1-24b-instruct": {
        "cost": {
          "input": 0.351,
          "output": 0.555
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "xiaomi/mimo-v2.6-flash": {
        "cost": {
          "input": 0.14,
          "output": 0.28,
          "cache_read": 0.0028
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "xiaomi/mimo-v2.6-pro": {
        "cost": {
          "input": 0.435,
          "output": 0.87,
          "cache_read": 0.0036
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "xiaomi/mimo-v2.6-flash-mopd": {
        "cost": {
          "input": 0.5,
          "output": 1,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "xiaomi/mimo-v2.6-pro-ultraspeed": {
        "cost": {
          "input": 4.35,
          "output": 8.7,
          "cache_read": 0.036
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "elorian/glimpse": {
        "cost": {
          "input": 0.6,
          "output": 3,
          "cache_read": 0.06
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k3": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3.75
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k3.1-pro-highspeed": {
        "cost": {
          "input": 4,
          "output": 20,
          "reasoning": 0,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k2.6": {
        "cost": {
          "input": 0.95,
          "output": 4,
          "cache_read": 0.16
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k3-fast": {
        "cost": {
          "input": 6,
          "output": 22.5,
          "cache_read": 0.6
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k3.1-pro:tee": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.4
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k2.5": {
        "cost": {
          "input": 0.6,
          "output": 3,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k2.7-code-highspeed": {
        "cost": {
          "input": 1.9,
          "output": 8,
          "cache_read": 0.38
        },
        "input": [
          "text",
          "image",
          "pdf",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k2.7-code": {
        "cost": {
          "input": 0.95,
          "output": 4,
          "cache_read": 0.19
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k3:tee": {
        "cost": {
          "input": 1.85,
          "output": 9.5,
          "cache_read": 0.140045
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "moonshotai/kimi-k3.1-pro": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "fireworks/ember-1": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "tencent/hy4": {
        "cost": {
          "input": 0.417,
          "output": 1.2505,
          "cache_read": 0.021
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "tencent/hy4-preview": {
        "cost": {
          "input": 0.834,
          "output": 2.501,
          "cache_read": 0.042
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "tencent/hy-mt2-30b-a3b": {
        "cost": {
          "input": 0.074,
          "output": 0.295
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "tencent/hy-mt2-1.8b": {
        "cost": {
          "input": 0.044,
          "output": 0.177
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "tencent/hy-mt2-7b": {
        "cost": {
          "input": 0.074,
          "output": 0.295
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "tencent/hy4-flash": {
        "cost": {
          "input": 0.07,
          "output": 0.281,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "tencent/hy3": {
        "cost": {
          "input": 0.14,
          "output": 0.58,
          "cache_read": 0.035
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "~moonshotai/kimi-pro-latest": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "~moonshotai/kimi-latest:tee": {
        "cost": {
          "input": 1.85,
          "output": 9.5,
          "cache_read": 0.140045
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "~moonshotai/kimi-pro-latest:tee": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.4
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "~moonshotai/kimi-latest": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3.75
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "subquadratic/subq-savant-1.4": {
        "cost": {
          "input": 0.05,
          "output": 0.25,
          "cache_read": 0.005
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "subquadratic/subq-savant-1.5": {
        "cost": {
          "input": 0.05,
          "output": 0.25,
          "cache_read": 0.005
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5-codex": {
        "cost": {
          "input": 1.25,
          "output": 10,
          "cache_read": 0.13
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.4-fast": {
        "cost": {
          "input": 5,
          "output": 30,
          "reasoning": 0,
          "cache_read": 0.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.6-terra-pro": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.1-terra-fast": {
        "cost": {
          "input": 2,
          "output": 10,
          "reasoning": 0,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.4-mini-fast": {
        "cost": {
          "input": 1.5,
          "output": 9,
          "reasoning": 0,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/o3-mini": {
        "cost": {
          "input": 1.1,
          "output": 4.4,
          "cache_read": 0.55
        },
        "input": [
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.6-sol-fast": {
        "cost": {
          "input": 10,
          "output": 60,
          "reasoning": 0,
          "cache_read": 1,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.1-codex-max": {
        "cost": {
          "input": 1.25,
          "output": 10,
          "cache_read": 0.125
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.2-astra-pro": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4o-mini-2024-07-18": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.1-thinking": {
        "cost": {
          "input": 1.25,
          "output": 10,
          "reasoning": 0,
          "cache_read": 0.125
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-oss-safeguard-20b": {
        "cost": {
          "input": 0.07,
          "output": 0.2,
          "cache_read": 0.09
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.3-astra-fast": {
        "cost": {
          "input": 16,
          "output": 80,
          "reasoning": 0,
          "cache_read": 0.8,
          "cache_write": 20
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-sol-fast": {
        "cost": {
          "input": 4,
          "output": 20,
          "reasoning": 0,
          "cache_read": 0.4,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4o-mini": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4o-mini-fast": {
        "cost": {
          "input": 0.25,
          "output": 1,
          "cache_read": 0.125,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5": {
        "cost": {
          "input": 1.25,
          "output": 10,
          "cache_read": 0.13
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.1-codex": {
        "cost": {
          "input": 1.25,
          "output": 10,
          "cache_read": 0.13
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.1-thinking-fast": {
        "cost": {
          "input": 2.5,
          "output": 20,
          "reasoning": 0,
          "cache_read": 0.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4.1-mini-fast": {
        "cost": {
          "input": 0.7,
          "output": 2.8,
          "cache_read": 0.175,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.2-sol-fast": {
        "cost": {
          "input": 4,
          "output": 20,
          "reasoning": 0,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.3-astra": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10
        },
        "input": [
          "text",
          "image",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.4-pro": {
        "cost": {
          "input": 30,
          "output": 180
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4o": {
        "cost": {
          "input": 2.5,
          "output": 10,
          "cache_read": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-astra": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5-mini": {
        "cost": {
          "input": 0.25,
          "output": 2,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.1-sol-pro": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.2-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.4": {
        "cost": {
          "input": 2.5,
          "output": 15,
          "cache_read": 0.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-oss-safeguard-120b": {
        "cost": {
          "input": 0.15,
          "output": 0.6
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-astra-fast": {
        "cost": {
          "input": 20,
          "output": 100,
          "reasoning": 0,
          "cache_read": 2,
          "cache_write": 25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.4-image-2": {
        "cost": {
          "input": 8,
          "output": 15,
          "cache_read": 2
        },
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "image",
          "text"
        ]
      },
      "openai/gpt-audio-mini": {
        "cost": {
          "input": 0.6,
          "output": 2.4
        },
        "input": [
          "text",
          "audio",
          "pdf"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "openai/gpt-4.1-fast": {
        "cost": {
          "input": 3.5,
          "output": 14,
          "cache_read": 0.875,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.6-sol": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.6-terra": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4o-2024-08-06": {
        "cost": {
          "input": 2.5,
          "output": 10,
          "cache_read": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-oss-120b": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.2": {
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        },
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.6-luna-pro": {
        "cost": {
          "input": 0.2,
          "output": 1.2,
          "cache_read": 0.02,
          "cache_write": 0.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.2-astra": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.6-luna": {
        "cost": {
          "input": 0.2,
          "output": 1.2,
          "cache_read": 0.02,
          "cache_write": 0.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.2-fast": {
        "cost": {
          "input": 3.5,
          "output": 28,
          "reasoning": 0,
          "cache_read": 0.35
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.2-sol-pro": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.5-fast": {
        "cost": {
          "input": 12.5,
          "output": 75,
          "reasoning": 0,
          "cache_read": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.2-pro": {
        "cost": {
          "input": 21,
          "output": 168
        },
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-astra-pro": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4.1-mini": {
        "cost": {
          "input": 0.4,
          "output": 1.6,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.6-sol-pro": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4.1-nano": {
        "cost": {
          "input": 0.1,
          "output": 0.4,
          "cache_read": 0.03
        },
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-chat-latest": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-audio": {
        "cost": {
          "input": 2.5,
          "output": 10
        },
        "input": [
          "text",
          "audio",
          "pdf"
        ],
        "output": [
          "text",
          "audio"
        ]
      },
      "openai/gpt-5.4-mini": {
        "cost": {
          "input": 0.75,
          "output": 4.5,
          "cache_read": 0.075
        },
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-luna-fast": {
        "cost": {
          "input": 0.2,
          "output": 1,
          "reasoning": 0,
          "cache_read": 0.02,
          "cache_write": 0.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.2-codex": {
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-oss-20b": {
        "cost": {
          "input": 0.03,
          "output": 0.14,
          "cache_read": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.3-codex": {
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-sol-pro": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4o-2024-05-13": {
        "cost": {
          "input": 5,
          "output": 15
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4o-fast": {
        "cost": {
          "input": 4.25,
          "output": 17,
          "cache_read": 2.125,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4.1": {
        "cost": {
          "input": 2,
          "output": 8,
          "cache_read": 0.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.3-codex-fast": {
        "cost": {
          "input": 3.5,
          "output": 28,
          "reasoning": 0,
          "cache_read": 0.35
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.1-terra-pro": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.05,
          "cache_write": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.1-codex-mini": {
        "cost": {
          "input": 0.25,
          "output": 2,
          "cache_read": 0.03
        },
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-luna-pro": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.1-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-luna": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.1-terra": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.05,
          "cache_write": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.4-nano": {
        "cost": {
          "input": 0.2,
          "output": 1.25,
          "cache_read": 0.02
        },
        "input": [
          "pdf",
          "image",
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.2-astra-fast": {
        "cost": {
          "input": 16,
          "output": 80,
          "reasoning": 0,
          "cache_read": 0.8,
          "cache_write": 20
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.5-pro": {
        "cost": {
          "input": 30,
          "output": 180
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5-nano": {
        "cost": {
          "input": 0.05,
          "output": 0.4,
          "cache_read": 0.01
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.6-luna-fast": {
        "cost": {
          "input": 0.4,
          "output": 2.4,
          "reasoning": 0,
          "cache_read": 0.04,
          "cache_write": 0.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.6-terra-fast": {
        "cost": {
          "input": 4,
          "output": 24,
          "reasoning": 0,
          "cache_read": 0.4,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.1-sol-fast": {
        "cost": {
          "input": 4,
          "output": 20,
          "reasoning": 0,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.1": {
        "cost": {
          "input": 1.25,
          "output": 10,
          "cache_read": 0.125
        },
        "input": [
          "image",
          "text",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.5": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-4o-2024-11-20": {
        "cost": {
          "input": 2.5,
          "output": 10,
          "cache_read": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-4.5": {
        "cost": {
          "input": 0.6,
          "output": 2.2,
          "cache_read": 0.11
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.3-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.3-prime": {
        "cost": {
          "input": 1.68,
          "output": 5.28,
          "cache_read": 0.336
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-4.5v": {
        "cost": {
          "input": 0.6,
          "output": 1.8,
          "cache_read": 0.11
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-4.6v": {
        "cost": {
          "input": 0.3,
          "output": 0.9,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.2": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.1:tee": {
        "cost": {
          "input": 1.25,
          "output": 4,
          "cache_read": 0.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.3-fast": {
        "cost": {
          "input": 2.1,
          "output": 6.6,
          "cache_read": 0.21
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.1": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-4.5-air": {
        "cost": {
          "input": 0.2,
          "output": 1.1,
          "cache_read": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.3": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.3:tee": {
        "cost": {
          "input": 1.8,
          "output": 5.75,
          "cache_read": 0.45
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-4.7-flash": {
        "cost": {
          "input": 0.07,
          "output": 0.4
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.3-flashx-legal": {
        "cost": {
          "input": 0.37,
          "output": 1.25,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5v-turbo": {
        "cost": {
          "input": 1.2,
          "output": 4,
          "cache_read": 0.24
        },
        "input": [
          "image",
          "text",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.2-fast": {
        "cost": {
          "input": 2.8,
          "output": 8.8,
          "cache_read": 0.56
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-4.6": {
        "cost": {
          "input": 0.6,
          "output": 2.2,
          "cache_read": 0.11
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-4.7": {
        "cost": {
          "input": 0.6,
          "output": 2.2,
          "cache_read": 0.08
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.3-flashx": {
        "cost": {
          "input": 0.37,
          "output": 1.25,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-4.7-flashx": {
        "cost": {
          "input": 0.06,
          "output": 0.4,
          "cache_read": 0.01
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.3-flash:tee": {
        "cost": {
          "input": 0.08,
          "output": 0.5,
          "cache_read": 0.012
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5-turbo": {
        "cost": {
          "input": 1.2,
          "output": 4,
          "cache_read": 0.24
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5.4": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "z-ai/glm-5": {
        "cost": {
          "input": 1,
          "output": 3.2,
          "cache_read": 0.12
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "thinkingmachines/inkling-2-mini:tee": {
        "cost": {
          "input": 0.06,
          "output": 0.24,
          "cache_read": 0.02838
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "thinkingmachines/inkling-small": {
        "cost": {
          "input": 0.45,
          "output": 1.2,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "thinkingmachines/inkling-2-mini": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "reasoning": 0,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "thinkingmachines/inkling-2-small": {
        "cost": {
          "input": 0.3,
          "output": 1,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "thinkingmachines/inkling-2-small:tee": {
        "cost": {
          "input": 0.3,
          "output": 1,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "thinkingmachines/inkling": {
        "cost": {
          "input": 1.2,
          "output": 5,
          "cache_read": 0.27
        },
        "input": [
          "text",
          "image",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "thedrummer/unslopnemo-12b": {
        "cost": {
          "input": 0.4,
          "output": 0.4
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "thedrummer/cydonia-24b-v4.1": {
        "cost": {
          "input": 0.3,
          "output": 0.5,
          "cache_read": 0.15
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "thedrummer/skyfall-36b-v2": {
        "cost": {
          "input": 0.55,
          "output": 0.8,
          "cache_read": 0.25
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "liquid/lfm-2.5-24b-a2b": {
        "cost": {
          "input": 0.05,
          "output": 0.7,
          "cache_read": 0.025
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "liquid/lfm-3-1.7b": {
        "cost": {
          "input": 0.08,
          "output": 0.2,
          "cache_read": 0.02
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "liquid/lfm-3-1.7b:free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "~z-ai/glm-latest": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "~z-ai/glm-latest:tee": {
        "cost": {
          "input": 1.8,
          "output": 5.75,
          "cache_read": 0.45
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "~z-ai/glm-flash-latest:tee": {
        "cost": {
          "input": 0.08,
          "output": 0.5,
          "cache_read": 0.012
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "~z-ai/glm-flash-latest": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "particle/particle-1": {
        "cost": {
          "input": 0.07,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gryphe/mythomax-l2-13b": {
        "cost": {
          "input": 0.08,
          "output": 0.11
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "minimax/minimax-m4": {
        "cost": {
          "input": 0.8,
          "output": 3.1,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "minimax/minimax-m2.7": {
        "cost": {
          "input": 0.6,
          "output": 1.8
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "minimax/minimax-m2.5": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "minimax/minimax-m3.1-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "minimax/minimax-m2.1": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.15
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "minimax/minimax-m3": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "cohere/command-r-08-2024": {
        "cost": {
          "input": 0.15,
          "output": 0.6
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "cohere/command-r-plus-08-2024": {
        "cost": {
          "input": 2.5,
          "output": 10
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "cohere/command-a": {
        "cost": {
          "input": 2.5,
          "output": 10
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "cohere/command-a-plus": {
        "cost": {
          "input": 0.3,
          "output": 1.5,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "cohere/command-r7b-12-2024": {
        "cost": {
          "input": 0.0375,
          "output": 0.15
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "prism-ml/ternary-bonsai-2-9b": {
        "cost": {
          "input": 0.08,
          "output": 0.13,
          "cache_read": 0.04
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "prism-ml/ternary-bonsai-2-27b": {
        "cost": {
          "input": 0.075,
          "output": 0.5,
          "cache_read": 0.0375
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      }
    },
    "clinepass": {
      "cline-pass/mimo-v2.6-flash": {
        "cost": {
          "input": 0.14,
          "output": 0.28,
          "cache_read": 0.0028
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "cline-pass/mimo-v2.6-pro": {
        "cost": {
          "input": 0.435,
          "output": 0.87,
          "cache_read": 0.0036
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "cline-pass/deepseek-v4.1-flash-1017": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "cline-pass/glm-5.3-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "cline-pass/kimi-k3": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "cline-pass/deepseek-v4-flash": {
        "cost": {
          "input": 0.14,
          "output": 0.28,
          "cache_read": 0.0028
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "cline-pass/muse-spark-1.3-contributor": {
        "cost": {
          "input": 0.1,
          "output": 0.2,
          "cache_read": 0.002
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "cline-pass/glm-5.2": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "cline-pass/qwen3.8-max": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "cline-pass/glm-5.3": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "cline-pass/minimax-m3.1-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "cline-pass/kimi-k2.6": {
        "cost": {
          "input": 0.95,
          "output": 4,
          "cache_read": 0.16
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "cline-pass/minimax-m3": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "cline-pass/kimi-k2.7-code": {
        "cost": {
          "input": 0.95,
          "output": 4,
          "cache_read": 0.19
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "cline-pass/deepseek-v4.1-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "cline-pass/qwen3.7-max": {
        "cost": {
          "input": 2.5,
          "output": 7.5,
          "cache_read": 0.5,
          "cache_write": 3.125
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "cline-pass/kimi-k3.1-pro": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "cline-pass/deepseek-v4-pro": {
        "cost": {
          "input": 0.66,
          "output": 1.98,
          "cache_read": 0.022
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "cline-pass/qwen3.7-plus": {
        "cost": {
          "input": 0.4,
          "output": 1.6,
          "cache_read": 0.04,
          "cache_write": 0.5,
          "tiers": [
            {
              "input": 1.2,
              "output": 4.8,
              "cache_read": 0.12,
              "cache_write": 1.5,
              "tier": {
                "type": "context",
                "size": 256000
              }
            }
          ],
          "context_over_200k": {
            "input": 1.2,
            "output": 4.8,
            "cache_read": 0.12,
            "cache_write": 1.5
          }
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      }
    },
    "minimax": {
      "MiniMax-M4": {
        "cost": {
          "input": 0.8,
          "output": 3.1,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "DeepSeek-Flash": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMax-M2.1": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.03,
          "cache_write": 0.375
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMax-M2": {
        "cost": {
          "input": 0.3,
          "output": 1.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMax-M3": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06,
          "tiers": [
            {
              "input": 0.6,
              "output": 2.4,
              "cache_read": 0.12,
              "tier": {
                "type": "context",
                "size": 512000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.6,
            "output": 2.4,
            "cache_read": 0.12
          }
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMax-M3.1-Flash": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMax-M4-Highspeed": {
        "cost": {
          "input": 1.6,
          "output": 6.2,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMax-M2.5": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.03,
          "cache_write": 0.375
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMax-M2.5-highspeed": {
        "cost": {
          "input": 0.6,
          "output": 2.4,
          "cache_read": 0.03,
          "cache_write": 0.375
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMax-M2.7": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06,
          "cache_write": 0.375
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMax-M2.7-highspeed": {
        "cost": {
          "input": 0.6,
          "output": 2.4,
          "cache_read": 0.06,
          "cache_write": 0.375
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    },
    "minimax-cn": {
      "MiniMax-M4": {
        "cost": {
          "input": 0.7491,
          "output": 2.9963,
          "cache_read": 0.0449
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "DeepSeek-Flash": {
        "cost": {
          "input": 0.1498,
          "output": 0.5993,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMax-M2.1": {
        "cost": {
          "input": 0.3137,
          "output": 1.2549,
          "cache_read": 0.0314,
          "cache_write": 0.3922
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMax-M2": {
        "cost": {
          "input": 0.3137,
          "output": 1.2549,
          "cache_read": 0.0314,
          "cache_write": 0.3922
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMax-M3": {
        "cost": {
          "input": 0.3137,
          "output": 1.2549,
          "cache_read": 0.0627,
          "tiers": [
            {
              "input": 0.6275,
              "output": 2.5098,
              "cache_read": 0.1255,
              "tier": {
                "type": "context",
                "size": 512000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.6275,
            "output": 2.5098,
            "cache_read": 0.1255
          }
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMax-M3.1-Flash": {
        "cost": {
          "input": 0.1494,
          "output": 0.5976,
          "cache_read": 0.0149
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMax-M4-Highspeed": {
        "cost": {
          "input": 1.4981,
          "output": 5.9925,
          "cache_read": 0.0899
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMax-M2.5": {
        "cost": {
          "input": 0.3137,
          "output": 1.2549,
          "cache_read": 0.0314,
          "cache_write": 0.3922
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMax-M2.5-highspeed": {
        "cost": {
          "input": 0.6275,
          "output": 2.5098,
          "cache_read": 0.0314,
          "cache_write": 0.3922
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMax-M2.7": {
        "cost": {
          "input": 0.3137,
          "output": 1.2549,
          "cache_read": 0.0627,
          "cache_write": 0.3922
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMax-M2.7-highspeed": {
        "cost": {
          "input": 0.6275,
          "output": 2.5098,
          "cache_read": 0.0627,
          "cache_write": 0.3922
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    },
    "morph": {
      "morph-ergo": {
        "cost": {
          "input": 1,
          "output": 3,
          "cache_read": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "morph-dsv41flash-1017": {
        "cost": {
          "input": 0.12,
          "output": 0.8,
          "cache_read": 0.008
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "morph-dsv4flash": {
        "cost": {
          "input": 0.141953125,
          "output": 0.399625,
          "cache_read": 0.0359375
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "morph-kimik3": {
        "cost": {
          "input": 2.5,
          "output": 14,
          "cache_read": 0.29
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "morph-glm52-744b": {
        "cost": {
          "input": 1.68,
          "output": 5.28,
          "cache_read": 0.312
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "morph-v3-large": {
        "cost": {
          "input": 0.9,
          "output": 1.9
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "morph-dsv41flash-1214": {
        "cost": {
          "input": 0.12,
          "output": 0.8,
          "cache_read": 0.008
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "auto": {
        "cost": {
          "input": 0.85,
          "output": 1.55
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "morph-qwen4-35b-a3b": {
        "cost": {
          "input": 0.06,
          "output": 0.36,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "morph-v3-fast": {
        "cost": {
          "input": 0.8,
          "output": 1.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "morph-dsv41flash": {
        "cost": {
          "input": 0.12,
          "output": 0.8,
          "cache_read": 0.008
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "morph-kimik3-fast": {
        "cost": {
          "input": 6,
          "output": 22.5,
          "cache_read": 0.6
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "morph-glm53-744b": {
        "cost": {
          "input": 1.68,
          "output": 5.28,
          "cache_read": 0.312
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "morph-kimik31": {
        "cost": {
          "input": 2.5,
          "output": 14,
          "cache_read": 0.29
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "morph-glm53flash": {
        "cost": {
          "input": 0.18,
          "output": 0.6,
          "cache_read": 0.036
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      }
    },
    "opencode-zen": {
      "gpt-5-codex": {
        "cost": {
          "input": 1.07,
          "output": 8.5,
          "cache_read": 0.107
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "longcat-2.5-preview-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "ling-3.1-flash-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-flash-vision-exp": {
        "cost": {
          "input": 0.14,
          "output": 0.28,
          "cache_read": 0.028
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "amazon-ergo-1.0": {
        "cost": {
          "input": 1.1,
          "output": 3.3,
          "cache_read": 0.033,
          "cache_write": 1.375
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3-flash": {
        "cost": {
          "input": 0.5,
          "output": 3,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "step-5-preview-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-4-8": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.3-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "ling-3.0-flash-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.1-codex-max": {
        "cost": {
          "input": 1.25,
          "output": 10,
          "cache_read": 0.125
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "muse-spark-1.2-contributor-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "iceman-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k3": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "ling-2.6-flash-free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.6-plus-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-4-neon": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.15,
          "input_audio": 3
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.4,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.4,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "grok-build-0.1": {
        "cost": {
          "input": 1,
          "output": 2,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-5-6": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-haiku-5-5": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125,
          "tiers": [
            {
              "input": 0.5,
              "output": 2.5,
              "cache_read": 0.05,
              "cache_write": 0.625,
              "tier": {
                "type": "context",
                "size": 100000
              }
            }
          ]
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-flash": {
        "cost": {
          "input": 0.14,
          "output": 0.28,
          "cache_read": 0.028
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "mistral-large-4": {
        "cost": {
          "input": 0.68,
          "output": 2.09,
          "cache_read": 0.07
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-4-hydrogen": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.075,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "hy4": {
        "cost": {
          "input": 0.834,
          "output": 2.501,
          "cache_read": 0.042
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "claude-sonnet-5": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5": {
        "cost": {
          "input": 1.07,
          "output": 8.5,
          "cache_read": 0.107
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.1-codex": {
        "cost": {
          "input": 1.07,
          "output": 8.5,
          "cache_read": 0.107
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "fledge-alpha-free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "space-bunny-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "claude-fable-5": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mimo-v2-pro-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6.3-astra": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10,
          "input_audio": 8,
          "tiers": [
            {
              "input": 16,
              "output": 60,
              "cache_read": 0.8,
              "cache_write": 20,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 16,
            "output": 60,
            "cache_read": 0.8,
            "cache_write": 20
          }
        },
        "input": [
          "text",
          "image",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "muse-ember-1.0": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.004,
          "cache_write": 0,
          "tiers": [
            {
              "input": 0.3,
              "output": 1.5,
              "cache_read": 0.012,
              "cache_write": 0,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.3,
            "output": 1.5,
            "cache_read": 0.012,
            "cache_write": 0
          }
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.4-pro": {
        "cost": {
          "input": 30,
          "output": 180,
          "cache_read": 30
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "tidepool-alpha-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "laguna-s-2.1-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k3.1-pro-fast": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.4,
          "cache_write": 4
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.2": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6-astra": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5,
          "tiers": [
            {
              "input": 20,
              "output": 75,
              "cache_read": 2,
              "cache_write": 25,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 20,
            "output": 75,
            "cache_read": 2,
            "cache_write": 25
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "hy4-flash-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "muse-wonder-1.0": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "grok-4.6": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6.2-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.2,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.2,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "muse-spark-1.3": {
        "cost": {
          "input": 1.25,
          "output": 4.25,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "cat-jam-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "minimax-m2.7": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.4": {
        "cost": {
          "input": 2.5,
          "output": 15,
          "cache_read": 0.25,
          "tiers": [
            {
              "input": 5,
              "output": 22.5,
              "cache_read": 0.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 5,
            "output": 22.5,
            "cache_read": 0.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.3-fast": {
        "cost": {
          "input": 2.8,
          "output": 8.8,
          "cache_read": 0.52
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "grok-code": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "ling-3.0-flash-fin-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "grok-4.7": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen4-max-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "trinity-large-preview-free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.6-sol": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.4,
          "cache_write": 5,
          "tiers": [
            {
              "input": 8,
              "output": 30,
              "cache_read": 0.8,
              "cache_write": 10,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 8,
            "output": 30,
            "cache_read": 0.8,
            "cache_write": 10
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-sonnet-5-6": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "longcat-2.5-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-4-5": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "flint-v1.1-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "x-preview-f-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.3-codex-spark": {
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.1": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.8-max": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-5": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4.1-flash-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "north-mini-code-free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "ring-2.6-1t-free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "claude-fable-5-2": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.2,
          "cache_write": 10
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.3": {
        "cost": {
          "input": 0.56,
          "output": 1.76,
          "cache_read": 0.104
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.6-terra": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.2": {
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6.2-astra": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10,
          "tiers": [
            {
              "input": 16,
              "output": 60,
              "cache_read": 0.8,
              "cache_write": 20,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 16,
            "output": 60,
            "cache_read": 0.8,
            "cache_write": 20
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4.1-flash-ultra-fast": {
        "cost": {
          "input": 1.2,
          "output": 4.8,
          "cache_read": 0.024
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.6-luna": {
        "cost": {
          "input": 0.2,
          "output": 1.2,
          "cache_read": 0.02,
          "cache_write": 0.25,
          "tiers": [
            {
              "input": 0.4,
              "output": 1.8,
              "cache_read": 0.04,
              "cache_write": 0.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.4,
            "output": 1.8,
            "cache_read": 0.04,
            "cache_write": 0.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "minimax-m2.5": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "minimax-m3.1-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015,
          "cache_write": 0.15
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "mimo-v2.5-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-helium": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.075,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "crouton-alpha-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k2.5-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-4-carbon": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "input_audio": 4
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-4-argon": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "input_audio": 4
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.5-plus": {
        "cost": {
          "input": 0.2,
          "output": 1.2,
          "cache_read": 0.02,
          "cache_write": 0.25
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.8-flash": {
        "cost": {
          "input": 0.75,
          "output": 3.75,
          "cache_read": 0.075,
          "input_audio": 0.75
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "ling-3.0-tiny-free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3-pro": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "nemotron-3.5-lightning-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "beam-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.1-pro": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "hy3-preview-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "inkling-2-small-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.5-flash-lite": {
        "cost": {
          "input": 0.3,
          "output": 2.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-4-1": {
        "cost": {
          "input": 15,
          "output": 75,
          "cache_read": 1.5,
          "cache_write": 18.75
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mimo-v2-omni-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-flash-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "muse-spark-1.3-contributor-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "ll-alpha-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "minimax-m2.1": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k2.6": {
        "cost": {
          "input": 0.95,
          "output": 4,
          "cache_read": 0.16
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "seaglass-alpha-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "big-pickle": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3-coder": {
        "cost": {
          "input": 0.45,
          "output": 1.8
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.6-flash": {
        "cost": {
          "input": 0.75,
          "output": 3.75,
          "cache_read": 0.075,
          "input_audio": 0.75
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.4-mini": {
        "cost": {
          "input": 0.75,
          "output": 4.5,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-haiku-4-5": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.1,
          "cache_write": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.2-codex": {
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "muse-ember-1.1": {
        "cost": {
          "input": 0.07,
          "output": 0.35,
          "cache_read": 0.002
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "nemotron-3-ultra-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.3-codex": {
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.6-plus": {
        "cost": {
          "input": 0.5,
          "output": 3,
          "cache_read": 0.05,
          "cache_write": 0.625
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "glm-4.6": {
        "cost": {
          "input": 0.6,
          "output": 2.2,
          "cache_read": 0.1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k2.5": {
        "cost": {
          "input": 0.6,
          "output": 3,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "pulse-alpha-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "claude-sonnet-4-5": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3.75,
          "tiers": [
            {
              "input": 6,
              "output": 22.5,
              "cache_read": 0.6,
              "cache_write": 7.5,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 6,
            "output": 22.5,
            "cache_read": 0.6,
            "cache_write": 7.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "hy3-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "minimax-m3-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "nemotron-3-super-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "mimo-v2.6-flash-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "muse-ember-1.1-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4.1-flash-fast": {
        "cost": {
          "input": 0.6,
          "output": 2.4,
          "cache_read": 0.012
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "muse-spark-1.2": {
        "cost": {
          "input": 1.25,
          "output": 4.25,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "longcat-2.0-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "nemotron-3.5-super-vl-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.3-flash-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.7-flash": {
        "cost": {
          "input": 0.75,
          "output": 3.75,
          "cache_read": 0.075,
          "input_audio": 0.75
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "glm-4.7": {
        "cost": {
          "input": 0.6,
          "output": 2.2,
          "cache_read": 0.1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "minimax-m2.1-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.8-omni-flash": {
        "cost": {
          "input": 0.113,
          "output": 0.382,
          "cache_read": 0.014,
          "cache_write": 0.113
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "grok-4.5": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.3,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 0.6,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 0.6
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.8-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.47,
          "cache_read": 0.016,
          "cache_write": 0.2
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "flint-40b-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "tinsel-alpha-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k2-thinking": {
        "cost": {
          "input": 0.4,
          "output": 2.5,
          "cache_read": 0.4
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "glm-4.7-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.1-codex-mini": {
        "cost": {
          "input": 0.25,
          "output": 2,
          "cache_read": 0.025
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-4-7": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "minimax-m3": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6.1-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.2,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.2,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "minimax-m2.5-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6-luna": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125,
          "tiers": [
            {
              "input": 0.2,
              "output": 0.75,
              "cache_read": 0.02,
              "cache_write": 0.25,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.2,
            "output": 0.75,
            "cache_read": 0.02,
            "cache_write": 0.25
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k2": {
        "cost": {
          "input": 0.4,
          "output": 2.5,
          "cache_read": 0.4
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.4-nano": {
        "cost": {
          "input": 0.2,
          "output": 1.25,
          "cache_read": 0.02
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-4-6": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.5-pro": {
        "cost": {
          "input": 30,
          "output": 180,
          "cache_read": 30
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5-nano": {
        "cost": {
          "input": 0.05,
          "output": 0.4,
          "cache_read": 0.005
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "claude-3-5-haiku": {
        "cost": {
          "input": 0.8,
          "output": 4,
          "cache_read": 0.08,
          "cache_write": 1
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-sonnet-4": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3.75,
          "tiers": [
            {
              "input": 6,
              "output": 22.5,
              "cache_read": 0.6,
              "cache_write": 7.5,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 6,
            "output": 22.5,
            "cache_read": 0.6,
            "cache_write": 7.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.1": {
        "cost": {
          "input": 1.07,
          "output": 8.5,
          "cache_read": 0.107
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "claude-sonnet-5-5": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-fable-5-1": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 0.25,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5": {
        "cost": {
          "input": 1,
          "output": 3.2,
          "cache_read": 0.2
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "claude-sonnet-4-6": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3.75
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "exo-free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-5-5": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.5": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 10,
              "output": 45,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 10,
            "output": 45,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4.1-flash": {
        "cost": {
          "input": 0.12,
          "output": 0.48,
          "cache_read": 0.0024
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.5-flash": {
        "cost": {
          "input": 1.5,
          "output": 9,
          "cache_read": 0.15,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k3.1-pro": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-pro": {
        "cost": {
          "input": 1.74,
          "output": 3.48,
          "cache_read": 0.145
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "subq-savant-1.4-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "nemotron-3.5-super-vl": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.02
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "minimax-m3.1-flash-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "mimo-v2-flash-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    },
    "opencode-go": {
      "longcat-2.5-preview-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "mimo-v2.6-flash": {
        "cost": {
          "input": 0.14,
          "output": 0.28,
          "cache_read": 0.0028
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "mimo-v2.6-pro": {
        "cost": {
          "input": 0.435,
          "output": 0.87,
          "cache_read": 0.003625
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "step-5-preview-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.3-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "minimax-m4": {
        "cost": {
          "input": 0.8,
          "output": 3.1,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k3": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "step-5": {
        "cost": {
          "input": 1,
          "output": 2.7,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "claude-haiku-5-5": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125,
          "tiers": [
            {
              "input": 0.5,
              "output": 2.5,
              "cache_read": 0.05,
              "cache_write": 0.625,
              "tier": {
                "type": "context",
                "size": 100000
              }
            }
          ]
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "hy4": {
        "cost": {
          "input": 0.834,
          "output": 2.501,
          "cache_read": 0.042
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "hy4-preview": {
        "cost": {
          "input": 0.834,
          "output": 2.501,
          "cache_read": 0.042
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "muse-spark-1.3-contributor": {
        "cost": {
          "input": 0.1,
          "output": 0.2,
          "cache_read": 0.002
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k3.1-pro-fast": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.4,
          "cache_write": 4
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.2": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "space-bunny": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.03,
          "cache_write": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k3.2-flash": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006,
          "cache_write": 0.3
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "cat-jam-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "minimax-m2.7": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06,
          "cache_write": 0.375
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.3-fast": {
        "cost": {
          "input": 2.8,
          "output": 8.8,
          "cache_read": 0.52
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "grok-4.7": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "muse-spark-1.2-contributor": {
        "cost": {
          "input": 0.1,
          "output": 0.2,
          "cache_read": 0.002
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf",
          "audio"
        ],
        "output": [
          "text"
        ]
      },
      "longcat-2.5-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.8-max": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.25,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "beam-contributor": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "mimo-v2.5-pro": {
        "cost": {
          "input": 0.435,
          "output": 0.87,
          "cache_read": 0.003625
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.3": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "qwen4-max": {
        "cost": {
          "input": 1.5,
          "output": 4.5,
          "cache_read": 0.075,
          "cache_write": 1.875
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-5.6-luna": {
        "cost": {
          "input": 0.2,
          "output": 1.2,
          "cache_read": 0.02,
          "cache_write": 0.25,
          "tiers": [
            {
              "input": 0.4,
              "output": 1.8,
              "cache_read": 0.04,
              "cache_write": 0.5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.4,
            "output": 1.8,
            "cache_read": 0.04,
            "cache_write": 0.5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "minimax-m3.1-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "crouton-alpha-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-4-argon": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "input_audio": 4
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "beam-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "hungerg-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "iceman-contributor-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "step-5-preview": {
        "cost": {
          "input": 1,
          "output": 2.7,
          "cache_read": 0.1
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "muse-ember-1.1": {
        "cost": {
          "input": 0.07,
          "output": 0.35,
          "cache_read": 0.002
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "hy4-flash": {
        "cost": {
          "input": 0.07,
          "output": 0.281,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "muse-ember-1.1-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4.1-flash-fast": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.8-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.47,
          "cache_read": 0.016,
          "cache_write": 0.2
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "minimax-m3": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06,
          "tiers": [
            {
              "input": 0.6,
              "output": 2.4,
              "cache_read": 0.12,
              "tier": {
                "type": "context",
                "size": 512000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.6,
            "output": 2.4,
            "cache_read": 0.12
          }
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-6-luna": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125,
          "tiers": [
            {
              "input": 0.2,
              "output": 0.75,
              "cache_read": 0.02,
              "cache_write": 0.25,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.2,
            "output": 0.75,
            "cache_read": 0.02,
            "cache_write": 0.25
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "hy3": {
        "cost": {
          "input": 0.14,
          "output": 0.58,
          "cache_read": 0.035
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "mimo-v2.5": {
        "cost": {
          "input": 0.14,
          "output": 0.28,
          "cache_read": 0.0028
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.4": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-4-argon-contributor": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "input_audio": 4
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "longcat-2.5": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006,
          "cache_write": 0
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4.1-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.003
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k3.1-pro": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-pro": {
        "cost": {
          "input": 0.66,
          "output": 1.98,
          "cache_read": 0.022
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "subq-savant-1.4-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "longcat-2.0": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "minimax-m3.1-flash-free": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "qwen3.7-plus": {
        "cost": {
          "input": 0.4,
          "output": 1.6,
          "cache_read": 0.04,
          "cache_write": 0.5,
          "tiers": [
            {
              "input": 1.2,
              "output": 4.8,
              "cache_read": 0.12,
              "cache_write": 1.5,
              "tier": {
                "type": "context",
                "size": 256000
              }
            }
          ],
          "context_over_200k": {
            "input": 1.2,
            "output": 4.8,
            "cache_read": 0.12,
            "cache_write": 1.5
          }
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      }
    },
    "paraloncloud": {
      "qwen3.8-27b": {
        "cost": {
          "input": 0.12,
          "output": 1.7,
          "reasoning": 1.7
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      }
    },
    "perplexity": {
      "sonar-pro": {
        "cost": {
          "input": 3,
          "output": 15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "sonar-reasoning-pro": {
        "cost": {
          "input": 2,
          "output": 8
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "sonar": {
        "cost": {
          "input": 1,
          "output": 1
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "sonar-deep-research": {
        "cost": {
          "input": 2,
          "output": 8,
          "reasoning": 3
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    },
    "perplexity-agent": {
      "google/gemini-4-neon": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-4-hydrogen": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-4-carbon": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-4-argon": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.8-flash": {
        "cost": {
          "input": 0.75,
          "output": 3.75,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.5-flash-lite": {
        "cost": {
          "input": 0.3,
          "output": 2.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.6-flash": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.1-pro-preview": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3.7-flash": {
        "cost": {
          "input": 0.75,
          "output": 3.75,
          "cache_read": 0.075
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemini-3-flash-preview": {
        "cost": {
          "input": 0.5,
          "output": 3,
          "cache_read": 0.05,
          "tiers": [
            {
              "input": 0.5,
              "output": 3,
              "cache_read": 0.05,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.5,
            "output": 3,
            "cache_read": 0.05
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "xai/grok-4.20-reasoning": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "xai/grok-4.20-non-reasoning": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "xai/grok-4.6": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "xai/grok-4.7": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5,
          "cache_write": 2,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "xai/grok-4.20-multi-agent": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "xai/grok-4.3": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "xai/grok-4.5": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.3,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 0.6,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 0.6
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "perplexity/glm-5.3-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "perplexity/kimi-k3": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "perplexity/sonar": {
        "cost": {
          "input": 0.25,
          "output": 2.5,
          "cache_read": 0.0625
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "perplexity/glm-5.3": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.26
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "perplexity/nemotron-3.5-super-120b-a12b": {
        "cost": {
          "input": 0.2,
          "output": 0.5,
          "cache_read": 0.04
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "perplexity/deepseek-v4-pro-0813": {
        "cost": {
          "input": 1.32,
          "output": 3.96,
          "cache_read": 0.044
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-4-8": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-haiku-5-5": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125,
          "tiers": [
            {
              "input": 0.5,
              "output": 2.5,
              "cache_read": 0.05,
              "tier": {
                "type": "context",
                "size": 100000
              }
            }
          ]
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-sonnet-5": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-fable-5": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-4-5": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-5": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-haiku-4-5": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.1,
          "cache_write": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-sonnet-4-5": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3.75
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-4-7": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-4-6": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-sonnet-5-5": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-fable-5-1": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 0.25,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-sonnet-4-6": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3.75
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "anthropic/claude-opus-5-5": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-astra": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5,
          "tiers": [
            {
              "input": 20,
              "output": 75,
              "cache_read": 2,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 20,
            "output": 75,
            "cache_read": 2
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5-mini": {
        "cost": {
          "input": 0.25,
          "output": 2,
          "cache_read": 0.025
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.2-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.2,
              "cache_write": 5,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.2,
            "cache_write": 5
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.4": {
        "cost": {
          "input": 2.5,
          "output": 15,
          "cache_read": 0.25
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.6-sol": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.4,
          "cache_write": 5,
          "tiers": [
            {
              "input": 8,
              "output": 30,
              "cache_read": 0.8,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 8,
            "output": 30,
            "cache_read": 0.8
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.6-terra": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.2": {
        "cost": {
          "input": 1.75,
          "output": 14,
          "cache_read": 0.175
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.2-astra": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.4,
          "cache_write": 10,
          "tiers": [
            {
              "input": 16,
              "output": 60,
              "cache_read": 0.8,
              "cache_write": 20,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 16,
            "output": 60,
            "cache_read": 0.8,
            "cache_write": 20
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.6-luna": {
        "cost": {
          "input": 0.2,
          "output": 1.2,
          "cache_read": 0.02,
          "cache_write": 0.25,
          "tiers": [
            {
              "input": 0.4,
              "output": 1.8,
              "cache_read": 0.04,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.4,
            "output": 1.8,
            "cache_read": 0.04
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.1-sol": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5,
          "tiers": [
            {
              "input": 4,
              "output": 15,
              "cache_read": 0.2,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 15,
            "cache_read": 0.2
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6-luna": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125,
          "tiers": [
            {
              "input": 0.2,
              "output": 0.75,
              "cache_read": 0.02,
              "tier": {
                "type": "context",
                "size": 272000
              }
            }
          ],
          "context_over_200k": {
            "input": 0.2,
            "output": 0.75,
            "cache_read": 0.02
          }
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-6.1-terra": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.05,
          "cache_write": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.1": {
        "cost": {
          "input": 1.25,
          "output": 10,
          "cache_read": 0.125
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-5.5": {
        "cost": {
          "input": 5,
          "output": 30,
          "cache_read": 0.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      }
    },
    "poolside": {
      "poolside/laguna-s-2.1": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "poolside/laguna-xs-2.1": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "poolside/laguna-m.1": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0,
          "cache_write": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    },
    "sambanova": {
      "GLM-5.3": {
        "cost": {
          "input": 2.8,
          "output": 8.8,
          "cache_read": 0.14
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "MiniMax-M3.1-Flash": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gpt-oss-120b": {
        "cost": {
          "input": 0.22,
          "output": 0.59
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gemma-4-31B-it": {
        "cost": {
          "input": 0.38,
          "output": 1.15
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      }
    },
    "tokenrouter": {
      "z-ai/glm-5.3-free": {
        "cost": {
          "input": 0,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    },
    "vertex": {
      "claude-sonnet-4-6@default": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3.75
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-4-neon": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.15,
          "input_audio": 3
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-5-6@default": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-4-7@default": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-4-hydrogen": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.075,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mistral-small-2503": {
        "cost": {
          "input": 0.1,
          "output": 0.3
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3-pro-image": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "gemini-2.5-flash-tts": {
        "cost": {
          "input": 0.5,
          "output": 10
        },
        "input": [
          "text"
        ],
        "output": [
          "audio"
        ]
      },
      "claude-sonnet-5-6@default": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-5@default": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.1-flash-image": {
        "cost": {
          "input": 0.5,
          "output": 3,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "claude-fable-5-2@default": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.2,
          "cache_write": 10
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-haiku-4-5@20251001": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.1,
          "cache_write": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-4-6@default": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.1-flash-lite-image": {
        "cost": {
          "input": 0.25,
          "output": 1.5,
          "cache_read": 0.025
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "claude-sonnet-5-5@default": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-4-8@default": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "codestral-2": {
        "cost": {
          "input": 0.3,
          "output": 0.9
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-nano-banana-2.1": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "gemini-4-carbon": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "input_audio": 4
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-4-argon": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "input_audio": 4
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.1-pro-preview-customtools": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.8-flash": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-embedding-001": {
        "cost": {
          "input": 0.15,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.5-flash-lite": {
        "cost": {
          "input": 0.3,
          "output": 2.5,
          "cache_read": 0.03,
          "input_audio": 0.3
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mistral-medium-3": {
        "cost": {
          "input": 0.4,
          "output": 2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "claude-fable-5@default": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-5-5@default": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.6-flash": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-sonnet-5@default": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.1-pro-preview": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.1-flash-lite": {
        "cost": {
          "input": 0.25,
          "output": 1.5,
          "cache_read": 0.025,
          "input_audio": 0.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-fable-5-1@default": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 0.25,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.7-flash": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-2.5-flash-image": {
        "cost": {
          "input": 0.3,
          "output": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "gemini-2.5-pro-tts": {
        "cost": {
          "input": 1,
          "output": 20
        },
        "input": [
          "text"
        ],
        "output": [
          "audio"
        ]
      },
      "gemini-3-flash-preview": {
        "cost": {
          "input": 0.5,
          "output": 3,
          "cache_read": 0.05,
          "input_audio": 1
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-haiku-5-5@default": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125,
          "tiers": [
            {
              "input": 0.5,
              "output": 2.5,
              "cache_read": 0.05,
              "cache_write": 0.625,
              "tier": {
                "type": "context",
                "size": 100000
              }
            }
          ]
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-4-5@20251101": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.5-flash": {
        "cost": {
          "input": 1.5,
          "output": 9,
          "cache_read": 0.15,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemma-4-26b-a4b-it-maas": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "zai-org/glm-5.2-maas": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.14
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "meta/llama-4-maverick-17b-128e-instruct-maas": {
        "cost": {
          "input": 0.35,
          "output": 1.15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "meta/llama-4-scout-17b-16e-instruct-maas": {
        "cost": {
          "input": 0.25,
          "output": 0.7
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "xai/grok-4.20-reasoning": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 2.5,
              "output": 5,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 2.5,
            "output": 5,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "xai/grok-4.20-non-reasoning": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 2.5,
              "output": 5,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 2.5,
            "output": 5,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "xai/grok-4.6": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "xai/grok-4.7": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "xai/grok-4.3": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/deepseek-v4.1-flash-maas": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/deepseek-v4.1-flash-1017-maas": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-oss-120b-maas": {
        "cost": {
          "input": 0.09,
          "output": 0.36
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    },
    "vertex-partner": {
      "claude-sonnet-4-6@default": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3,
          "cache_write": 3.75
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-4-neon": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.15,
          "input_audio": 3
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-5-6@default": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-4-7@default": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-4-hydrogen": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.075,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mistral-small-2503": {
        "cost": {
          "input": 0.1,
          "output": 0.3
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3-pro-image": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "gemini-2.5-flash-tts": {
        "cost": {
          "input": 0.5,
          "output": 10
        },
        "input": [
          "text"
        ],
        "output": [
          "audio"
        ]
      },
      "claude-sonnet-5-6@default": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-5@default": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.1-flash-image": {
        "cost": {
          "input": 0.5,
          "output": 3,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "claude-fable-5-2@default": {
        "cost": {
          "input": 8,
          "output": 40,
          "cache_read": 0.2,
          "cache_write": 10
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-haiku-4-5@20251001": {
        "cost": {
          "input": 1,
          "output": 5,
          "cache_read": 0.1,
          "cache_write": 1.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-4-6@default": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.1-flash-lite-image": {
        "cost": {
          "input": 0.25,
          "output": 1.5,
          "cache_read": 0.025
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "claude-sonnet-5-5@default": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.1,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-4-8@default": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "codestral-2": {
        "cost": {
          "input": 0.3,
          "output": 0.9
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-nano-banana-2.1": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image",
          "video",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "gemini-4-carbon": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "input_audio": 4
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-4-argon": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "input_audio": 4
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.1-pro-preview-customtools": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.8-flash": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-embedding-001": {
        "cost": {
          "input": 0.15,
          "output": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.5-flash-lite": {
        "cost": {
          "input": 0.3,
          "output": 2.5,
          "cache_read": 0.03,
          "input_audio": 0.3
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "mistral-medium-3": {
        "cost": {
          "input": 0.4,
          "output": 2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "claude-fable-5@default": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 1,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-5-5@default": {
        "cost": {
          "input": 4,
          "output": 20,
          "cache_read": 0.2,
          "cache_write": 5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.6-flash": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-sonnet-5@default": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2,
          "cache_write": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.1-pro-preview": {
        "cost": {
          "input": 2,
          "output": 12,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 4,
              "output": 18,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 18,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.1-flash-lite": {
        "cost": {
          "input": 0.25,
          "output": 1.5,
          "cache_read": 0.025,
          "input_audio": 0.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-fable-5-1@default": {
        "cost": {
          "input": 10,
          "output": 50,
          "cache_read": 0.25,
          "cache_write": 12.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.7-flash": {
        "cost": {
          "input": 1.5,
          "output": 7.5,
          "cache_read": 0.15,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-2.5-flash-image": {
        "cost": {
          "input": 0.3,
          "output": 2.5
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text",
          "image"
        ]
      },
      "gemini-2.5-pro-tts": {
        "cost": {
          "input": 1,
          "output": 20
        },
        "input": [
          "text"
        ],
        "output": [
          "audio"
        ]
      },
      "gemini-3-flash-preview": {
        "cost": {
          "input": 0.5,
          "output": 3,
          "cache_read": 0.05,
          "input_audio": 1
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-haiku-5-5@default": {
        "cost": {
          "input": 0.1,
          "output": 0.5,
          "cache_read": 0.01,
          "cache_write": 0.125,
          "tiers": [
            {
              "input": 0.5,
              "output": 2.5,
              "cache_read": 0.05,
              "cache_write": 0.625,
              "tier": {
                "type": "context",
                "size": 100000
              }
            }
          ]
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "claude-opus-4-5@20251101": {
        "cost": {
          "input": 5,
          "output": 25,
          "cache_read": 0.5,
          "cache_write": 6.25
        },
        "input": [
          "text",
          "image",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "gemini-3.5-flash": {
        "cost": {
          "input": 1.5,
          "output": 9,
          "cache_read": 0.15,
          "input_audio": 1.5
        },
        "input": [
          "text",
          "image",
          "video",
          "audio",
          "pdf"
        ],
        "output": [
          "text"
        ]
      },
      "google/gemma-4-26b-a4b-it-maas": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "zai-org/glm-5.2-maas": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.14
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "meta/llama-4-maverick-17b-128e-instruct-maas": {
        "cost": {
          "input": 0.35,
          "output": 1.15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "meta/llama-4-scout-17b-16e-instruct-maas": {
        "cost": {
          "input": 0.25,
          "output": 0.7
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "xai/grok-4.20-reasoning": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 2.5,
              "output": 5,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 2.5,
            "output": 5,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "xai/grok-4.20-non-reasoning": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2,
          "tiers": [
            {
              "input": 2.5,
              "output": 5,
              "cache_read": 0.4,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 2.5,
            "output": 5,
            "cache_read": 0.4
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "xai/grok-4.6": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "xai/grok-4.7": {
        "cost": {
          "input": 2,
          "output": 6,
          "cache_read": 0.5,
          "tiers": [
            {
              "input": 4,
              "output": 12,
              "cache_read": 1,
              "tier": {
                "type": "context",
                "size": 200000
              }
            }
          ],
          "context_over_200k": {
            "input": 4,
            "output": 12,
            "cache_read": 1
          }
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "xai/grok-4.3": {
        "cost": {
          "input": 1.25,
          "output": 2.5,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/deepseek-v4.1-flash-maas": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-ai/deepseek-v4.1-flash-1017-maas": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "openai/gpt-oss-120b-maas": {
        "cost": {
          "input": 0.09,
          "output": 0.36
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    },
    "kimchi": {
      "deepseek-v4.1-flash-1214": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4.1-flash-1017": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.3-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.5,
          "cache_read": 0.03
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k3": {
        "cost": {
          "input": 3,
          "output": 15,
          "cache_read": 0.3
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "ergo-1.0": {
        "cost": {
          "input": 1,
          "output": 3,
          "cache_read": 0.03
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "gemma-4-31b": {
        "cost": {
          "input": 0.09,
          "output": 0.34,
          "cache_read": 0.05
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.3": {
        "cost": {
          "input": 1.4,
          "output": 4.4,
          "cache_read": 0.14
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "minimax-m3.1-flash": {
        "cost": {
          "input": 0.15,
          "output": 0.6,
          "cache_read": 0.015
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "muse-spark-open-fp4": {
        "cost": {
          "input": 1.25,
          "output": 4.25,
          "cache_read": 0.15
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "minimax-m3": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.06
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4.1-flash": {
        "cost": {
          "input": 0.3,
          "output": 1.2,
          "cache_read": 0.006
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-flash-0731": {
        "cost": {
          "input": 0.14,
          "output": 0.28,
          "cache_read": 0.07
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k3.1-pro": {
        "cost": {
          "input": 2,
          "output": 10,
          "cache_read": 0.2
        },
        "input": [
          "text",
          "image"
        ],
        "output": [
          "text"
        ]
      }
    },
    "volcengine-ark": {
      "deepseek-v4.1-flash-1214": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.3-flash": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "doubao-seed-2.1-pro": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-flash": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.3": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4.1-flash-economy": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k2.8-preview": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "doubao-seed-2.0-mini": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "doubao-seed-evolving": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "doubao-seed-2.1-lite": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "audio",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "glm-5.4": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4.1-flash": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "kimi-k3.1-pro": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text",
          "image",
          "video"
        ],
        "output": [
          "text"
        ]
      },
      "deepseek-v4-pro": {
        "cost": {
          "input": 0,
          "output": 0,
          "cache_read": 0
        },
        "input": [
          "text"
        ],
        "output": [
          "text"
        ]
      }
    }
  },
  "estimates": {
    "deepseek": [
      "deepseek-v4-pro"
    ],
    "mistral": [
      "zai-glm-5-3"
    ],
    "groq": [
      "meta-llama/llama-prompt-guard-2-22m",
      "meta-llama/llama-prompt-guard-2-86m",
      "openai/gpt-oss-120b",
      "openai/gpt-oss-20b",
      "openai/gpt-oss-safeguard-20b"
    ],
    "cohere": [
      "c4ai-aya-expanse-32b",
      "command-a-03-2025",
      "command-a-reasoning-08-2025",
      "command-a-translate-08-2025",
      "command-r-08-2024",
      "command-r-plus-08-2024",
      "command-r7b-12-2024",
      "command-r7b-arabic-02-2025"
    ],
    "openrouter": [
      "aion-labs/aion-2.0",
      "aion-labs/aion-3.0",
      "aion-labs/aion-3.0-mini",
      "aion-labs/aion-3.5",
      "aion-labs/aion-3.5-mini",
      "aion-labs/aion-rp-llama-3.1-8b",
      "amazon/ergo-1.0",
      "amazon/ergo-1.0:tee",
      "amazon/nova-micro-v1",
      "baidu/ernie-5.5-flash-preview",
      "baidu/ernie-light-dt-1.0-intl",
      "cognitivecomputations/dolphin-mistral-24b-venice-edition",
      "cohere/command-a",
      "cohere/command-r-08-2024",
      "cohere/command-r-plus-08-2024",
      "cohere/command-r7b-12-2024",
      "deepseek/deepseek-chat",
      "deepseek/deepseek-chat-v3-0324",
      "deepseek/deepseek-chat-v3.1",
      "deepseek/deepseek-r1-0528",
      "deepseek/deepseek-v3.1-terminus",
      "deepseek/deepseek-v3.2",
      "deepseek/deepseek-v3.2-exp",
      "deepseek/deepseek-v4-flash",
      "deepseek/deepseek-v4-flash-0731",
      "deepseek/deepseek-v4-pro",
      "deepseek/deepseek-v4-pro-0813",
      "google/gemma-2-27b-it",
      "gryphe/mythomax-l2-13b",
      "ibm-granite/granite-4.2-8b",
      "inclusionai/ling-3.0-flash",
      "inclusionai/ling-3.1-flash",
      "inference-net/schematron-v2-small",
      "inference-net/schematron-v2-turbo",
      "kt/midm-k-3.0-pro",
      "liquid/lfm-2.5-24b-a2b",
      "liquid/lfm-3-1.7b",
      "meta-llama/llama-3.1-70b-instruct",
      "meta-llama/llama-3.1-8b-instruct",
      "meta-llama/llama-3.2-3b-instruct",
      "meta-llama/llama-3.3-70b-instruct",
      "microsoft/phi-4",
      "minimax/minimax-m2.5",
      "minimax/minimax-m2.7",
      "mistralai/mistral-nemo",
      "mistralai/mistral-small-24b-instruct-2501",
      "morph/morph-v3-fast",
      "morph/morph-v3-large",
      "motif-technologies/motif-3",
      "nousresearch/hermes-4-405b",
      "nvidia/nemotron-3-nano-30b-a3b",
      "nvidia/nemotron-3-super-120b-a12b",
      "nvidia/nemotron-3-ultra-550b-a55b",
      "nvidia/nemotron-3.5-lightning",
      "openai/gpt-oss-120b",
      "openai/gpt-oss-20b",
      "openai/gpt-oss-safeguard-20b",
      "perplexity/sonar-deep-research",
      "prime-intellect/intellect-4",
      "qwen/qwen-2.5-72b-instruct",
      "qwen/qwen-2.5-coder-32b-instruct",
      "qwen/qwen3-14b",
      "qwen/qwen3-235b-a22b-2507",
      "qwen/qwen3-30b-a3b",
      "qwen/qwen3-30b-a3b-instruct-2507",
      "qwen/qwen3-32b",
      "qwen/qwen3-coder",
      "qwen/qwen3-coder-30b-a3b-instruct",
      "qwen/qwen3-coder-next",
      "qwen/qwen3-next-80b-a3b-instruct",
      "qwen/qwen3.7-max",
      "qwen/qwen3.8-2.4t-a95b",
      "reflection/beam-1.0-501b-a23b",
      "rekaai/reka-flash-3",
      "relace/relace-apply-3",
      "relace/relace-search",
      "ricursiveai/ripple-65b-preview",
      "sao10k/l3-lunaris-8b",
      "tencent/hy-mt2-1.8b",
      "tencent/hy-mt2-30b-a3b",
      "tencent/hy-mt2-7b",
      "thedrummer/cydonia-24b-v4.1",
      "thedrummer/skyfall-36b-v2",
      "thedrummer/unslopnemo-12b",
      "tngtech/deepseek-r1t2-chimera",
      "upstage/solar-mini-4-5",
      "upstage/solar-pro-4-contributor",
      "upstage/solar-pro4",
      "writer/palmyra-x5",
      "z-ai/glm-4.5-air",
      "z-ai/glm-4.6",
      "z-ai/glm-4.7",
      "z-ai/glm-4.7-flash",
      "z-ai/glm-5",
      "z-ai/glm-5.1",
      "z-ai/glm-5.1:tee",
      "z-ai/glm-5.2",
      "z-ai/glm-5.3",
      "z-ai/glm-5.3-prime",
      "z-ai/glm-5.3:tee",
      "~deepseek/deepseek-pro-latest",
      "~deepseek/deepseek-v4-flash-latest",
      "~z-ai/glm-latest:tee"
    ],
    "vercel-ai-gateway": [
      "alibaba/qwen-3-14b",
      "alibaba/qwen-3-30b",
      "alibaba/qwen-3-32b",
      "alibaba/qwen3-coder-30b-a3b",
      "alibaba/qwen3-coder-next",
      "alibaba/qwen3-next-80b-a3b-instruct",
      "alibaba/qwen3.7-max",
      "amazon/ergo-1.0",
      "amazon/nova-micro",
      "cohere/command-a",
      "deepseek/deepseek-r1",
      "deepseek/deepseek-v3.1",
      "deepseek/deepseek-v3.2",
      "deepseek/deepseek-v3.2-thinking",
      "deepseek/deepseek-v4-flash",
      "deepseek/deepseek-v4-flash-0731",
      "deepseek/deepseek-v4-pro",
      "deepseek/deepseek-v4-pro-0813",
      "humansand/ampersand-v0.1",
      "inception/mercury-3",
      "inclusionai/ling-3.0-flash",
      "inclusionai/ling-3.0-flash-fin",
      "inclusionai/ling-3.0-flash-sante",
      "inclusionai/ling-3.1-flash",
      "inclusionai/ling-3.1-flash-1019",
      "inference-net/schematron-v2-small",
      "inference-net/schematron-v2-turbo",
      "liquid/lfm2.5-24b-a2b",
      "meta/llama-3.1-70b",
      "meta/llama-3.1-8b",
      "meta/llama-3.3-70b",
      "minimax/minimax-m2.1",
      "minimax/minimax-m2.5",
      "mistral/codestral",
      "mistral/mistral-nemo",
      "mixedbread/toast-1",
      "morph/morph-v3-fast",
      "morph/morph-v3-large",
      "nvidia/nemotron-3-super-120b-a12b",
      "nvidia/nemotron-3-ultra-550b-a55b",
      "nvidia/nemotron-3.5-lightning",
      "nvidia/nemotron-nano-9b-v2",
      "openai/gpt-oss-120b",
      "openai/gpt-oss-20b",
      "openai/gpt-oss-safeguard-120b",
      "openai/gpt-oss-safeguard-20b",
      "openai/o3-mini",
      "reflection/beam",
      "tencent/hy-mt2-lite",
      "tencent/hy-mt2-plus",
      "tencent/hy-mt2-pro",
      "tencent/hy3",
      "tencent/hy4-preview",
      "zai/glm-4.5",
      "zai/glm-4.5-air",
      "zai/glm-4.6",
      "zai/glm-4.7",
      "zai/glm-4.7-flash",
      "zai/glm-4.7-flashx",
      "zai/glm-5",
      "zai/glm-5-turbo",
      "zai/glm-5.1",
      "zai/glm-5.2",
      "zai/glm-5.2-fast",
      "zai/glm-5.3",
      "zai/glm-5.3-fast"
    ],
    "chutes": [
      "Amazon-FMR/Ergo-TEE",
      "Qwen/Qwen3.8-2.4T-A95B",
      "dealignai/GLM-5.3-Flash-UNCENSORED-TEE",
      "deepseek-ai/DeepSeek-V4-Pro-0813",
      "zai-org/GLM-5.1-TEE",
      "zai-org/GLM-5.2-Fast",
      "zai-org/GLM-5.2-TEE",
      "zai-org/GLM-5.3"
    ],
    "cloudflare-ai": [
      "@cf/aisingapore/gemma-sea-lion-v4-27b-it",
      "@cf/daily-co/phonellm-mini-alpha-2",
      "@cf/ibm-granite/granite-4.0-h-micro",
      "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
      "@cf/meta/llama-guard-3-8b",
      "@cf/openai/gpt-oss-120b",
      "@cf/openai/gpt-oss-20b",
      "@cf/qwen/qwen2.5-coder-32b-instruct",
      "@cf/zai-org/glm-4.7-flash",
      "@cf/zai-org/glm-5.3"
    ],
    "together": [
      "ricursive-ai/Ripple-65B-Preview",
      "zai-org/GLM-5.2",
      "zai-org/GLM-5.3"
    ],
    "fireworks": [
      "accounts/fireworks/models/glm-5p3",
      "accounts/fireworks/models/nemotron-3-ultra-nvfp4",
      "accounts/fireworks/models/nemotron-lightning-3p5-30b-a3b",
      "accounts/fireworks/models/qwen3p8-2p4t-a95b",
      "accounts/fireworks/routers/glm-5p3-fast",
      "accounts/fireworks/routers/glm-5p3-flex",
      "accounts/fireworks/routers/glm-5p3-flex-spot",
      "accounts/fireworks/routers/glm-5p3-spot",
      "accounts/fireworks/routers/glm-5p3-us",
      "accounts/fireworks/routers/glm-5p3-us-spot",
      "accounts/fireworks/routers/glm-fast-latest",
      "accounts/fireworks/routers/glm-latest",
      "accounts/fireworks/routers/nemotron-3-ultra-nvfp4-spot",
      "accounts/fireworks/routers/nemotron-lightning-3p5-30b-a3b-spot"
    ],
    "nebius": [
      "MiniMaxAI/MiniMax-M3",
      "NousResearch/Hermes-4-405B",
      "Qwen/Qwen3-30B-A3B-Instruct-2507",
      "deepseek-ai/DeepSeek-V4-Pro-0813",
      "nvidia/NVIDIA-Nemotron-3-Nano-30B-A3B",
      "nvidia/Nemotron-3-Ultra-550b-a55b",
      "nvidia/Nemotron-3_5-Lightning",
      "nvidia/nemotron-3-super-120b-a12b",
      "openai/gpt-oss-120b",
      "reflection/beam",
      "zai-org/GLM-5.2",
      "zai-org/GLM-5.3",
      "zai-org/GLM-5.4"
    ],
    "cerebras": [
      "gpt-oss-120b"
    ],
    "siliconflow": [
      "ByteDance-Seed/Seed-OSS-36B-Instruct",
      "MiniMaxAI/MiniMax-M2.5",
      "Qwen/Qwen2.5-72B-Instruct",
      "Qwen/Qwen2.5-7B-Instruct",
      "Qwen/Qwen3-14B",
      "Qwen/Qwen3-30B-A3B-Instruct-2507",
      "Qwen/Qwen3-32B",
      "Qwen/Qwen3-8B",
      "Qwen/Qwen3-Coder-30B-A3B-Instruct",
      "Qwen/Qwen3-Coder-480B-A35B-Instruct",
      "Qwen/Qwen3.5-397B-A17B",
      "Qwen/Qwen3.8-2.4T-A95B",
      "deepseek-ai/DeepSeek-R1",
      "deepseek-ai/DeepSeek-V3",
      "deepseek-ai/DeepSeek-V3.1",
      "deepseek-ai/DeepSeek-V3.1-Terminus",
      "deepseek-ai/DeepSeek-V3.2",
      "deepseek-ai/DeepSeek-V3.2-Exp",
      "deepseek-ai/DeepSeek-V4-Flash",
      "deepseek-ai/DeepSeek-V4-Flash-0731",
      "deepseek-ai/DeepSeek-V4-Pro",
      "deepseek-ai/DeepSeek-V4-Pro-0813",
      "inclusionAI/Ling-flash-2.0",
      "meituan-longcat/LongCat-2.0",
      "openai/gpt-oss-120b",
      "openai/gpt-oss-20b",
      "stepfun-ai/Step-3.5-Flash",
      "tencent/Hunyuan-A13B-Instruct",
      "tencent/Hy3",
      "zai-org/GLM-4.5-Air",
      "zai-org/GLM-5",
      "zai-org/GLM-5.1",
      "zai-org/GLM-5.2",
      "zai-org/GLM-5.3"
    ],
    "venice": [
      "abliteration-abliterated-model-large-v2",
      "aion-labs-aion-3-0",
      "aion-labs-aion-3-0-mini",
      "aion-labs-aion-3-5",
      "aion-labs-aion-3-5-mini",
      "amazon-ergo-1-0",
      "deepseek-v3.2",
      "deepseek-v4-flash",
      "deepseek-v4-flash-0731",
      "deepseek-v4-flash-0731-fast",
      "deepseek-v4-pro",
      "deepseek-v4-pro-0813",
      "hy4",
      "llama-3.2-3b",
      "llama-3.3-70b",
      "nvidia-nemotron-3-5-lightning-30b-a3b",
      "nvidia-nemotron-3-ultra-550b-a55b",
      "olafangensan-glm-4.7-flash-heretic",
      "openai-gpt-52",
      "openai-gpt-oss-120b",
      "qwen-3-8-2-4t-a95b",
      "qwen3-235b-a22b-instruct-2507",
      "qwen3-coder-480b-a35b-instruct-turbo",
      "qwen3-next-80b",
      "z-ai-glm-5-3",
      "zai-org-glm-4.6",
      "zai-org-glm-4.7",
      "zai-org-glm-5-2"
    ],
    "alims-intl": [
      "ZHIPU/GLM-5.2",
      "ZHIPU/GLM-5.3",
      "deepseek-v4-flash-0731",
      "glm-5.2",
      "glm-5.2-fast-preview",
      "glm-5.3-prime",
      "mindlab/macaron-v1-tall",
      "mindlab/macaron-v1.1-venti",
      "qwen-flash-character",
      "qwen-max",
      "qwen-mt-flash",
      "qwen-mt-lite",
      "qwen-mt-plus",
      "qwen-plus-character",
      "qwen-plus-character-ja",
      "qwen3.7-max"
    ],
    "kilo-gateway": [
      "aion-labs/aion-2.0",
      "aion-labs/aion-3.0",
      "aion-labs/aion-3.0-mini",
      "aion-labs/aion-3.5",
      "aion-labs/aion-3.5-mini",
      "aion-labs/aion-rp-llama-3.1-8b",
      "amazon/ergo-1.0",
      "amazon/ergo-1.0:tee",
      "amazon/nova-micro",
      "amazon/nova-micro-v1",
      "baidu/ernie-5.5-flash-preview",
      "baidu/ernie-light-dt-1.0-intl",
      "cognitivecomputations/dolphin-mistral-24b-venice-edition",
      "cohere/command-a",
      "cohere/command-r-08-2024",
      "cohere/command-r-plus-08-2024",
      "cohere/command-r7b-12-2024",
      "deepseek/deepseek-chat",
      "deepseek/deepseek-chat-v3-0324",
      "deepseek/deepseek-chat-v3.1",
      "deepseek/deepseek-r1",
      "deepseek/deepseek-r1-0528",
      "deepseek/deepseek-v3.1-terminus",
      "deepseek/deepseek-v3.2",
      "deepseek/deepseek-v3.2-exp",
      "deepseek/deepseek-v3.2-thinking",
      "deepseek/deepseek-v4-flash",
      "deepseek/deepseek-v4-flash-0731",
      "deepseek/deepseek-v4-pro",
      "deepseek/deepseek-v4-pro-0813",
      "google/gemma-2-27b-it",
      "gryphe/mythomax-l2-13b",
      "humansand/ampersand-v0.1",
      "ibm-granite/granite-4.2-8b",
      "inclusionai/ling-3.0-flash",
      "inclusionai/ling-3.0-flash-fin",
      "inclusionai/ling-3.0-flash-sante",
      "inclusionai/ling-3.1-flash",
      "inclusionai/ling-3.1-flash-1019",
      "inference-net/schematron-v2-small",
      "inference-net/schematron-v2-turbo",
      "kt/midm-k-3.0-pro",
      "liquid/lfm-2.5-24b-a2b",
      "liquid/lfm-3-1.7b",
      "meta-llama/llama-3.1-70b-instruct",
      "meta-llama/llama-3.1-8b-instruct",
      "meta-llama/llama-3.2-3b-instruct",
      "meta-llama/llama-3.3-70b-instruct",
      "microsoft/phi-4",
      "minimax/minimax-m2.1",
      "minimax/minimax-m2.5",
      "minimax/minimax-m2.7",
      "mistralai/mistral-nemo",
      "mistralai/mistral-small-24b-instruct-2501",
      "mixedbread/toast-1",
      "morph/morph-v3-fast",
      "morph/morph-v3-large",
      "motif-technologies/motif-3",
      "nousresearch/hermes-4-405b",
      "nvidia/nemotron-3-nano-30b-a3b",
      "nvidia/nemotron-3-super-120b-a12b",
      "nvidia/nemotron-3-ultra-550b-a55b",
      "nvidia/nemotron-3.5-lightning",
      "nvidia/nemotron-nano-9b-v2",
      "openai/gpt-oss-120b",
      "openai/gpt-oss-20b",
      "openai/gpt-oss-safeguard-120b",
      "openai/gpt-oss-safeguard-20b",
      "perplexity/sonar-deep-research",
      "prime-intellect/intellect-4",
      "qwen/qwen-2.5-72b-instruct",
      "qwen/qwen-2.5-coder-32b-instruct",
      "qwen/qwen-plus",
      "qwen/qwen3-14b",
      "qwen/qwen3-235b-a22b-2507",
      "qwen/qwen3-30b-a3b",
      "qwen/qwen3-30b-a3b-instruct-2507",
      "qwen/qwen3-32b",
      "qwen/qwen3-coder",
      "qwen/qwen3-coder-30b-a3b-instruct",
      "qwen/qwen3-coder-flash",
      "qwen/qwen3-coder-next",
      "qwen/qwen3-next-80b-a3b-instruct",
      "qwen/qwen3.7-max",
      "qwen/qwen3.8-2.4t-a95b",
      "reflection/beam-1.0-501b-a23b",
      "rekaai/reka-flash-3",
      "relace/relace-apply-3",
      "relace/relace-search",
      "ricursiveai/ripple-65b-preview",
      "sao10k/l3-lunaris-8b",
      "tencent/hy-mt2-1.8b",
      "tencent/hy-mt2-30b-a3b",
      "tencent/hy-mt2-7b",
      "tencent/hy3",
      "tencent/hy4-preview",
      "thedrummer/cydonia-24b-v4.1",
      "thedrummer/skyfall-36b-v2",
      "thedrummer/unslopnemo-12b",
      "tngtech/deepseek-r1t2-chimera",
      "upstage/solar-mini-4-5",
      "upstage/solar-pro-4-contributor",
      "upstage/solar-pro4",
      "writer/palmyra-x5",
      "z-ai/glm-4.5",
      "z-ai/glm-4.5-air",
      "z-ai/glm-4.6",
      "z-ai/glm-4.7",
      "z-ai/glm-4.7-flash",
      "z-ai/glm-4.7-flashx",
      "z-ai/glm-5",
      "z-ai/glm-5-turbo",
      "z-ai/glm-5.1",
      "z-ai/glm-5.1:tee",
      "z-ai/glm-5.2",
      "z-ai/glm-5.2-fast",
      "z-ai/glm-5.3",
      "z-ai/glm-5.3-fast",
      "z-ai/glm-5.3-prime",
      "z-ai/glm-5.3:tee",
      "~deepseek/deepseek-pro-latest",
      "~deepseek/deepseek-v4-flash-latest",
      "~z-ai/glm-latest:tee"
    ]
  }
};
