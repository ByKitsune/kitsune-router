import { afterEach, describe, expect, it } from "vitest";
import {
  clearSessionStore, resolveAffinityKey, resolveContinuationId, resolveSessionId, resolveSessionIdentity,
} from "../../open-sse/utils/sessionManager.js";

const affinity = (headers, body, scope = "codex") => resolveAffinityKey(headers, body, scope);
const session = (headers, body, scope = "codex") => resolveSessionId({ headers, body, scope, connectionId: "same-account" });
afterEach(clearSessionStore);

describe("explicit session signals before transport IDs", () => {
  it.each([
    "X-Http-Session-Id", "X-Session-Id", "X-Session-Affinity", "X-Slot-Session-Id",
    "X-Task-ID", "X-Task_ID", "X-Conversation-Id", "Conversation-Id", "X-Thread-Id", "Thread_id",
  ])("uses %s for both selection and execution even when each call has a new request ID", name => {
    const record = { "x-client-request-id": "turn-one", [name]: "same-conversation" };
    const headers = new Headers({ [name]: "same-conversation", "X-Client-Request-Id": "turn-two" });
    expect(affinity(record)).toBe("same-conversation");
    expect(session(headers)).toBe(affinity(record));
    expect(affinity(headers)).toBe(affinity(record));
  });

  it.each([
    { prompt_cache_key: "conversation" }, { conversation: { id: "conversation" } },
    { session_id: "conversation" }, { metadata: { sessionID: "conversation" } },
    { metadata: { child_session_id: "conversation" } }, { extra_body: { sessionId: "conversation" } },
    { thread_id: "conversation" }, { task_id: "conversation" },
    { contents: null, request: { metadata: { taskId: "conversation" } } },
    { request: { extraBody: { sessionId: "conversation" } } },
  ])("retains body conversation signals when request headers rotate: %j", body => {
    const a = { "X-Client-Request-ID": "correlation-a" };
    const b = new Headers({ "X-Client-Request-ID": "correlation-b" });
    expect(affinity(a, body)).toBe("conversation");
    expect(session(b, body)).toBe(affinity(a, body));
    expect(session(a, {})).toBe("correlation-a");
  });

  it("does not confuse the prefix shared by two conversations with their active IDs", () => {
    const headers = { "X-Session-Affinity": "cache-parent", "x-client-request-id": "turn" };
    const body = { conversation: "active", prompt_cache_key: "shared-prefix" };
    expect(session(headers, body)).toBe("active");
    expect(session({ ...headers, "X-Session-ID": "parent", "x-opencode-session-id": "child" }, body)).toBe("child");
    expect(session({ ...headers, "Thread-Id": "thread", "Session-Id": "root" })).toBe("root");
  });

  it("never treats joined, oversized, conflicting or inherited fields as one header", () => {
    const repeated = new Headers({ "X-Session-ID": "left" });
    repeated.append("x-session-id", "right");
    const inherited = Object.create({ "X-Session-ID": "inherited" });
    Object.defineProperty(inherited, "authorization", { enumerable: true, get() { throw Error("not a session field"); } });
    for (const headers of [repeated, inherited, { "X-Session-Id": "a", "x-session-id": "b" },
      { "X-Session-Id": "bad\r\nname" }, { "x-session-id": ["two", "values"] },
      { "X-Session-Id": "x".repeat(257) }, { "X-Session-Id": "left,right" }]) {
      expect(affinity(headers, { sessionId: "body" })).toBe("body");
      expect(session(headers, { sessionId: "body" })).toBe("body");
    }
  });

  it("uses the explicit Claude header before stale metadata and bounds even tagged IDs", () => {
    const body = { metadata: { user_id: ` \n${JSON.stringify({ session_id: "old" })}` } };
    expect(session(null, body)).toBe("claude:old");
    expect(session({ "X-Claude-Code-Session-Id": "current" }, body)).toBe("claude:current");
    const long = id => session({ "X-Claude-Code-Session-Id": id }, body);
    expect(long("a".repeat(256)).length).toBeLessThanOrEqual(256);
    expect(long("a".repeat(256))).not.toBe(long("a".repeat(255) + "b"));
    expect(long("a".repeat(257))).toBe("claude:old");
    expect(affinity(null, { metadata: { user_id: '{"session_id":"","private":"not-a-session"}' } })).toBe("");
  });
});

