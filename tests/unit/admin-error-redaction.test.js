import { describe, expect, it } from "vitest";
import { adminErrorMessage } from "@/shared/utils/adminError.js";

describe("adminErrorMessage", () => {
  it("redacts bearer tokens, secret assignments and key-like values", () => {
    const message = adminErrorMessage(new Error(
      "upstream rejected Authorization: Bearer abcdefghijklmnop for apiKey=sk-abcdefghijklmnopqrstuvwxyz1234",
    ));
    expect(message).not.toMatch(/abcdefghijklmnop/);
    expect(message).toContain("[REDACTED]");
  });

  it("redacts URL credentials, private paths and emails", () => {
    const message = adminErrorMessage(new Error(
      "request to https://user:pass@api.example.com/v1 failed at /root/.kitsune-router/auth.json for admin@example.com",
    ));
    expect(message).not.toMatch(/user:pass/);
    expect(message).not.toMatch(/\/root\//);
    expect(message).not.toMatch(/admin@example\.com/);
    expect(message).toContain("[REDACTED URL]");
    expect(message).toContain("[REDACTED PATH]");
  });

  it("returns the fallback for empty or non-string errors", () => {
    expect(adminErrorMessage(new Error(""), "safe fallback")).toBe("safe fallback");
    expect(adminErrorMessage(null, "safe fallback")).toBe("safe fallback");
  });

  it("bounds long messages", () => {
    expect(adminErrorMessage(new Error("x".repeat(2000))).length).toBeLessThanOrEqual(500);
  });
});
