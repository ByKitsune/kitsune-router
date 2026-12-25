import { afterEach, describe, expect, it, vi } from "vitest";
import { getProviderRelayOrigins, isRelayOrigin } from "../../open-sse/config/providerRelayOrigins.js";

afterEach(() => vi.unstubAllEnvs());

describe("bundled managed relay destinations", () => {
  it("includes the service, token, and quota origins used by the built-in providers", () => {
    const origins = getProviderRelayOrigins();
    expect(origins).toEqual([...new Set(origins)].sort());
    expect(Object.isFrozen(origins)).toBe(true);
    expect(origins.every(isRelayOrigin)).toBe(true);
    expect(origins).toEqual(expect.arrayContaining([
      "https://api.openai.com", "https://chatgpt.com", "https://auth.openai.com",
      "https://api.anthropic.com", "https://platform.claude.com",
      "https://generativelanguage.googleapis.com", "https://oauth2.googleapis.com",
      "https://aiplatform.googleapis.com", "https://aiplatform.eu.rep.googleapis.com",
      "https://aiplatform.us.rep.googleapis.com", "https://us-central1-aiplatform.googleapis.com",
      "https://europe-west12-aiplatform.googleapis.com",
      "https://cloudcode-pa.googleapis.com", "https://daily-cloudcode-pa.googleapis.com",
      "https://daily-cloudcode-pa.sandbox.googleapis.com", "https://opencode.ai",
      "https://cli-chat-proxy.grok.com", "https://auth.x.ai", "https://api.eu.bfl.ai",
      "https://queue.fal.run", "https://api.fal.ai", "https://api.bykitsune.com",
    ]));
    for (const origin of ["https://accounts.google.com", "https://claude.com", "https://bykitsune.com",
      "https://global-aiplatform.googleapis.com", "https://eu-aiplatform.googleapis.com",
      "https://unknown-aiplatform.googleapis.com", "https://aiplatform.googleapis.com.example.org",
      "https://view.awsapps.com", "https://identitycenter.amazonaws.com", "https://portal.azure.com"]) {
      expect(origins).not.toContain(origin);
    }
  });

  it("does not enroll an operator-controlled service from environment configuration", async () => {
    vi.stubEnv("SEARXNG_URL", "https://operator.example/search");
    vi.resetModules();
    const { getProviderRelayOrigins: readOrigins } = await import("../../open-sse/config/providerRelayOrigins.js");
    expect(readOrigins()).not.toContain("https://operator.example");
  });
});

describe("explicit managed relay origin syntax", () => {
  it("accepts exact HTTPS DNS origins with the standard port", () => {
    for (const origin of ["https://api.example", "HTTPS://API.EXAMPLE/", "https://a-1.prod.example:443/"]) {
      expect(isRelayOrigin(origin)).toBe(true);
    }
  });

  it("rejects non-origin syntax, address literals, placeholders and local hostnames", () => {
    for (const origin of [null, {}, "", "*", "https://*.example", "https://{region}.example",
      "https://127.0.0.1", "https://0x7f000001", "https://[::1]", "https://metadata.google.internal",
      "https://server.local", "https://server.home.arpa", "https://127.0.0.1.nip.io",
      "https://api", "https://api..example", "https://-app.example", "https://app.example.",
      "http://api.example", "https://user@api.example", "https://api.example:444",
      "https://api.example/v1", "https://api.example/path/..", "https://api.example/?",
      "https://api.example/#", "https://api.example?q=1"]) {
      expect(isRelayOrigin(origin), String(origin)).toBe(false);
    }
  });
});
