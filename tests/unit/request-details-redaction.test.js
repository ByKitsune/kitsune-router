import { describe, it, expect } from "vitest";

import { publicRequestDetail } from "@/lib/db/repos/requestDetailsRepo.js";

describe("request-details redaction", () => {
  it("removes conversation payloads but keeps metadata", () => {
    const details = [{
      id: "abc",
      provider: "opencode",
      model: "deepseek-v4-flash-free",
      timestamp: "2026-08-05T00:00:00Z",
      status: "success",
      tokens: { prompt_tokens: 10, completion_tokens: 5 },
      request: { messages: [{ role: "user", content: "secret prompt" }] },
      providerRequest: { messages: [{ role: "user", content: "secret prompt" }] },
      providerResponse: { choices: [{ message: { content: "secret answer" } }] },
      response: { content: "secret answer" },
    }];
    const out = publicRequestDetail(details[0]);
    expect(out.id).toBe("abc");
    expect(out.provider).toBe("opencode");
    expect(out.model).toBe("deepseek-v4-flash-free");
    expect(out.tokens).toEqual({ prompt_tokens: 10, completion_tokens: 5 });
    expect(out.request).toEqual({ redacted: true });
    expect(out.providerRequest).toEqual({ redacted: true });
    expect(out.providerResponse).toEqual({ redacted: true });
    expect(out.response).toEqual({ redacted: true });
  });

  it("does not expose legacy nested payloads or guessed tokens from invalid primaries", () => {
    const leaked = "sk-syntheticfixture12345";
    const detail = publicRequestDetail({
      model: leaked, requestId: leaked, connectionId: leaked, custom: leaked,
      tokens: { prompt_tokens: leaked, input_tokens: 572, output_tokens: " 29 ", accessToken: 321,
        [`${leaked}_tokens`]: 45, requestedServiceTier: leaked, token_counts_partial: true },
      pxpipe: { applied: false, user: leaked, metadata: { auth: leaked } },
      latency: { total: 7, credentials_ms: 1, requestPrepareMs: 0 },
    });
    expect(JSON.stringify(detail)).not.toContain(leaked);
    expect(detail).not.toHaveProperty("requestId");
    expect(detail.tokens).toEqual({ prompt_tokens: null, input_tokens: 572, output_tokens: 29, usage_invalid: true, token_counts_partial: true });
    expect(detail.latency).toEqual({ total: 7, requestPrepareMs: 0 });
    expect(publicRequestDetail(null)).toEqual({});
  });

  it("keeps non-sensitive fields untouched", () => {
    const details = [{ id: "x", status: "error", latency: { total: 100 } }];
    const out = publicRequestDetail(details[0]);
    expect(out.id).toBe("x");
    expect(out.status).toBe("error");
    expect(out.latency).toEqual({ total: 100 });
  });
});
