import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import http from "node:http";
import { EventEmitter } from "node:events";
import { GET, POST } from "@/app/api/oauth/[provider]/[action]/route.js";
import { startLocalServer } from "@/lib/oauth/utils/server.js";
import { browserLogin } from "@/lib/oauth/utils/ui.js";
import { decodeJwtPayload } from "@/lib/oauth/providerHelpers.js";

const io = vi.hoisted(() => ({ save: vi.fn(), open: vi.fn(), fetch: vi.fn(), profile: vi.fn(), decrypt: vi.fn(), public: vi.fn(), local: vi.fn() }));
vi.mock("open-sse/index.js", () => ({}));
vi.mock("open", () => ({ default: io.open }));
vi.mock("@/models", () => ({ createProviderConnection: io.save }));
vi.mock("@/dashboardGuard", () => ({ isLocalRequest: () => false }));
vi.mock("@/shared/utils/ssrfGuard.js", () => ({ fetchPublic: io.public, fetchTrustedLocal: io.local }));
vi.mock("open-sse/shared/zedAuth.js", async original => ({
  ...await original(),
  createZedNativeAuthData: (_config, { nativeAppPort }) => ({
    systemId: `fixture-${nativeAppPort}`, authUrl: `https://zed.dev/native_app_signin?system_id=fixture-${nativeAppPort}`,
    privateKeyVerifier: `private-attempt-${nativeAppPort}`,
  }),
  decryptZedAccessToken: io.decrypt, fetchZedAuthenticatedUser: io.profile,
}));

// No listening sockets or provider traffic. Capture real Node request handlers
// and control bind failures, in-flight upstream reads and late callbacks.
let listeners;
let busyPort;
let attempts;
const get = (provider, query = "") => GET(new Request(`http://localhost/api/oauth/${provider}/authorize?${query}`), { params: { provider, action: "authorize" } });
const post = (provider, action, body, signal, query = "") => POST(new Request(`http://localhost/api/oauth/${provider}/${action}${query}`, {
  method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" }, signal,
}), { params: { provider, action } });
async function begin(provider, query) {
  const res = query == null ? await post(provider, "start-proxy", {}) : await get(provider, query);
  const data = await res.json();
  expect(res.status, data.error).toBe(200);
  const { state, codeVerifier, redirectUri } = data;
  const exchange = (input, changes = {}, signal) => post(provider, "exchange", {
    state, codeVerifier, redirectUri, callbackUrl: input, ...changes,
  }, signal);
  const status = async () => (await post(provider, "poll-status", { state })).json();
  const stop = async () => (await post(provider, "stop-proxy", { state, codeVerifier, redirectUri })).json();
  attempts.push(stop);
  return { ...data, exchange, status, stop };
}
function listener(handler) {
  const server = new EventEmitter();
  listeners.push(server);
  server.listen = (port, host, ready) => {
    server.port = port || 20000 + listeners.length;
    server.host = host;
    if (port === busyPort) server.emit("error", Object.assign(new Error("fixture listener busy"), { code: "EADDRINUSE" }));
    else ready();
  };
  server.address = () => ({ port: server.port });
  server.close = vi.fn();
  server.request = async (url, headers = {}, method = "GET") => {
    const reply = { writeHead(status, headers) { this.status = status; this.headers = headers; }, end(body) { this.body = body; } };
    await handler({ url, method, headers: { host: `localhost:${server.port}`, ...headers } }, reply);
    return reply;
  };
  return server;
}
const grant = { access_token: "fixture-access", refresh_token: "fixture-refresh", expires_in: 3600 };
const jwt = claims => `eyJmaXh0dXJlIjp0cnVlfQ.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.fixture`;
const query = (state, code = "fixture-code") => `code=${code}&state=${state}`;
const google = "http://localhost:20128/callback";
const googleQuery = `redirect_uri=${encodeURIComponent(google)}`;

