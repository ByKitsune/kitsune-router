// A2: locks resolveSessionId priority/stickiness (codex/kiro/antigravity centralization).
import { describe, it, expect, beforeEach, vi } from "vitest";
import { MEMORY_CONFIG } from "../../open-sse/config/runtimeConfig.js";
import { detectFormat } from "../../open-sse/services/provider.js";
import { resolveContinuationId, resolveSessionId, resolveSessionIdentity, deriveSessionId, clearSessionStore } from "../../open-sse/utils/sessionManager.js";

// The first visible assistant text provides a bounded conversation anchor.
const longAssistant = "x".repeat(80);
const bodyWithAssistant = { messages: [{ role: "assistant", content: longAssistant }] };
const bodyWithUserOnly = { messages: [{ role: "user", content: "hello from first user message anchor" }] };

beforeEach(() => {
  clearSessionStore();
});

describe("resolveSessionId", () => {
  it.each([new Headers({ "X-Session-ID": "current-session" }), { "X-Session-ID": "current-session" }])("reads Headers and mixed-case records with the same session priority", headers => {
    expect(resolveSessionId({ headers, body: { prompt_cache_key: "body-session" }, connectionId: "session-record", scope: "codex" })).toBe("current-session");
  });

  it.each(["bad\r\nsession", "bad\u0000session", "bad\u001fsession", "bad\u007fsession"])("rejects control characters in session metadata: %j", session => {
    expect(resolveSessionId({ headers: { "x-session-id": session }, body: { prompt_cache_key: "safe-body-session" }, scope: "codex" })).toBe("safe-body-session");
    expect(resolveSessionId({ body: { prompt_cache_key: session }, workspaceId: "safe-workspace", scope: "codex" })).toBe("safe-workspace");
  });

  it("stickiness: same body+connectionId+scope -> same id", () => {
    const opts = { body: bodyWithAssistant, connectionId: "conn1", scope: "codex" };
    expect(resolveSessionId(opts)).toBe(resolveSessionId(opts));
  });

  it("different connectionId -> different id", () => {
    const a = resolveSessionId({ body: bodyWithAssistant, connectionId: "connA", scope: "codex" });
    const b = resolveSessionId({ body: bodyWithAssistant, connectionId: "connB", scope: "codex" });
    expect(a).not.toBe(b);
  });

  it("different scope -> different id", () => {
    const a = resolveSessionId({ body: bodyWithAssistant, connectionId: "conn1", scope: "codex" });
    const b = resolveSessionId({ body: bodyWithAssistant, connectionId: "conn1", scope: "kiro" });
    expect(a).not.toBe(b);
  });

  it("uses the connection fallback when assistant text is absent", () => {
    const opts = { body: bodyWithUserOnly, connectionId: "conn1", scope: "codex" };
    expect(resolveSessionId(opts)).toBe(resolveSessionId(opts));
  });

  it("assistant anchor wins once assistant text reaches cap", () => {
    const shortAssistant = { messages: [{ role: "user", content: "same user" }, { role: "assistant", content: "y".repeat(80) }] };
    const a = resolveSessionId({ body: shortAssistant, connectionId: "conn1", scope: "codex" });
    const b = resolveSessionId({ body: shortAssistant, connectionId: "conn1", scope: "codex" });
    expect(a).toBe(b);
  });

  it("fallback: empty body+no header+no workspaceId -> deriveSessionId(connectionId)", () => {
    const got = resolveSessionId({ body: {}, connectionId: "connFallback" });
    expect(got).toBe(deriveSessionId("connFallback"));
  });

  it("client override: x-session-id header wins, skips later steps", () => {
    const got = resolveSessionId({
      headers: { "x-session-id": "client-sess-123" },
      body: bodyWithAssistant,
      connectionId: "conn1",
      workspaceId: "ws1",
      scope: "codex",
    });
    expect(got).toBe("client-sess-123");
  });

  it("does not treat request-scoped x-client-request-id as a session override", () => {
    const first = resolveSessionId({
      headers: { "x-client-request-id": "req-1" },
      body: bodyWithUserOnly,
      connectionId: "conn1",
      scope: "kiro",
    });
    const second = resolveSessionId({
      headers: { "x-client-request-id": "req-2" },
      body: bodyWithUserOnly,
      connectionId: "conn1",
      scope: "kiro",
    });

    expect(first).not.toBe("req-1");
    expect(second).not.toBe("req-2");
    expect(first).not.toBe(second);
  });

  it("does not treat request-scoped previous_response_id as a Kiro session override", () => {
    const first = resolveSessionId({
      body: { ...bodyWithUserOnly, previous_response_id: "resp-1" },
      connectionId: "conn1",
      scope: "kiro",
    });
    const second = resolveSessionId({
      body: { ...bodyWithUserOnly, previous_response_id: "resp-2" },
      connectionId: "conn1",
      scope: "kiro",
    });

    expect(first).not.toBe("resp-1");
    expect(second).not.toBe("resp-2");
    expect(first).not.toBe(second);
  });

  it("does not treat raw metadata.user_id as a Kiro conversation session", () => {
    const first = resolveSessionId({
      body: {
        metadata: { user_id: "user-123" },
        messages: [{ role: "user", content: "new chat about invoices" }],
      },
      connectionId: "conn1",
      scope: "kiro",
    });
    const second = resolveSessionId({
      body: {
        metadata: { user_id: "user-123" },
        messages: [{ role: "user", content: "unrelated new chat about refunds" }],
      },
      connectionId: "conn1",
      scope: "kiro",
    });

    expect(first).not.toBe("user-123");
    expect(second).not.toBe("user-123");
    expect(first).not.toBe(second);
  });

  it("keeps Claude Code session_id metadata as a Kiro conversation session", () => {
    const body = {
      metadata: { user_id: JSON.stringify({ session_id: "claude-code-session-123" }) },
      messages: [{ role: "user", content: "same Claude Code session" }],
    };

    expect(resolveSessionId({ body, connectionId: "conn1", scope: "kiro" })).toBe("claude:claude-code-session-123");
  });

  it("keeps raw metadata.user_id as a non-Kiro session fallback", () => {
    const got = resolveSessionId({
      body: {
        metadata: { user_id: "user-123" },
        messages: [{ role: "user", content: "non-Kiro provider" }],
      },
      connectionId: "conn1",
      scope: "codex",
    });

    expect(got).toBe("user-123");
  });

  it("keeps x-client-request-id as a session override outside Kiro scope", () => {
    const got = resolveSessionId({
      headers: { "x-client-request-id": "req-1" },
      body: bodyWithAssistant,
      connectionId: "conn1",
      scope: "codex",
    });

    expect(got).toBe("req-1");
  });


  it("workspaceId path: empty body + workspaceId set -> normalized workspaceId", () => {
    const got = resolveSessionId({ body: {}, connectionId: "conn1", workspaceId: "ws-abc" });
    expect(got).toBe("ws-abc");
  });

  it("uses fresh Kiro sessions for unrelated headerless requests on the same connection", () => {
    const a = resolveSessionId({ body: bodyWithUserOnly, connectionId: "conn1", scope: "kiro" });
    const b = resolveSessionId({ body: bodyWithUserOnly, connectionId: "conn1", scope: "kiro" });
    expect(a).not.toBe(b);
  });

  it("marks generated headerless Kiro sessions as ephemeral", () => {
    const generated = resolveSessionIdentity({ body: bodyWithUserOnly, connectionId: "conn1", scope: "kiro" });
    const explicit = resolveSessionIdentity({
      headers: { "x-session-id": "client-sess-123" },
      body: bodyWithUserOnly,
      connectionId: "conn1",
      scope: "kiro",
    });

    expect(generated.ephemeral).toBe(true);
    expect(explicit).toEqual({ sessionId: "client-sess-123", ephemeral: false });
  });

  it("does not switch Kiro headerless requests to assistant-text session ids mid-conversation", () => {
    const withAssistant = { messages: [{ role: "user", content: "same user" }, { role: "assistant", content: "y".repeat(80) }] };
    const a = resolveSessionId({ body: withAssistant, connectionId: "conn1", scope: "kiro" });
    const b = resolveSessionId({ body: withAssistant, connectionId: "conn1", scope: "kiro" });
    expect(a).not.toBe(b);
  });
});

