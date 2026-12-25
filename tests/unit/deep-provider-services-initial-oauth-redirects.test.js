import { afterAll, describe, expect, it, vi } from "vitest";
import { generatePKCE } from "../../src/lib/oauth/utils/pkce.js";
import { createOAuthRedirectPair } from "../helpers/oauthRedirectPair.js";
import { fetch as fixtureFetch } from "undici/index.js";
import { UPSTREAM_DELIVERY_UNCONFIRMED } from "../../open-sse/config/accountTransport.js";
import claude from "../../src/lib/oauth/providers/claude.js";
import codex from "../../src/lib/oauth/providers/codex.js";
import gemini from "../../src/lib/oauth/providers/gemini-cli.js";
import antigravity from "../../src/lib/oauth/providers/antigravity.js";
import iflow from "../../src/lib/oauth/providers/iflow.js";
import gitlab from "../../src/lib/oauth/providers/gitlab.js";
import xai from "../../src/lib/oauth/providers/xai.js";
import kimi from "../../src/lib/oauth/providers/kimi.js";
import github from "../../src/lib/oauth/providers/github.js";
import grok from "../../src/lib/oauth/providers/grok-cli.js";
import kimchi from "../../src/lib/oauth/providers/kimchi.js";
import kilocode from "../../src/lib/oauth/providers/kilocode.js";
import { OAuthService } from "../../src/lib/oauth/services/oauth.js";
import { XaiService } from "../../src/lib/oauth/services/xai.js";

const redirectPair = createOAuthRedirectPair();
afterAll(async () => { const { closeUpstreamPools } = await import("../../open-sse/utils/proxyFetch.js"); await closeUpstreamPools(); });
const proof = "synthetic-grant-proof";
const config = source => ({ tokenUrl: `${source}/source`, deviceCodeUrl: `${source}/source`, validationUrl: `${source}/source`, clientId: "synthetic-client", clientSecret: "synthetic-client-secret" });
const codeCases = [["Claude", claude], ["Codex", codex], ["Gemini", gemini], ["Antigravity", antigravity], ["iFlow", iflow]]
  .map(([name, provider]) => [`${name} code exchange`, source => {
    const redirectUri = "http://127.0.0.1/callback";
    if (provider === gemini || provider === antigravity) {
      const { codeVerifier, codeChallenge, state } = generatePKCE();
      const settings = { ...provider.config, ...config(source) };
      provider.buildAuthUrl(settings, redirectUri, state, codeChallenge);
      return provider.exchangeToken(settings, proof, redirectUri, codeVerifier, state);
    }
    return provider.exchangeToken(config(source), proof, redirectUri, "synthetic-verifier", "synthetic-state");
  }]);
const xaiTokenUrl = "https://auth.x.ai/oauth2/token";
async function xaiFixture(source, invoke) {
  // Validate the production endpoint and redirect policy before connecting the
  // synthetic request to the two real loopback fixture servers.
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation((url, options) => {
    expect(url).toBe(xaiTokenUrl);
    expect(options.redirect).toBe("error");
    return fixtureFetch(`${source}/source`, options);
  });
  try { return await invoke(); } finally { spy.mockRestore(); }
}

// Pooled POSTs have already sent the proof. Refuse replay without exposing
// the transport cause. Read-only requests and the direct xAI fixture use Undici's error.
const unconfirmedUpload = error => {
  expect(error.code).toBe(UPSTREAM_DELIVERY_UNCONFIRMED);
  expect(error.cause).toBeUndefined();
};
const undiciRedirect = error => expect(error.cause?.message).toBe("unexpected redirect");
const guardedRedirect = error => expect(error.message).toBe("Blocked URL: too many redirects");

const cases = [
  ...codeCases,
  ["GitLab code exchange", source => gitlab.exchangeToken({ tokenUrlPath: "/source", userInfoUrlPath: "/user" }, proof, "http://127.0.0.1/callback", "synthetic-verifier", "synthetic-state", { baseUrl: source, clientId: "synthetic-client", clientSecret: "synthetic-client-secret" }, { local: true }), guardedRedirect],
  ["generic CLI code exchange", source => new OAuthService(config(source)).exchangeCode(proof, "http://127.0.0.1/callback", "synthetic-verifier")],
  ["xAI dashboard code exchange", source => xaiFixture(source, () =>
    xai.exchangeToken({ ...config(source), tokenUrl: xaiTokenUrl }, proof, "http://127.0.0.1/callback", "synthetic-verifier")), undiciRedirect],
  ["xAI CLI code exchange", source => xaiFixture(source, () =>
    new XaiService().exchangeXaiCode({ tokenUrl: xaiTokenUrl, code: proof, codeVerifier: "synthetic-verifier", redirectUri: "http://127.0.0.1/callback" })), undiciRedirect],
  ["Kimi device poll", source => kimi.pollToken(config(source), proof)],
  ["GitHub device poll", source => github.pollToken(config(source), proof)],
  ["Grok device poll", source => grok.pollToken(config(source), proof)],
  ["Kilo URL-proof poll", source => kilocode.pollToken({ pollUrlBase: `${source}/source` }, proof), undiciRedirect],
  ["Kimchi authenticated profile", source => kimchi.exchangeToken(config(source), proof), undiciRedirect],
];

describe.each(cases)("%s initial OAuth redirects", (_name, invoke, checkRejection = unconfirmedUpload) => {
  it.each([[307, false], [308, false], [307, true], [308, true]])("refuses HTTP%s (cross origin: %s) without forwarding proofs", async (status, crossOrigin) => {
    let intended = 0;
    let receivedProof = false;
    let forwarded = 0;
    const handler = async (req, res) => {
      if (req.url === "/source" || req.url === `/source/${proof}`) {
        intended++;
        let body = "";
        req.setEncoding("utf8");
        for await (const chunk of req) body += chunk;
        receivedProof = req.method === "POST" ? body.includes(proof)
          : req.url === `/source/${proof}` || req.headers.authorization === `Bearer ${proof}`;
        res.writeHead(status, { Location: `${target}/target?code=synthetic-redirect` });
        res.end("synthetic-redirect-body");
      } else {
        forwarded++;
        req.resume();
        res.setHeader("content-type", "application/json");
        res.end('{"access_token":"synthetic-access","refresh_token":"synthetic-refresh","expires_in":3600}');
      }
    };
    const { source, target } = redirectPair(handler, crossOrigin);
    const error = await invoke(source).then(() => null, reason => reason);
    expect(intended, error?.code || error?.name).toBe(1);
    expect(receivedProof).toBe(true);
    expect(forwarded).toBe(0);
    expect(error).toBeInstanceOf(Error);
    checkRejection(error);
    expect(error.message).not.toContain("synthetic-");
    expect(error.message).not.toContain(target);
  });
});
