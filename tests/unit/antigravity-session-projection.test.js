import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));

import { AntigravityExecutor } from "../../open-sse/executors/antigravity.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { clearSessionStore, resolveAffinityKey, toNumericSessionId } from "../../open-sse/utils/sessionManager.js";

const executor = new AntigravityExecutor();
const model = "gemini-3.8-flash-high";
const image = "gemini-3.1-flash-image";
const content = [{ role: "user", parts: [{ text: "Synthetic request" }] }];
const account = {
  connectionId: "credential-one", projectId: "provisioned-project", _connection: { credentialEpoch: "registration-one" },
  _writeFence: { importRevision: 31 },
};
const wire = (body, credentials = account, selected = model) => JSON.parse(JSON.stringify(
  executor.transformRequest(selected, body, false, credentials),
));
const id = (...args) => wire(...args).request.sessionId;
const affinity = body => resolveAffinityKey(null, body, "antigravity");

afterEach(() => {
  clearSessionStore();
  vi.clearAllMocks();
});

describe("Antigravity session projection", () => {
  it.each([model, image])("keeps native caller IDs on %s, accepting zero and canonicalizing aliases once", selected => {
    const body = { project: "untrusted-project", request: { session_id: "native-conversation", contents: content } };
    const before = structuredClone(body);
    const output = wire(body, { ...account, rawHeaders: { "X-Client-Request-Id": "one-turn" } }, selected);
    expect(output.project).toBe(account.projectId);
    expect(output.request.sessionId).toBe("native-conversation");
    expect(output.request).not.toHaveProperty("session_id");
    expect(output).not.toHaveProperty("session_id");
    expect(body).toEqual(before);
    expect(id({ contents: content, sessionId: 0 }, account, selected)).toBe("0");
    expect(id({ sessionId: "outer-only", request: { contents: content } }, account, selected)).toBe("outer-only");
    expect(id({ request: { sessionId: null, session_id: "-123", contents: content } }, account, selected)).toBe("-123");
    expect(affinity({ contents: content, sessionId: 0 })).toBe(affinity({ request: { contents: content, session_id: "0" } }));
  });

  it.each([
    { request: { sessionId: "one", session_id: "two" } },
    { session_id: "another", request: { sessionId: "one" } },
    { sessionId: "malformed\nvalue" }, { sessionId: "a,b" }, { sessionId: "x".repeat(257) },
    { sessionId: Number.MAX_SAFE_INTEGER + 1 }, { session_id: { id: "not-scalar" } },
  ])("rejects malformed or conflicting native claims before transport: %j", async extra => {
    const body = extra.request ? { ...extra, request: { ...extra.request, contents: content } } : { ...extra, contents: content };
    await expect(executor.execute({ model, body, stream: true, credentials: account }))
      .rejects.toMatchObject({ code: "unsupported_parameter", type: "invalid_request_error", status: 400 });
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("separates workers within a native root, including body and header aliases on one reused executor", () => {
    const root = { request: { sessionId: "-123", contents: content } };
    const worker = name => ({ request: { ...root.request, metadata: { agent_id: name } } });
    const first = id(worker("alpha"));
    expect(first).toMatch(/^-?\d+$/);
    expect(first).toBe(id(root, { ...account, rawHeaders: { "X-AGENT-ID": "alpha" } }));
    expect(first).toBe(id({ ...root, metadata: { subagentId: "alpha", parentAgentId: "main" } }));
    expect(first).not.toBe(id(worker("beta")));
    expect(first).not.toBe(id(worker("alpha"), { ...account, connectionId: "other" }));
    expect(id(root)).toBe("-123");
    expect(affinity(worker("alpha"))).not.toBe(affinity(worker("beta")));
    expect(affinity(worker("alpha"))).not.toBe(affinity(root));
  });

  it("retains the supplied cascade lineage without merging children sharing the same native session", () => {
    const make = (cascade_id, root_cascade_id = "root") => ({ requestType: "custom_agent", request: {
      sessionId: "native", labels: { parent_cascade_id: "parent", cascade_id, root_cascade_id }, contents: content,
    } });
    const first = make("first");
    expect(wire(first).request.labels).toEqual(first.request.labels);
    for (const other of [make("second"), make("first", "another-root")]) {
      expect(id(first)).not.toBe(id(other));
      expect(affinity(first)).not.toBe(affinity(other));
    }
  });

  it("recognizes a child cascade even when only the root and active labels accompany the native ID", () => {
    const make = cascadeId => ({ request: {
      sessionId: "shared-session", labels: { rootCascadeId: "main", cascadeId }, contents: content,
    } });
    expect(id(make("main"))).toBe("shared-session");
    expect(id(make("left"))).not.toBe(id(make("right")));
    expect(affinity(make("left"))).not.toBe(affinity(make("main")));
  });

  it("keeps the anonymous account fallback stable for image-first, omitted-role and uppercase user turns", () => {
    const first = { parts: [{ inlineData: { mimeType: "image/png", data: "AQ==" } }, { text: "A" }] };
    const second = { role: "USER", parts: [{ text: "B" }] };
    const initial = id({ request: { contents: [first] } });
    expect(id({ request: { contents: [first, second] } })).toBe(initial);
    expect(id({ contents: [second] })).toBe(initial);
    expect(id({ contents: [second] }, { ...account, connectionId: "other" })).not.toBe(initial);
  });

  it("scopes synthesized conversation IDs to a registration, not to a token, caller project or model", () => {
    const body = { request: { contents: content } };
    const rawHeaders = { "X-Session-Id": "source-session" };
    const current = { ...account, rawHeaders };
    const prior = id(body, current);
    expect(prior).toMatch(/^-?\d+$/);
    expect(id({ ...body, project: "untrusted" }, { ...current, accessToken: "renewed" }, image)).toBe(prior);
    expect(id(body, { ...current, connectionId: "another-account" })).not.toBe(prior);
    expect(id(body, { ...current, _connection: { credentialEpoch: "replacement" } })).not.toBe(prior);
    expect(id(body, { ...current, _writeFence: { importRevision: 32 } })).not.toBe(prior);
    expect(id(body, { ...current, rawHeaders: { "X-Session-Id": "another" } })).not.toBe(prior);
  });

  it("projects translated child identities once, even after metadata removal, and never reuses them across accounts", () => {
    const translate = (credentials, body) => {
      const converted = translateRequest(FORMATS.OPENAI, FORMATS.ANTIGRAVITY, model, {
        messages: [{ role: "user", content: "Synthetic request" }], ...body,
      }, false, credentials, "antigravity", null, [], credentials.connectionId);
      const projected = id(converted, credentials);
      expect(projected).toBe(converted.request.sessionId);
      return projected;
    };
    const rawHeaders = { "X-Session-ID": "source", "X-Agent-ID": "agent-one" };
    const first = translate({ ...account, rawHeaders });
    expect(first).toBe(translate({ ...account, rawHeaders: { "X-Session-ID": "source" } }, { metadata: { agent_id: "agent-one" } }));
    expect(first).not.toBe(translate({ ...account, rawHeaders: { "X-Session-ID": "source" } }));
    expect(first).not.toBe(translate({ ...account, rawHeaders, connectionId: "other-account" }));
  });

  it("maps non-int64 numeric strings to bounded values rather than forwarding overflowing numbers", () => {
    for (const valid of ["-9223372036854775808", "0", "9223372036854775807"]) expect(toNumericSessionId(valid)).toBe(valid);
    for (const invalid of ["-9223372036854775809", "9223372036854775808", "1".repeat(256)]) {
      const value = toNumericSessionId(invalid);
      expect(BigInt.asIntN(64, BigInt(value))).toBe(BigInt(value));
      expect(value).not.toBe(invalid);
    }
  });
});