beforeEach(() => {
  attempts = [];
  listeners = [];
  busyPort = undefined;
  vi.resetAllMocks();
  vi.spyOn(http, "createServer").mockImplementation(listener);
  vi.stubEnv("KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED", "gemini-cli,antigravity");
  for (const name of ["HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"]) vi.stubEnv(name, "");
  vi.stubGlobal("fetch", io.fetch);
  io.fetch.mockImplementation(async () => { throw new Error("unexpected provider request"); });
  io.save.mockImplementation(async data => ({ ...data, id: "fixture-id", email: "private@example.test" }));
});
afterEach(async () => {
  await Promise.all(attempts.map(stop => stop()));
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("manual callbacks", () => {
  it.each(["gemini-cli", "antigravity"])("recognizes bare %s query values before URLs and preserves one decode", async provider => {
    const login = await begin(provider, googleQuery);
    for (const input of [
      `code=wrong-scope`, `code=wrong&state=other`, `${query(login.state)}&state=other`,
      `${query(login.state)}&%63ode=second`, `${query(login.state)}&error=invalid_request`,
      `${query(login.state)}&token=unexpected`, `code=bad%ZZ&state=${login.state}`,
      `${google}?${query(login.state)}#code=second`, `http://localhost.invalid/callback?${query(login.state)}`,
      `http://localhost:20128/other?${query(login.state)}`, `http://example.test@localhost:20128/callback?${query(login.state)}`,
    ]) {
      const rejected = await login.exchange(input);
      expect(rejected.status).toBe(400);
      expect(await rejected.text()).not.toContain(login.state);
    }
    expect(io.fetch).not.toHaveBeenCalled();
    io.fetch.mockResolvedValueOnce(Response.json({ ...grant, scope: "proof-a proof-b" }))
      .mockResolvedValueOnce(Response.json({ email: "test@example.test" }))
      .mockResolvedValueOnce(Response.json({ cloudaicompanionProject: "real-project" }));
    const input = `scope=https://example.invalid/test&${query(login.state, "4/fixture%2Bvalue%252Ftail%3D")}`;
    const ok = await login.exchange(input);
    expect(ok.status).toBe(200);
    expect(io.fetch.mock.calls[0][1].body.get("code")).toBe("4/fixture+value%2Ftail=");
    expect(io.fetch.mock.calls[0][1].body.get("code_verifier")).toBe(login.codeVerifier);
    expect(io.save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ provider, scope: "proof-a proof-b", projectId: "real-project" }));
    expect((await login.exchange(input)).ok).toBe(false);
    expect(io.fetch).toHaveBeenCalledTimes(3);
  });

  it("relays a safe Google denial and consumes only the matching pending challenge", async () => {
    const rejected = await begin("gemini-cli", googleQuery);
    const accepted = await begin("gemini-cli", googleQuery);
    const denial = `error=access_denied&error_description=https://example.invalid/fixture-credential&state=${rejected.state}`;
    const result = await rejected.exchange(denial);
    expect(result.status).toBe(400);
    expect(await result.text()).not.toContain("fixture-credential");
    expect((await rejected.exchange(query(rejected.state))).ok).toBe(false);
    expect(await accepted.stop()).toEqual({ success: true });
    expect(io.fetch).not.toHaveBeenCalled();
  });

  it("reports an allowlisted Google token rejection without recording echoed credentials or fabricated errors", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    for (const reason of ["invalid_grant", "unknown-private-marker"]) {
      const login = await begin("antigravity", googleQuery);
      io.fetch.mockResolvedValueOnce(Response.json({ error: reason, error_description: "private-echo" }, { status: 400 }));
      const response = await login.exchange(query(login.state));
      expect(await response.json()).toMatchObject({ error: "Token exchange failed (HTTP 400)" });
    }
    expect(warning.mock.calls).toEqual([
      ["Google OAuth token exchange failed", 400, "invalid_grant"],
      ["Google OAuth token exchange failed", 400, "upstream_error"],
    ]);
    expect(io.save).not.toHaveBeenCalled();
  });

  it("aborts during a Google profile read without provisioning or storing a new account", async () => {
    const login = await begin("antigravity", googleQuery);
    const controller = new AbortController();
    const started = Promise.withResolvers();
    const cancel = vi.fn();
    io.fetch.mockResolvedValueOnce(Response.json(grant)).mockImplementationOnce(async (_url, init) => {
      started.resolve(init.signal);
      return new Response(new ReadableStream({ cancel }));
    });
    const done = login.exchange(`?${query(login.state)}`, {}, controller.signal);
    const signal = await started.promise;
    controller.abort();
    expect((await done).ok).toBe(false);
    expect(signal.aborted).toBe(true);
    expect(cancel).toHaveBeenCalledOnce();
    expect(io.fetch).toHaveBeenCalledTimes(2);
    expect(io.save).not.toHaveBeenCalled();
  });

  it("rejects query/body conflicts, non-string proofs and provider-confused JWT imports without saving", async () => {
    expect((await get("codex", `${googleQuery}&redirect_uri=other`)).status).toBe(400);
    expect((await get("codex", "code_verifier=private-proof")).status).toBe(400);
    expect((await post("zed", "register-session", { state: "second" }, undefined, "?state=first")).status).toBe(400);
    const owner = await begin("codex", googleQuery);
    const body = { state: owner.state, codeVerifier: owner.codeVerifier, redirectUri: owner.redirectUri, callbackUrl: query(owner.state) };
    expect((await post("codex", "exchange", body, undefined, "?state=other")).status).toBe(400);
    expect((await post("codex", "exchange", { ...body, code: "second" })).status).toBe(400);
    expect((await post("codex", "exchange", { ...body, redirect_uri: "http://localhost/callback" })).status).toBe(400);
    expect(await owner.status()).toEqual({ status: "pending" });
    expect((await post("xai", "manual-code", { code: ["proof"], state: "state" })).status).toBe(400);
    expect((await post("codex", "exchange", null)).status).toBe(400);
    expect((await post("codex", "exchange", { code: { value: "proof" } })).status).toBe(400);
    const raw = jwt({ account_id: "account", email: "fake@example.test" });
    for (const provider of ["claude", "gitlab", "unknown", "xai", "gemini-cli", "zed", "toString"]) {
      expect((await post(provider, "exchange", { code: raw })).status).toBe(400);
    }
    expect(io.save).not.toHaveBeenCalled();
    expect(io.fetch).not.toHaveBeenCalled();
    expect((await post("codex", "exchange", { code: raw })).status).toBe(200);
    expect(io.save).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ provider: "codex", authType: "access_token", email: "fake@example.test" }));
  });

  it("binds GitLab endpoint and client at consent; rejects provider changes before a pinned transport", async () => {
    const baseUrl = "https://gitlab.example.test/tenant";
    const meta = { baseUrl, clientId: "fixture", clientSecret: "private-secret" };
    const login = await begin("gitlab", `${googleQuery}&clientId=fixture&baseUrl=${encodeURIComponent(baseUrl)}`);
    expect(login.authUrl).not.toContain(meta.clientSecret);
    for (const overrides of [{ baseUrl: "https://unrelated.example.test" }, { clientId: "second" }, { baseUrl: [baseUrl] }]) {
      expect((await login.exchange(query(login.state), { meta: { ...meta, ...overrides } })).ok).toBe(false);
    }
    expect(io.public).not.toHaveBeenCalled();
    io.public.mockResolvedValueOnce(Response.json(grant)).mockResolvedValueOnce(Response.json({ username: "fixture-user" }));
    expect((await login.exchange(query(login.state), { meta })).status).toBe(200);
    expect(io.public.mock.calls.map(([url]) => url.href)).toEqual([`${baseUrl}/oauth/token`, `${baseUrl}/api/v4/user`]);
    expect(io.public.mock.calls.every(([, init, options]) => options.maxRedirects === 0 && init.signal instanceof AbortSignal)).toBe(true);
    expect(io.local).not.toHaveBeenCalled();
    expect(io.fetch).not.toHaveBeenCalled();
    expect(JSON.stringify(io.save.mock.calls)).not.toContain(meta.clientSecret);
  });
});

