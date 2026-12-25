import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createOAuthRedirectPair } from "../helpers/oauthRedirectPair.js";
import { exportPKCS8, generateKeyPair } from "jose";
import { UPSTREAM_DELIVERY_UNCONFIRMED } from "../../open-sse/config/accountTransport.js";

const route = vi.hoisted(() => ({ url: "" }));
vi.mock("../../open-sse/config/appConstants.js", async importOriginal => {
  const actual = await importOriginal();
  const endpoints = { ...actual.OAUTH_ENDPOINTS };
  for (const provider of ["anthropic", "openai", "google", "github", "iflow"]) {
    endpoints[provider] = { ...endpoints[provider], get token() { return route.url; } };
  }
  return { ...actual, OAUTH_ENDPOINTS: endpoints };
});
vi.mock("../../open-sse/config/providers.js", async importOriginal => {
  const actual = await importOriginal();
  return {
    ...actual,
    PROVIDERS: {
      ...actual.PROVIDERS,
      cline: { ...actual.PROVIDERS.cline, get refreshUrl() { return route.url; } },
      kimi: { ...actual.PROVIDERS.kimi, get refreshUrl() { return route.url; } },
    },
    PROVIDER_OAUTH: {
      ...actual.PROVIDER_OAUTH,
      github: { ...actual.PROVIDER_OAUTH.github, get copilotTokenUrl() { return route.url; } },
      "codebuddy-cn": { ...actual.PROVIDER_OAUTH["codebuddy-cn"], get refreshUrl() { return route.url; } },
      "codebuddy-intl": { ...actual.PROVIDER_OAUTH["codebuddy-intl"], get refreshUrl() { return route.url; } },
      trae: { ...actual.PROVIDER_OAUTH.trae, get exchangeTokenUrl() { return route.url; } },
    },
  };
});
import * as refresh from "../../open-sse/services/tokenRefresh.js";

let key;
let sequence = 0;
const redirectPair = createOAuthRedirectPair();
beforeAll(async () => { key = await exportPKCS8((await generateKeyPair("RS256", { extractable: true })).privateKey); });
afterAll(async () => {
  const { closeUpstreamPools } = await import("../../open-sse/utils/proxyFetch.js");
  await closeUpstreamPools();
});

const cases = [
  ["Claude", token => refresh.refreshClaudeOAuthToken(token)],
  ["Kimi", token => refresh.refreshKimiToken(token, {})],
  ["iFlow", token => refresh.refreshIflowToken(token)],
  ["GitHub", token => refresh.refreshGitHubToken(token)],
  ["Cline", token => refresh.refreshClineToken(token)],
  ["Codex", token => refresh.refreshCodexToken(token)],
  ["Copilot", token => refresh.refreshCopilotToken(token), "GET"],
  ["CodeBuddy CN", token => refresh.refreshCodebuddyToken(token)],
  ["CodeBuddy Intl", token => refresh.refreshCodebuddyIntlToken(token)],
  ["Trae", token => refresh.refreshTraeToken(token, {})],
  ["Vertex", token => refresh.refreshVertexToken({ client_email: `${token}@example.invalid`, project_id: "synthetic-project", private_key: key })],
  ["Google existing guard", token => refresh.refreshGoogleToken(token, "synthetic-client", "synthetic-secret")],
];

describe.each(cases)("%s grant redirects", (_name, invoke, method = "POST") => {
  it.each([[307, false], [308, false], [307, true], [308, true]])("refuses HTTP%s (cross origin: %s) before another endpoint receives the proof", async (status, crossOrigin) => {
    const received = [];
    let intendedRequests = 0;
    const handler = async (req, res) => {
      if (req.url === "/source") {
        intendedRequests++;
        for await (const _chunk of req) { /* Drain only the intended grant request. */ }
        res.writeHead(status, { Location: `${second}/target` });
        res.end();
      } else {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        received.push({ method: req.method, bytes: Buffer.concat(chunks).byteLength, headers: req.headers });
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ access_token: "synthetic-access", refresh_token: "synthetic-rotated", expires_in: 3600, token: "synthetic-access", code: 0, data: { accessToken: "synthetic-access" }, Result: { AccessToken: "synthetic-access" } }));
      }
    };
    const { source, target: second } = redirectPair(handler, crossOrigin);
    route.url = `${source}/source`;
    const proof = `synthetic-proof-${++sequence}`;
    if (method === "POST") {
      // The pool observed the POST upload before redirect:error rejected
      // the response. Never expose the transport cause or retry that grant.
      const error = await invoke(proof).catch(error => error);
      expect(error).toBeInstanceOf(Error);
      expect(error.code).toBe(UPSTREAM_DELIVERY_UNCONFIRMED);
      expect(error.cause).toBeUndefined();
      expect(error.message).not.toContain(proof);
    } else {
      await expect(invoke(proof)).resolves.toBeNull();
    }
    expect(intendedRequests).toBe(1);
    expect(received).toEqual([]);
  });
});