describe("child routing hints are scoped to their root", () => {
  it.each(["X-Http-Session-Id", "X-Session-Id", "X-Session-Affinity", "X-Slot-Session-Id", "X-Task-ID", "X-Thread-Id", "X-Conversation-Id"])(
    "isolates agents under %s regardless of header casing, representation or order", name => {
      const root = { [name]: "parent" };
      const branch = { "X-Agent-ID": "worker", ...root };
      const metadata = { request: { metadata: { subagentId: "worker" } } };
      const key = affinity(branch);
      expect(key).toBe(session(new Headers({ ...root, "x-claude-code-agent-id": "worker" })));
      expect(key).toBe(affinity(root, metadata));
      expect(key).not.toMatch(/parent|worker/);
      expect(key).not.toBe(affinity(root));
      expect(key).not.toBe(affinity({ ...root, "X-Agent-ID": "sibling" }));
      expect(key).not.toBe(affinity({ ...branch, [name]: "other" }));
      expect(affinity({ ...root, "x-agent-id": "main" })).toBe(affinity(root));
      expect(affinity({ ...root, "x-agent-id": "broken, duplicate" })).toBe(affinity(root));
    });

  it("keeps the Claude root, parent and child independent without forwarding a raw agent ID", () => {
    const body = { metadata: { user_id: JSON.stringify({ session_id: "parent" }) } };
    const headers = { "X-Claude-Code-Agent-Id": "leaf" };
    const key = session(headers, body);
    expect(key).not.toBe("claude:parent");
    expect(key).toBe(session({ ...headers, "X-Claude-Code-Parent-Agent-Id": "main" }, body));
    expect(key).toBe(session({ ...headers, "X-Claude-Code-Parent-Agent-Id": "leaf" }, body));
    expect(key).not.toBe(session({ ...headers, "X-Claude-Code-Parent-Agent-Id": "branch" }, body));
    expect(key).not.toMatch(/leaf|parent/);
    expect(affinity({ ...headers, "X-Claude-Code-Parent-Agent-Id": "branch" }, body)).toBe(
      affinity({ "X-Claude-Code-Session-Id": "parent" }, { metadata: { agent_id: "leaf", parent_agent_id: "branch" } }));
    expect(affinity(null, body)).toBe("claude:parent");
  });

  it("uses explicit child or fork lineage without promoting the source of a fork to a standalone root", () => {
    const child = (name, source) => affinity({ "X-Session-Id": "root" }, {
      metadata: { child_session_id: name }, forkSource: { sessionId: source },
    });
    expect(child("first", "source")).not.toBe(child("second", "source"));
    expect(child("first", "source")).not.toBe(child("first", "another"));
    expect(child("first", "source")).not.toBe("root");
    const standalone = source => affinity({}, { forkSource: { sessionId: source }, metadata: { childSessionId: "leaf" } });
    expect(standalone("root-a")).not.toBe(standalone("root-b"));
    expect(affinity({}, { forkSource: { sessionId: "source" }, metadata: { parent_agent_id: "context" } })).toBe("");
    const codex = { "Session-Id": "root", "X-Codex-Parent-Thread-Id": "root" };
    expect(affinity({ ...codex, "Thread-Id": "left" })).not.toBe(affinity({ ...codex, "Thread-Id": "right" }));
    expect(affinity({ ...codex, "Thread-Id": "root" })).toBe("root");
  });

  it("keeps headerless Kiro work ephemeral and never extracts IDs from prompts, metadata users or turn tokens", () => {
    const headers = new Headers({ "X-Agent-Id": "worker", "X-Client-Request-Id": "turn", "X-Task-ID": "step", "X-Session-Affinity": "prefix" });
    const body = { previous_response_id: "resp", thread_id: "work", metadata: { user_id: "user", parent_agent_id: "main" },
      messages: [{ role: "assistant", content: "x".repeat(64) }] };
    const identity = () => resolveSessionIdentity({ headers, body, connectionId: "account", scope: "kiro" });
    expect(affinity(headers, body, "kiro")).toBe("");
    const first = identity();
    expect(first.ephemeral).toBe(true);
    expect(identity().sessionId).not.toBe(first.sessionId);
    const explicit = session({ ...Object.fromEntries(headers), "X-Session-ID": "conversation" }, body, "kiro");
    const continuation = connectionId => resolveContinuationId({ sessionId: explicit, scope: "kiro", connectionId });
    expect(continuation("one")).not.toBe(continuation("two"));
  });

  it("does not anchor on omitted or uppercase user roles, system instructions, thoughts or inline media", () => {
    const unread = Object.defineProperty({}, "text", { get() { throw Error("examined opaque content"); } });
    const request = { contents: [null, { parts: [unread] }, { role: "USER", parts: [unread] },
      { role: "model", parts: [{ thought: true, text: "hidden".repeat(20) }, { inlineData: unread }] }],
      system_instruction: { parts: [unread] }, metadata: { parent_agent_id: "main" } };
    expect(affinity({}, { contents: null, request }, "antigravity")).toBe("");
    const anonymous = session({}, { request }, "antigravity");
    expect(anonymous).toBe(session({}, {}, "antigravity"));
  });
});
