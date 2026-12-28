import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ details: vi.fn(), logs: vi.fn() }));
vi.mock("@/lib/usageDb", () => ({ getRequestDetails: calls.details, getRecentLogs: calls.logs }));

beforeEach(() => {
  calls.details.mockReset();
  calls.details.mockResolvedValue({ details: [{ id: "historical", model: "safe-model", request: { messages: ["private history"] }, response: { secret: "private answer" }, tokens: { prompt_tokens: 0 } }], pagination: { page: 1 } });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe.each(["logs", "request-logs"])("private usage history: %s", endpoint => {
  const read = async () => {
    const handler = endpoint === "logs" ? await import("@/app/api/usage/logs/route.js") : await import("@/app/api/usage/request-logs/route.js");
    return handler.GET();
  };

  it("keeps zero and unknown counts distinct and redacts unsafe stored fields without misattributing a row", async () => {
    const safe = "01-01-2026 00:00:01 | gpt-4o | OPENAI | work | - | 0 | 200 OK";
    calls.logs.mockResolvedValueOnce([
      safe, "01-01-2026 00:00:02 | sk-synthetic-canary | OPENAI | canary@example.invalid | 1 | 2 | error: private-canary",
      "01-01-2026 00:00:03 | model | OPENAI | ambiguous | private-canary | 1 | 2 | ok",
    ]);
    const response = await read();
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    const logs = await response.json();
    expect(logs[0]).toBe(safe);
    expect(logs[1]).toMatch(/ \| acc_[a-f0-9]{8} \| 1 \| 2 \| /);
    expect(logs[2].split(" | ")).not.toHaveLength(7);
    expect(JSON.stringify(logs)).not.toContain("canary");
  });

  it("keeps diagnostic exceptions out of the response and both console sinks", async () => {
    calls.logs.mockRejectedValueOnce(new Error("private-canary"));
    const response = await read();
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.text()).not.toContain("canary");
    expect(console.error.mock.calls.flat().map(String).join(" ")).not.toContain("canary");
  });
});

describe("request-detail API filter validation", () => {
  it.each(["page=1junk", "page=1.5", "page=0x10", "pageSize=50junk", "startDate=not-a-date", "endDate=not-a-date", "startDate=2026-11-18&endDate=2026-11-17"])("returns a caller error without querying on %s", async query => {
    const route = await import("@/app/api/usage/request-details/route.js");
    const response = await route.GET(new Request(`http://localhost/api/usage/request-details?${query}`));
    expect(response.status).toBe(400);
    expect(calls.details).not.toHaveBeenCalled();
    expect(console.error).not.toHaveBeenCalled();
  });

  it("matches exact IDs and projects legacy records instead of spreading arbitrary import fields", async () => {
    const route = await import("@/app/api/usage/request-details/route.js");
    const get = id => route.GET(new Request(`http://localhost/api/usage/request-details?requestId=${encodeURIComponent(id)}`));
    for (const invalid of ["", "line\\nkey", "x".repeat(129)]) expect((await get(invalid)).status).toBe(400);
    expect(calls.details).not.toHaveBeenCalled();
    calls.details.mockResolvedValueOnce({ details: [{ id: "old", requestId: "req-1", attempt: 3,
      comboPath: ["main", "sk-secret-canary"], apiKey: "secret-canary", error: "secret-canary",
      response: { text: "secret-canary" }, tokens: { input_tokens: "12", raw: "secret-canary" } }] });
    const result = await (await get("req-1")).json();
    expect(calls.details).toHaveBeenCalledWith(expect.objectContaining({ requestId: "req-1" }));
    expect(result.details[0]).toMatchObject({ id: "old", requestId: "req-1", attempt: 3,
      comboPath: ["main", "[redacted]"], tokens: { input_tokens: 12 }, response: { redacted: true } });
    expect(JSON.stringify(result)).not.toContain("canary");
  });

  it("retains documented defaults, filters, and historical payload redaction", async () => {
    const route = await import("@/app/api/usage/request-details/route.js");
    const response = await route.GET(new Request("http://localhost/api/usage/request-details?provider=synthetic-provider&startDate=2026-11-17"));
    expect(response.status).toBe(200);
    expect(calls.details).toHaveBeenCalledWith(expect.objectContaining({ page: 1, pageSize: 20, provider: "synthetic-provider", startDate: "2026-11-17T00:00:00.000Z" }));
    const result = await response.json();
    expect(result.details[0]).toMatchObject({ model: "safe-model", request: { redacted: true }, response: { redacted: true }, tokens: { prompt_tokens: 0 } });
    expect(JSON.stringify(result)).not.toContain("private");
  });
});