describe("provider callback receipts", () => {
  it("keeps a registered Codex listener through unowned, conflicting or non-navigation requests", async () => {
    const login = await begin("codex");
    const server = listeners[0];
    expect(login.redirectUri).toBe("http://localhost:1455/auth/callback");
    expect(server.host).toBe("127.0.0.1");
    const valid = `/auth/callback?${query(login.state)}`;
    for (const args of [
      [valid, {}, "POST"], [valid, { origin: "http://localhost.attacker.invalid" }], [valid, { host: "example.test:1455" }],
      ["/auth/callback?code=private&state=someone-else"], [valid + "&code=other"], [valid + "&error=declined"],
      ["/callback?code=private"], ["//other.example/"],
    ]) {
      const reply = await server.request(...args);
      expect(reply.status).toBeGreaterThanOrEqual(400);
      expect(reply.headers).not.toHaveProperty("Location");
      expect(reply.body).not.toContain(login.state);
    }
    expect((await post("codex", "stop-proxy", {})).status).toBe(400);
    expect(await (await post("xai", "stop-proxy", { state: login.state })).json()).toEqual({ success: false });
    expect(await login.status()).toEqual({ status: "pending" });
    expect(server.close).not.toHaveBeenCalled();
    expect(io.fetch).not.toHaveBeenCalled();
    io.fetch.mockResolvedValueOnce(Response.json(grant));
    expect((await server.request(valid)).status).toBe(200);
    expect(server.close).toHaveBeenCalledOnce();
    expect(await login.status()).toEqual({ status: "done" });
    expect(await login.status()).toEqual({ status: "done" });
    expect(await login.stop()).toEqual({ success: true });
    expect(await login.status()).toEqual({ status: "unknown" });
    expect(io.save).toHaveBeenCalledOnce();
  });

  it("serializes manual and automatic callbacks before the first await; cancellation fences late exchange", async () => {
    const login = await begin("codex");
    const started = Promise.withResolvers();
    const grantResponse = Promise.withResolvers();
    io.fetch.mockImplementationOnce((_url, init) => { started.resolve(init.signal); return grantResponse.promise; });
    const request = `/auth/callback?${query(login.state)}`;
    const first = listeners[0].request(request);
    const signal = await started.promise;
    expect((await listeners[0].request(request)).status).toBe(409);
    expect((await login.exchange(query(login.state))).status).toBe(409);
    expect(await login.stop()).toEqual({ success: true });
    expect(signal.aborted).toBe(true);
    const replacement = await begin("codex");
    grantResponse.resolve(Response.json(grant));
    expect((await first).status).not.toBe(200);
    expect(await login.status()).toEqual({ status: "unknown" });
    expect(await replacement.status()).toEqual({ status: "pending" });
    expect(listeners[1].close).not.toHaveBeenCalled();
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(io.save).not.toHaveBeenCalled();
  });

  it("does not let a denial or stop overwrite a credential commit already in progress", async () => {
    const login = await begin("codex");
    const committing = Promise.withResolvers();
    const saved = Promise.withResolvers();
    io.fetch.mockResolvedValueOnce(Response.json(grant));
    io.save.mockImplementationOnce(() => { committing.resolve(); return saved.promise; });
    const first = listeners[0].request(`/auth/callback?${query(login.state)}`);
    await committing.promise;
    expect(await login.stop()).toEqual({ success: false });
    expect((await listeners[0].request(`/auth/callback?error=declined&state=${login.state}`)).status).toBe(409);
    saved.resolve({ id: "saved", email: "private@example.test", provider: "codex" });
    expect((await first).status).toBe(200);
    expect(await login.status()).toEqual({ status: "done" });
    expect(io.save).toHaveBeenCalledOnce();
  });

  it("survives a busy fixed port using only the original manual challenge and consumes it once", async () => {
    busyPort = 1455;
    const login = await begin("codex");
    expect(login.serverSide).toBe(false);
    const input = `${login.redirectUri}?${query(login.state)}`;
    expect((await login.exchange(input, { codeVerifier: "b".repeat(43) })).status).toBe(400);
    expect((await login.exchange(input, { redirectUri: google })).status).toBe(400);
    expect(io.fetch).not.toHaveBeenCalled();
    io.fetch.mockResolvedValueOnce(Response.json(grant));
    expect((await login.exchange(input)).status).toBe(200);
    expect((await login.exchange(input)).status).toBe(409);
    const params = io.fetch.mock.calls[0][1].body;
    expect(params.get("redirect_uri")).toBe(login.redirectUri);
    expect(params.get("code_verifier")).toBe(login.codeVerifier);
    expect(io.save).toHaveBeenCalledOnce();
  });

  it("retires expired receipts and never logs an echoed denial, code or verifier", async () => {
    vi.useFakeTimers();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const expired = await begin("codex");
    await vi.advanceTimersByTimeAsync(300000);
    expect(listeners[0].close).toHaveBeenCalledOnce();
    expect((await expired.exchange(query(expired.state))).status).toBe(409);
    const login = await begin("codex");
    const privateText = `fixture-raw-code private@example.test ${login.codeVerifier}`;
    io.fetch.mockResolvedValueOnce(new Response(privateText, { status: 403 }));
    const reply = await listeners[1].request(`/auth/callback?${query(login.state, "fixture-raw-code")}`);
    expect(reply.status).toBe(502);
    const status = await login.status();
    expect(status).toEqual({ status: "error", error: "Token exchange failed (HTTP 403)" });
    const all = JSON.stringify([reply.body, status, log.mock.calls, error.mock.calls]);
    for (const secret of ["fixture-raw-code", "private@example.test", login.codeVerifier, login.state]) expect(all).not.toContain(secret);
    expect(io.save).not.toHaveBeenCalled();
  });

  it("can complete xAI manual login on the negotiated callback even when the fixed port belongs to another app", async () => {
    busyPort = 56121;
    io.fetch.mockImplementation(async url => url.includes(".well-known") ? new Response(null, { status: 404 }) : Response.json(grant));
    const login = await begin("xai");
    expect(login.serverSide).toBe(false);
    expect((await post("xai", "manual-code", { state: login.state, code: "copied" })).status).toBe(200);
    const params = io.fetch.mock.calls.at(-1)[1].body;
    expect(params.get("redirect_uri")).toBe("http://127.0.0.1:56121/callback");
    expect(params.get("code_verifier")).toBe(login.codeVerifier);
    expect(io.save).toHaveBeenCalledOnce();
  });

  it("admits the xAI copied code only while its original fixed-port session is pending", async () => {
    io.fetch.mockImplementation(async url => url.includes(".well-known") ? new Response(null, { status: 404 }) : Response.json(grant));
    const login = await begin("xai");
    const submit = () => post("xai", "manual-code", { state: login.state, code: "copied" });
    const results = await Promise.all([submit(), submit()]);
    expect(results.map(res => res.status).sort()).toEqual([200, 409]);
    const [url, options] = io.fetch.mock.calls.at(-1);
    expect(url).toBe("https://auth.x.ai/oauth2/token");
    expect(options.body.get("code_verifier")).toBe(login.codeVerifier);
    expect(options.body.get("redirect_uri")).toBe(login.redirectUri);
    expect(io.save).toHaveBeenCalledOnce();
    expect(listeners[0].close).toHaveBeenCalledOnce();
  });

  it("keeps Zed identity and verifier per attempt, including a busy preferred port and a manual callback", async () => {
    busyPort = 58443;
    const login = await begin("zed");
    expect(login.redirectUri).toBe(`http://127.0.0.1:${listeners[1].port}/`);
    const systemId = new URL(login.authUrl).searchParams.get("system_id");
    const input = `${login.redirectUri}?user_id=123&access_token=encrypted-fixture`;
    for (const bad of [input+"&userId=456", input+"&token=conflict", input+"&state=wrong", input+"&error=denied"]) {
      expect((await login.exchange(bad)).status).toBe(400);
    }
    expect((await login.exchange(input, { systemId: "other" })).status).toBe(400);
    expect(io.decrypt).not.toHaveBeenCalled();
    io.decrypt.mockReturnValue("fixture-secret");
    io.profile.mockResolvedValueOnce({ id: 123, email: "zed@example.test" });
    const result = await login.exchange(input);
    expect(result.status).toBe(200);
    expect(io.decrypt).toHaveBeenCalledExactlyOnceWith("encrypted-fixture", login.codeVerifier);
    expect(io.profile.mock.calls[0][0].providerSpecificData).toEqual({ userId: "123", systemId });
    expect(io.save.mock.calls[0][0].providerSpecificData).toMatchObject({ userId: "123", systemId });
    expect(await result.text()).not.toContain("fixture-secret");
    expect(listeners[1].close).toHaveBeenCalledOnce();
  });

  it("requires the original Windsurf state and never sends profile credentials to a registration-supplied origin", async () => {
    const login = await begin("windsurf");
    const token = "access_token=fixture-firebase";
    for (const input of [token, token+"&state=other", `${token}&token=other&state=${login.state}`]) {
      expect((await login.exchange(input)).status).toBe(400);
    }
    io.fetch.mockResolvedValueOnce(Response.json({ apiKey: "fixture-api-key", apiServerUrl: "https://untrusted.invalid" }));
    const result = await login.exchange(`${login.redirectUri}?${token}&state=${login.state}`);
    expect(result.status).toBe(502);
    expect(io.fetch).toHaveBeenCalledOnce();
    expect(new URL(io.fetch.mock.calls[0][0]).origin).toBe("https://register.windsurf.com");
    expect(io.save).not.toHaveBeenCalled();
  });

  it("cannot mistake a malformed Trae callback for a pasted token or feed a hostile host to exchange", async () => {
    io.fetch.mockResolvedValueOnce(Response.json({ Result: { LoginHost: "www.trae.ai" } }));
    const login = await begin("trae");
    for (const input of ["token=foo", "refreshToken=proof&loginHost=host&state=foreign", "refreshToken=a&refresh_token=b&loginHost=host"]) {
      expect((await login.exchange(input)).status).toBe(400);
    }
    expect(io.save).not.toHaveBeenCalled();
    io.fetch.mockResolvedValueOnce(Response.json({ Result: { AccessToken: "fixture-proof" } }))
      .mockResolvedValueOnce(Response.json({ Result: { Email: "fixture@example.test" } }));
    expect((await login.exchange("refreshToken=proof&loginHost=untrusted.invalid")).status).toBe(200);
    expect(io.fetch.mock.calls.every(([url]) => new URL(url).hostname === "api.marscode.com")).toBe(true);
    expect(io.save.mock.calls[0][0]).toMatchObject({ provider: "trae", accessToken: "fixture-proof", refreshToken: "proof" });
  });
});

