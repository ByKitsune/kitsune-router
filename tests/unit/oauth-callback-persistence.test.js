import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Persist through the real SQLite repository, then inspect the authenticated
// management projection. No provider endpoint is contacted.
vi.mock("open-sse/index.js", () => ({}));
vi.mock("@/dashboardGuard", () => ({ hasValidCliToken: async () => true, isAuthenticated: async () => false, isLocalRequest: () => false }));
const fetch = vi.fn();
const previous = new Map();
let root, db, driver, oauth, providers;
beforeAll(async () => {
  for (const name of ["_dbAdapter", Symbol.for("kitsunerouter.db.lifecycle"), Symbol.for("kitsunerouter.db.importState")]) {
    previous.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    delete globalThis[name];
  }
  root = await mkdtemp(join(tmpdir(), "kitsune-grants-"));
  vi.stubEnv("HOME", root);
  vi.stubEnv("DATA_DIR", join(root, "data"));
  vi.stubGlobal("fetch", fetch);
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  driver = await import("@/lib/db/driver.js");
  oauth = await import("@/app/api/oauth/[provider]/[action]/route.js");
  providers = await import("@/app/api/providers/route.js");
});
afterAll(async () => {
  await driver?.closeDb();
  for (const [name, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  }
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
  await rm(root, { recursive: true, force: true });
});

async function exchange(provider, grant) {
  const redirectUri = provider === "codex" ? "http://localhost:1455/auth/callback" : "http://localhost:20128/callback";
  const base = `http://localhost/api/oauth/${provider}`;
  const authorize = await oauth.GET(new Request(`${base}/authorize?redirect_uri=${encodeURIComponent(redirectUri)}`), { params: { provider, action: "authorize" } });
  const { state, codeVerifier } = await authorize.json();
  fetch.mockResolvedValueOnce(Response.json(grant));
  return oauth.POST(new Request(`${base}/exchange`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ callbackUrl: `${redirectUri}?code=fixture&state=${state}`, redirectUri, state, codeVerifier }),
  }), { params: { provider, action: "exchange" } });
}

it("keeps same-email Codex workspaces independent and preserves an existing grant when its replacement is incomplete", async () => {
  const login = (workspace, plan, refresh) => exchange("codex", {
    access_token: `eyJhIjoxfQ.${Buffer.from(JSON.stringify({ account_id: workspace, email: "shared@example.test", plan_type: plan })).toString("base64url")}.fixture`,
    refresh_token: refresh, expires_in: 3600,
  });
  const first = await (await login("workspace-one", "free", "first-refresh")).json();
  const second = await (await login("workspace-two", "plus", "second-refresh")).json();
  expect(first.connection.id).not.toBe(second.connection.id);
  expect((await login("workspace-one", "pro")).status).toBe(409);
  expect(await db.getProviderConnectionById(first.connection.id)).toMatchObject({
    refreshToken: "first-refresh", providerSpecificData: { chatgptPlanType: "free", chatgptAccountId: "workspace-one" },
  });
  const replaced = await (await login("workspace-one", "pro", "new-refresh")).json();
  expect(replaced.connection.id).toBe(first.connection.id);
  expect(await db.getProviderConnectionById(first.connection.id)).toMatchObject({
    refreshToken: "new-refresh", providerSpecificData: { chatgptPlanType: "pro", chatgptAccountId: "workspace-one" },
  });
  expect(await db.getProviderConnectionById(second.connection.id)).toMatchObject({ refreshToken: "second-refresh" });
});

it("lists only supplied Claude plan labels, not profile secrets or invented tiers, without extra profile calls", async () => {
  fetch.mockClear();
  const grant = { access_token: "fixture-claude-access", refresh_token: "fixture-claude-refresh", expires_in: 3600 };
  const known = await (await exchange("claude", { ...grant, organization: {
    organization_type: "claude_max", rate_limit_tier: "default_claude_max_5x", name: "private-organization", secret: "private-value",
  } })).json();
  const unknown = await (await exchange("claude", { ...grant, organization: { organization_type: ["invalid"], rate_limit_tier: "sk-secret" } })).json();
  const response = await providers.GET(new Request("http://localhost/api/providers"));
  expect(response.status).toBe(200);
  const { connections } = await response.json();
  const find = result => connections.find(row => row.id === result.connection.id);
  expect(find(known).providerSpecificData).toEqual({ organizationType: "claude_max", rateLimitTier: "default_claude_max_5x" });
  expect(find(unknown).providerSpecificData?.organizationType).toBeUndefined();
  expect(find(unknown).providerSpecificData?.rateLimitTier).toBeUndefined();
  expect(JSON.stringify(connections)).not.toMatch(/private-organization|private-value|sk-secret|fixture-claude-access|fixture-claude-refresh/);
  expect(fetch).toHaveBeenCalledTimes(2);
});