describe("native envelope and subagent isolation", () => {
  const session = body => resolveSessionId({ body, connectionId: "shared", scope: "antigravity" });

  it("recognizes wrapped sessions through null content and keeps distinct child identities", () => {
    const wrapped = metadata => ({ contents: null, request: { contents: [], metadata } });
    expect(session(wrapped({ user_id: "user_u_account_a_session_4444-abcd" }))).toBe("claude:4444-abcd");
    expect(session(wrapped({ session: "legacy" }))).toBe("legacy");
    expect(session({ contents: null, request: { conversation: { id: "chat-A" } } })).toBe("chat-A");
    const leaf = session(wrapped({ session: "root", subagentId: "leaf", parentAgentId: "main" }));
    expect(leaf).toBe(session({ session_id: "root", metadata: { subagent_id: "leaf", parent_agent_id: "leaf" } }));
    expect(leaf).not.toBe(session(wrapped({ session: "root", subagentId: "other" })));
    expect(leaf).not.toBe(session(wrapped({ session: "root", subagentId: "leaf", parentAgentId: "branch" })));
    expect(leaf).not.toContain("leaf");
    expect(leaf).not.toBe(session({ session_id: "root" }));
    expect(session(wrapped({ session: "root", agentId: "leaf" }))).toBe(leaf);
    expect(session({ session_id: "other", metadata: { agent_id: "leaf" } })).not.toBe(leaf);
  });

  it("distinguishes cascades, trajectories, parents and custom agent branches", () => {
    const withLabels = (labels, type) => session({ requestType: type, request: { labels } });
    const root = withLabels({ root_cascade_id: "root" });
    const child = withLabels({ root_cascade_id: "root", cascade_id: "child" });
    expect(root).toBe("antigravity:root");
    expect(child).toBe("antigravity:child");
    expect(withLabels({ trajectoryId: "trajectory", rootCascadeId: "root" })).toBe("antigravity:trajectory");
    expect(withLabels({ cascadeId: "child", parentCascadeId: "root" })).not.toBe(child);
    expect(withLabels({ cascadeId: "child" }, "custom_agent")).not.toBe(child);
    expect(withLabels({ cascadeId: "child", parentCascadeId: "one" })).not.toBe(withLabels({ cascadeId: "child", parentCascadeId: "two" }));
    expect(session({ request: { sessionId: {}, labels: { cascade_id: "valid" } } })).toBe("antigravity:valid");
    expect(session({ request: { sessionId: 0 } })).toBe("antigravity:0");
  });

  it("prioritizes a current OpenCode child over a copied parent without leaking the parent across turns", () => {
    for (const headers of [{ "X-Session-Id": "parent", "X-OpenCode-Session-ID": "child" }, new Headers({ "x-session-id": "parent", "x-opencode-session-id": "child" })]) {
      expect(resolveSessionId({ headers })).toBe("child");
      expect(resolveSessionId({ headers, body: { metadata: { user_id: "user_session_abcd" } } })).toBe("claude:abcd");
    }
    expect(resolveSessionId({ headers: { "X-HTTP-Session-ID": "hub" } })).toBe("hub");
  });

  it("rejects header-unsafe and oversized metadata without discarding a valid lower-priority session", () => {
    expect(session({ metadata: { user_id: `user_session_${"a".repeat(257)}` }, session_id: "valid" })).toBe("valid");
    expect(session({ prompt_cache_key: "unsafe\rsuffix", session_id: "valid" })).toBe("valid");
    expect(session({ prompt_cache_key: "not-a-byte-界", sessionId: "valid" })).toBe("valid");
  });

  it("stops at a visible assistant anchor without copying or reading later multimedia", () => {
    const trap = Object.defineProperty({}, "text", { get() { throw Error("examined unneeded media"); } });
    const turn = { role: "MODEL", parts: [{ thought: true, text: "private".repeat(20) }, null, { text: longAssistant }, trap] };
    const wrapped = session({ contents: null, request: { contents: [turn] } });
    expect(wrapped).toBe(session(bodyWithAssistant));
    expect(wrapped).not.toBe(session({ contents: [{ role: "model", parts: [{ text: "y".repeat(55) }] }] }));
    expect(session({ input: [{ role: "assistant", content: [{ type: "reasoning", text: longAssistant }, { output: { private: longAssistant } }] }] }))
      .toBe(session({}));
  });

  it("expires every generated identity on read, even before the cleanup tick", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const continuation = () => resolveContinuationId({ sessionId: "thread", connectionId: "shared", scope: "kiro" });
      const ids = () => [session({}), session(bodyWithAssistant), continuation()];
      const before = ids();
      vi.setSystemTime(Date.now() + MEMORY_CONFIG.sessionTtlMs - 1);
      expect(ids()).toEqual(before);
      vi.setSystemTime(Date.now() + MEMORY_CONFIG.sessionTtlMs);
      ids().forEach((id, index) => expect(id).not.toBe(before[index]));
      expect(session({ session_id: "client" })).toBe("client");
    } finally { vi.useRealTimers(); }
  });

  it("does not share account-only fallbacks or delimiter-colliding continuation tuples", () => {
    expect(resolveSessionId({ connectionId: "shared", scope: "codex" })).not.toBe(session({}));
    expect(resolveContinuationId({ sessionId: "a:b", connectionId: "c" }))
      .not.toBe(resolveContinuationId({ sessionId: "b", connectionId: "c:a" }));
  });

  it("detects system-less Claude blocks and nullable Responses fields without stealing explicit Chat messages", () => {
    for (const type of ["tool_use", "tool_result", "thinking", "redacted_thinking"]) {
      expect(detectFormat({ messages: [{ role: "user", content: "hello" }, { role: "assistant", content: [null, { type }] }] })).toBe("claude");
    }
    expect(detectFormat({ messages: null, input: "" })).toBe("openai-responses");
    expect(detectFormat({ messages: [], input: "ignored", system: null })).toBe("openai");
    expect(detectFormat({ model: "openai/custom", messages: [{ role: "user", content: [{ type: "tool_result" }] }] })).toBe("openai");
  });
});