describe("Codex grant integrity", () => {
  it.each([null, {}, { ...grant, access_token: {} }, { ...grant, refresh_token: ["secret"] },
    { ...grant, error: "denied" }, { ...grant, expires_in: false }, { ...grant, token_type: ["Bearer"] },
    { ...grant, access_token: jwt({ account_id: "one" }), id_token: jwt({ account_id: "other" }) },
  ])("does not persist malformed or conflicting grant %#", async payload => {
    const login = await begin("codex", googleQuery);
    io.fetch.mockResolvedValueOnce(Response.json(payload));
    expect((await login.exchange(query(login.state))).status).toBe(502);
    expect(io.save).not.toHaveBeenCalled();
  });

  it("does not advertise a blocked registration as a successful new login", async () => {
    const login = await begin("codex", googleQuery);
    io.fetch.mockResolvedValueOnce(Response.json(grant));
    io.save.mockRejectedValueOnce(Object.assign(new Error("private-provider-diagnostic"), { code: "PROVIDER_ACCESS_RESTRICTED" }));
    const response = await login.exchange(query(login.state));
    expect(response.status).toBe(409);
    const text = await response.text();
    expect(text).toContain("remains restricted");
    expect(text).not.toContain("private-provider-diagnostic");
  });
  it("preserves account information available only on the access token and refuses destructive partial re-login", async () => {
    const access = jwt({ account_id: "access-workspace", plan_type: "pro", email: "operator@example.test" });
    const login = await begin("codex", googleQuery);
    io.fetch.mockResolvedValueOnce(Response.json({ access_token: access, expires_in: 3600 }));
    io.save.mockImplementationOnce(async data => {
      if (data.allowOverwrite === false) throw Object.assign(new Error("existing account name: private"), { code: "PROVIDER_NAME_CONFLICT" });
      throw new Error("Credential overwritten");
    });
    const result = await login.exchange(query(login.state));
    expect(result.status).toBe(409);
    expect(await result.text()).not.toContain("private");
    expect(io.save.mock.calls[0][0]).toMatchObject({
      email: decodeJwtPayload(access).email, providerSpecificData: { chatgptAccountId: "access-workspace", chatgptPlanType: "pro" },
    });
  });
});

