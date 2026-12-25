import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../open-sse/translator/concerns/image.js", async original => ({
  ...await original(), fetchImageAsBase64: vi.fn(),
}));
import { fetchImageAsBase64 } from "../../open-sse/translator/concerns/image.js";
import { prefetchRemoteImages } from "../../open-sse/translator/concerns/prefetch.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

const url = "https://images.example/repeated.png";
const inline = "data:image/png;base64,iVBORw0KGgo=";
const image = () => ({ type: "image_url", image_url: { url, detail: "high" } });
beforeEach(() => fetchImageAsBase64.mockReset().mockResolvedValue({ url: inline, mimeType: "image/png" }));

describe("request-local image occurrence deduplication", () => {
  it("fetches once for repeated references, preserves all occurrences and does not cache another request", async () => {
    const request = () => ({ messages: [
      { role: "user", content: [image(), image()] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: [image()] }] },
    ] });
    const body = request();
    expect(await prefetchRemoteImages(body, FORMATS.OPENAI, FORMATS.GEMINI)).toBe(3);
    expect(fetchImageAsBase64).toHaveBeenCalledTimes(1);
    expect(body.messages[0].content.map(part => part.image_url)).toEqual([{ url: inline, detail: "high" }, { url: inline, detail: "high" }]);
    expect(body.messages[1].content[0].content[0].image_url.url).toBe(inline);
    await prefetchRemoteImages(request(), FORMATS.OPENAI, FORMATS.GEMINI);
    expect(fetchImageAsBase64).toHaveBeenCalledTimes(2);
  });

  it("visits explicit legacy Gemini result/output media but leaves ordinary Struct records alone", async () => {
    const ordinary = { name: "literal", inlineData: { mimeType: "image/png", data: "not-a-media-part" }, example: image() };
    const body = { contents: [{ role: "user", parts: [{ functionResponse: { name: "capture", response: {
      result: [ordinary, { fileData: { mimeType: "image/png", fileUri: url } }], output: [image()],
    } } }] }] };
    expect(await prefetchRemoteImages(body, FORMATS.GEMINI, FORMATS.GEMINI)).toBe(2);
    const response = body.contents[0].parts[0].functionResponse.response;
    expect(response.result[0]).toBe(ordinary);
    expect(response.result[1]).toEqual({ inlineData: { mimeType: "image/png", data: "iVBORw0KGgo=" } });
    expect(response.output[0].image_url.url).toBe(inline);
    expect(fetchImageAsBase64).toHaveBeenCalledTimes(1);
  });

  it("honors synchronous caller cancellation before starting another worker or committing cached results", async () => {
    const controller = new AbortController();
    fetchImageAsBase64.mockImplementationOnce(async (_url, options) => {
      expect(options.signal).toBe(controller.signal);
      controller.abort(new Error("caller cancelled"));
      return { url: inline, mimeType: "image/png" };
    });
    const body = { messages: [{ role: "user", content: [image(), image(), { type: "image_url", image_url: { url: "https://images.example/other.png" } }] }] };
    expect(await prefetchRemoteImages(body, FORMATS.OPENAI, FORMATS.GEMINI, { signal: controller.signal })).toBe(0);
    expect(fetchImageAsBase64).toHaveBeenCalledTimes(1);
    expect(body.messages[0].content.map(part => part.image_url.url)).toEqual([url, url, "https://images.example/other.png"]);
  });

  it("commits nothing on required failure, but retains successful occurrences in best-effort mode", async () => {
    const broken = "https://images.example/broken?private-fixture";
    const body = { messages: [{ role: "user", content: [
      image(), { type: "tool_result", tool_use_id: "capture", content: [
        { type: "image", source: { type: "url", url: broken } }, image(),
      ] },
    ] }] };
    const original = structuredClone(body);
    fetchImageAsBase64.mockImplementation(async address => address === broken ? null : { url: inline, mimeType: "image/png" });
    await expect(prefetchRemoteImages(body, FORMATS.OPENAI, FORMATS.CLAUDE, { required: true }))
      .rejects.toMatchObject({ code: "image_prefetch_failed", param: "messages.0.content.1.content.0.source.url",
        message: expect.not.stringMatching(/images[.]example|private-fixture/) });
    expect(body).toEqual(original);
    expect(await prefetchRemoteImages(body, FORMATS.OPENAI, FORMATS.CLAUDE)).toBe(2);
    expect(body.messages[0].content[0].image_url.url).toBe(inline);
    expect(body.messages[0].content[1].content[0].source.url).toBe(broken);
    expect(body.messages[0].content[1].content[1].image_url.url).toBe(inline);
    expect(fetchImageAsBase64.mock.calls.map(([addr]) => addr)).toEqual([url, broken, url, broken]);
  });

  it.each([FORMATS.OPENAI, FORMATS.OPENAI_RESPONSES, FORMATS.COMMANDCODE])("does not require conversion for URL-capable %s", async target => {
    const body = { messages: [{ role: "user", content: [image()] }] };
    expect(await prefetchRemoteImages(body, FORMATS.OPENAI, target, { required: true })).toBe(0);
    expect(fetchImageAsBase64).not.toHaveBeenCalled();
    expect(body.messages[0].content[0]).toEqual(image());
  });

  it("leaves a native Gemini Files API resource alone without exempting other origins", async () => {
    const files = [
      "https://generativelanguage.googleapis.com/v1beta/files/fixture-123",
      "gs://fixture-bucket/picture.png",
      "https://generativelanguage.googleapis.com.invalid/v1beta/files/fixture-123",
    ];
    const body = { contents: [{ role: "user", parts: files.map(file_uri => ({ file_data: { mime_type: "image/png", file_uri } })) }] };
    fetchImageAsBase64.mockResolvedValue(null);
    await expect(prefetchRemoteImages(body, FORMATS.GEMINI, FORMATS.GEMINI, { required: true }))
      .rejects.toMatchObject({ code: "image_prefetch_failed", param: "contents.0.parts.2.file_data.file_uri" });
    expect(fetchImageAsBase64.mock.calls.map(([addr]) => addr)).toEqual([files[2]]);
    expect(body.contents[0].parts.map(part => part.file_data.file_uri)).toEqual(files);
  });

  it("deduplicates failed fetches only within the current request", async () => {
    fetchImageAsBase64.mockResolvedValue(null);
    const body = { messages: [{ role: "user", content: [image(), image()] }] };
    expect(await prefetchRemoteImages(body, FORMATS.OPENAI, FORMATS.CLAUDE)).toBe(0);
    expect(fetchImageAsBase64).toHaveBeenCalledTimes(1);
    expect(body.messages[0].content.map(part => part.image_url.url)).toEqual([url, url]);
  });
});