describe("resolveContinuationId", () => {
  it("keeps continuation id stable for the same Kiro session", () => {
    const opts = { sessionId: "kiro-session-1", connectionId: "conn1", scope: "kiro" };
    expect(resolveContinuationId(opts)).toBe(resolveContinuationId(opts));
  });

  it("uses a different continuation id for a different Kiro session", () => {
    const a = resolveContinuationId({ sessionId: "kiro-session-1", connectionId: "conn1", scope: "kiro" });
    const b = resolveContinuationId({ sessionId: "kiro-session-2", connectionId: "conn1", scope: "kiro" });
    expect(a).not.toBe(b);
  });

  it("does not evict a recently used continuation id when the store exceeds its cap", () => {
    const first = resolveContinuationId({ sessionId: "kiro-session-0", connectionId: "conn1", scope: "kiro" });
    for (let i = 1; i < 5000; i++) {
      resolveContinuationId({ sessionId: `kiro-session-${i}`, connectionId: "conn1", scope: "kiro" });
    }
    expect(resolveContinuationId({ sessionId: "kiro-session-0", connectionId: "conn1", scope: "kiro" })).toBe(first);
    resolveContinuationId({ sessionId: "kiro-session-5000", connectionId: "conn1", scope: "kiro" });

    expect(resolveContinuationId({ sessionId: "kiro-session-0", connectionId: "conn1", scope: "kiro" })).toBe(first);
  });

  it("evicts old continuation ids when the store exceeds its cap", () => {
    const first = resolveContinuationId({ sessionId: "kiro-session-0", connectionId: "conn1", scope: "kiro" });
    for (let i = 1; i <= 5000; i++) {
      resolveContinuationId({ sessionId: `kiro-session-${i}`, connectionId: "conn1", scope: "kiro" });
    }

    const afterEviction = resolveContinuationId({ sessionId: "kiro-session-0", connectionId: "conn1", scope: "kiro" });
    expect(afterEviction).not.toBe(first);
  });

  it("does not let ephemeral Kiro continuations evict explicit session continuations", () => {
    const stable = resolveContinuationId({ sessionId: "explicit-session", connectionId: "conn1", scope: "kiro" });
    for (let i = 0; i <= 5000; i++) {
      resolveContinuationId({ sessionId: `ephemeral-session-${i}`, connectionId: "conn1", scope: "kiro", ephemeral: true });
    }

    expect(resolveContinuationId({ sessionId: "explicit-session", connectionId: "conn1", scope: "kiro" })).toBe(stable);
  });
});