describe("CLI callback admission", () => {
  it("accepts exactly one matching state, not a stray request, denial for another flow or replay", async () => {
    const cli = await startLocalServer({ provider: "antigravity", state: "ours" });
    const server = listeners[0];
    for (const input of ["code=a", "error=denied&state=foreign", "code=a&state=ours&state=foreign", "code=a&token=b&state=ours"]) {
      expect((await server.request(`/callback?${input}`)).status).toBe(400);
    }
    expect(server.close).not.toHaveBeenCalled();
    expect((await server.request("/callback?code=4/synthetic&state=ours")).status).toBe(200);
    expect((await server.request("/callback?code=second&state=ours")).status).toBe(409);
    expect(await cli.result).toEqual({ state: "ours", code: "4/synthetic" });
    expect(server.close).toHaveBeenCalledOnce();
  });

  it("clears the CLI timer and listener on browser launch failure or timeout", async () => {
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    io.open.mockRejectedValueOnce(new Error("Browser unavailable"));
    const progress = { succeed: vi.fn(), start: vi.fn() };
    await expect(browserLogin(progress, { state: "ours", provider: "codex", buildAuthUrl: () => "https://example.invalid" })).rejects.toThrow("Browser unavailable");
    expect(listeners[0].close).toHaveBeenCalledOnce();
    const cli = await startLocalServer({ provider: "xai", state: "state", timeout: 500 });
    await vi.advanceTimersByTimeAsync(500);
    expect(await cli.result).toEqual({ error: "Authentication timeout" });
    expect(listeners[1].close).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});
