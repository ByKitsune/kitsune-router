import { describe, expect, it } from "vitest";
import { BRAND } from "../../branding/identity.mjs";
import { OpenCodeExecutor } from "../../open-sse/executors/opencode.js";

describe("OpenCode Free outbound identity", () => {
  const executor = new OpenCodeExecutor();

  it.each([{}, { "user-agent": "editor/1.0" }, { "user-agent": "unrelated-opencode/1.0" }])("uses router identity for independent callers", rawHeaders => {
    const headers = executor.buildHeaders({ rawHeaders: { ...rawHeaders, authorization: "Bearer downstream-key", "x-opencode-session": "unrelated" } }, true);
    expect(headers).toEqual({ "User-Agent": BRAND.binary, Authorization: "Bearer public", "Content-Type": "application/json", "Accept": "text/event-stream" });
  });

  it("reads native metadata from Headers with an explicit allowlist", () => {
    const rawHeaders = new Headers({
      "User-Agent": "opencode/2.1.3", "x-opencode-request": "original-request",
      "Cookie": "session=private", authorization: "Bearer router-key", "x-forwarded-for": "192.0.2.14",
    });
    expect(executor.buildHeaders({ rawHeaders }, false)).toEqual({
      "User-Agent": "opencode/2.1.3", "x-opencode-request": "original-request",
      "Content-Type": "application/json", "Accept": "*/*", Authorization: "Bearer public",
    });
  });

  it("omits malformed client metadata without replacing it", () => {
    const rawHeaders = { "User-Agent": "opencode/2.1.3", "x-opencode-session": "invalid\nvalue", "x-opencode-request": "x".repeat(513) };
    const headers = executor.buildHeaders({ rawHeaders }, true);
    expect(headers).not.toHaveProperty("x-opencode-session");
    expect(headers).not.toHaveProperty("x-opencode-request");
  });
});
