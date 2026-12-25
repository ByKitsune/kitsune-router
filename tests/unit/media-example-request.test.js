import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { jsonExampleCurl, postMediaExample, transcriptionExampleCurl } from "@/app/(dashboard)/dashboard/media-providers/exampleRequest.js";

// Only exercise shell tokenization. The shell function never starts curl,
// accesses the named files, or opens a connection.
function argumentsOf(command) {
  const result = spawnSync("sh", ["-c", `curl() { printf '%s\\0' "$@"; }\n${command}`], { encoding: "utf8", timeout: 1500 });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.split("\0").slice(0, -1);
}

const url = "https://fixture.invalid/[one,two]/it's-$(printf changed)?a=1&b=2";
const start = ["--globoff", "--proto", "=http,https", "-X", "POST", "--url", url, "-H", "Authorization: Bearer YOUR_KEY"];

describe.skipIf(process.platform === "win32")("copyable POSIX media examples", () => {
  it("keeps a tunnel URL, pinned selector and JSON in separate literal arguments", () => {
    const connectionId = "job 'quoted' $HOME `printf changed`";
    const body = { model: "fixture/vendor/voice's-name", input: "$(printf changed)\n$HOME \"quote\" ; echo", temperature: 0 };
    const args = argumentsOf(jsonExampleCurl(url, body, { connectionId, stream: true, output: "speech.wav" }));
    expect(args).toEqual([...start, "-H", "Content-Type: application/json", "-H", `x-connection-id: ${connectionId}`,
      "-H", "Accept: text/event-stream", "--data-raw", JSON.stringify(body), "--output", "speech.wav"]);
  });

  it("quotes curl's nested file list and does not interpret form strings as files or directives", () => {
    const filename = `audio's "clip";type=x,second\\side $(printf changed).wav`;
    const fields = { model: "audio/voice's-model", language: "en", temperature: "0", prompt: "@text;type=x,more $(printf changed)", response_format: "text" };
    const args = argumentsOf(transcriptionExampleCurl(url, filename, fields));
    expect(args).toEqual([...start, "--form", String.raw`file=@"./audio's \"clip\";type=x,second\\side $(printf changed).wav"`,
      "--form-string", "model=audio/voice's-model", "--form-string", "language=en", "--form-string", "temperature=0",
      "--form-string", `prompt=${fields.prompt}`, "--form-string", "response_format=text"]);
    expect(argumentsOf(transcriptionExampleCurl(url, "-", { prompt: "<text" })).slice(-4))
      .toEqual(["--form", 'file=@"./-"', "--form-string", "prompt=<text"]);
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("media Run credentials", () => {
  it("uses only the active key on the same-origin POST and leaves the caller's headers unchanged", async () => {
    const keys = [
      { key: "off", isActive: false }, { key: "missing-status" }, { key: "unknown", isActive: "false" },
      { key: "", isActive: true }, { key: "YOUR_KEY", isActive: true }, { key: "sk_kitsunerouter", isActive: true },
      { key: "abc", isActive: true },
    ];
    const request = vi.fn().mockResolvedValueOnce(Response.json({ keys })).mockResolvedValueOnce(Response.json({ data: [] }));
    vi.stubGlobal("fetch", request);
    const headers = Object.freeze({ "Content-Type": "application/json", "x-connection-id": "selected" });
    const body = JSON.stringify({ model: "fixture/model", input: "hello" });
    await postMediaExample("/api/v1/embeddings", { headers, body }, new AbortController().signal);
    const security = { mode: "same-origin", redirect: "error", cache: "no-store" };
    expect(request.mock.calls[0][0]).toBe("/api/keys");
    expect(request.mock.calls[0][1]).toMatchObject(security);
    expect(request.mock.calls[0][1].headers).toBeUndefined();
    expect(request.mock.calls[1][0]).toBe("/api/v1/embeddings");
    expect(request.mock.calls[1][1]).toMatchObject({ ...security, method: "POST", headers: { ...headers, Authorization: "Bearer abc" }, body });
    expect(headers.Authorization).toBeUndefined();
  });

  it("keeps a keyless local FormData request intact without a synthetic token or content type", async () => {
    const body = new FormData();
    body.set("prompt", "@ordinary text");
    const request = vi.fn().mockResolvedValueOnce(Response.json({ keys: [] })).mockResolvedValueOnce(Response.json({ text: "ok" }));
    vi.stubGlobal("fetch", request);
    await postMediaExample("/api/v1/audio/transcriptions", { body }, new AbortController().signal);
    expect(request.mock.calls[1][1].body).toBe(body);
    expect(request.mock.calls[1][1].headers).toBeUndefined();
  });

  it.each(["malformed", "invalid header"])("does not put %s key material in a displayed failure", async reason => {
    const response = reason === "malformed" ? new Response("private-credential")
      : Response.json({ keys: [{ key: "private-credential\ninvalid", isActive: true }] });
    const request = vi.fn().mockResolvedValueOnce(response);
    vi.stubGlobal("fetch", request);
    await expect(postMediaExample("/api/v1/embeddings", { body: "{}" }, new AbortController().signal))
      .rejects.toThrow(/^(Failed to fetch keys|No active gateway API key for this test\.)$/);
    expect(request.mock.calls.map(([path]) => path)).toEqual(["/api/keys"]);
  });

  it.each(["expired", "disabled", "cancelled"])("prevents inference after a %s credential lookup", async reason => {
    const controller = new AbortController();
    const request = vi.fn().mockImplementation(async () => {
      if (reason === "cancelled") controller.abort();
      return Response.json({ keys: [{ key: "fixture-secret", isActive: reason !== "disabled" }] }, { status: reason === "expired" ? 401 : 200 });
    });
    vi.stubGlobal("fetch", request);
    await expect(postMediaExample("/api/v1/audio/speech", { body: "{}" }, controller.signal)).rejects.toThrow(/keys|active gateway API key|abort/i);
    expect(request.mock.calls.map(([path]) => path)).toEqual(["/api/keys"]);
  });
});
