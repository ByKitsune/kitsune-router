import { describe, expect, it, vi } from "vitest";
import { compressWithPxpipe, formatPxpipeLog } from "../../open-sse/rtk/pxpipe.js";

const bigText = "x".repeat(30000);
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";
const rendered = { type: "image", source: { type: "base64", media_type: "image/png", data: png } };
const claudeBody = () => ({
  model: "claude-fable-5",
  max_tokens: 100,
  messages: [{ role: "user", content: bigText }],
});

// A transform double mimicking pxpipe-proxy/transform's contract.
const appliedTransform = (outBody, imageCount = 1) => async () => ({
  applied: true,
  reason: "applied",
  body: new TextEncoder().encode(JSON.stringify(outBody)),
  info: { compressedChars: 25000, imageCount, imageBytes: 5000, imagePixels: 1500000 },
  cache: { ownsCacheControl: true, markerCount: 1 },
});

describe("compressWithPxpipe gates", () => {
  it("skips when disabled", async () => {
    const { body, summary } = await compressWithPxpipe(claudeBody(), { enabled: false });
    expect(body).toBeNull();
    expect(summary.reason).toBe("disabled");
  });

  it("skips when transform is unavailable (not installed)", async () => {
    const { body, summary } = await compressWithPxpipe(claudeBody(), { enabled: true, format: "claude", transform: null });
    expect(body).toBeNull();
    expect(summary.reason).toBe("not_installed");
  });

  it("skips non-Claude formats", async () => {
    const transform = vi.fn();
    const { body, summary } = await compressWithPxpipe(claudeBody(), { enabled: true, format: "openai", transform });
    expect(body).toBeNull();
    expect(summary.reason).toBe("unsupported_format");
    expect(transform).not.toHaveBeenCalled();
  });

  it("bypasses small prompts below minChars", async () => {
    const transform = vi.fn();
    const small = { model: "claude-fable-5", messages: [{ role: "user", content: "hi" }] };
    const { body, summary } = await compressWithPxpipe(small, { enabled: true, format: "claude", minChars: 25000, transform });
    expect(body).toBeNull();
    expect(summary.reason).toBe("below_threshold");
    expect(transform).not.toHaveBeenCalled();
  });

  it("applies the transform and reports savings", async () => {
    const compressed = { model: "claude-fable-5", messages: [{ role: "user", content: [rendered, rendered] }] };
    const { body, summary } = await compressWithPxpipe(claudeBody(), {
      enabled: true, format: "claude", minChars: 1000, transform: appliedTransform(compressed, 2),
    });
    expect(body).toEqual({ ...compressed, max_tokens: 100 });
    expect(summary.applied).toBe(true);
    expect(summary).toMatchObject({
      imageCount: 2, imageBytes: 2 * Buffer.from(png, "base64").length, imagedChars: bigText.length,
      tokensBeforeEst: 7500, tokensAfterEst: 2, tokensSavedEst: 7498,
    });
    expect(summary.savedPct).toBeGreaterThan(0);
    expect(formatPxpipeLog(summary)).toContain("2 image(s)");
  });

  it("passes through when the transform declines (not_profitable)", async () => {
    const transform = async () => ({ applied: false, reason: "not_profitable", body: new Uint8Array(), info: {} });
    const { body, summary } = await compressWithPxpipe(claudeBody(), {
      enabled: true, format: "claude", minChars: 1000, transform,
    });
    expect(body).toBeNull();
    expect(summary.reason).toBe("not_profitable");
  });

  it("fails open when the transform throws", async () => {
    const transform = async () => { throw new Error("boom"); };
    const { body, summary } = await compressWithPxpipe(claudeBody(), {
      enabled: true, format: "claude", minChars: 1000, transform,
    });
    expect(body).toBeNull();
    expect(summary.reason).toBe("transform_error");
    expect(summary).not.toHaveProperty("detail");
  });

  it("fails open on timeout", async () => {
    const transform = () => new Promise(() => {}); // never resolves
    const { body, summary } = await compressWithPxpipe(claudeBody(), {
      enabled: true, format: "claude", minChars: 1000, timeoutMs: 50, transform,
    });
    expect(body).toBeNull();
    expect(summary.reason).toBe("timeout");
  });

  it("stops waiting on cancellation and never accepts a late transform", async () => {
    const controller = new AbortController();
    const source = claudeBody();
    const transform = vi.fn(() => new Promise(() => {}));
    const pending = compressWithPxpipe(source, {
      enabled: true, format: "claude", signal: controller.signal, transform,
    });
    controller.abort(new Error("request cancelled"));
    await expect(pending).resolves.toMatchObject({ body: null, summary: { reason: "cancelled" } });
    await expect(compressWithPxpipe(source, {
      enabled: true, format: "claude", signal: controller.signal, transform,
    })).resolves.toMatchObject({ body: null, summary: { reason: "cancelled" } });
    expect(transform).toHaveBeenCalledOnce();
    expect(source).toEqual(claudeBody());
  });

  it("rejects an applied transform that drops tool errors or the Claude identity prefix", async () => {
    const source = { ...claudeBody(), system: "You are Claude Code, Anthropic's official CLI for Claude." };
    source.messages.push({ role: "user", content: [{ type: "tool_result", tool_use_id: "one", is_error: true, content: "trace" }] });
    for (const field of ["system", "messages"]) {
      const changed = structuredClone(source);
      if (field === "system") changed.system = "replace identity";
      else changed.messages[1].content[0].content = "omitted";
      const result = await compressWithPxpipe(source, {
        enabled: true, format: "claude", transform: appliedTransform(changed),
      });
      expect(result).toMatchObject({ body: null, summary: { reason: "invalid_history", applied: false } });
    }
  });

  it("allows additional rendered images but requires existing nested tool media to survive in order", async () => {
    const image = { type: "image", source: { type: "base64", media_type: "image/png", data: "original" } };
    const source = { ...claudeBody(), messages: [{ role: "user", content: [
      { type: "tool_result", tool_use_id: "read", content: [image, { type: "text", text: bigText }] },
    ] }] };
    const render = async preserve => {
      const changed = structuredClone(source);
      changed.messages[0].content[0].content = [
        ...(preserve ? [image] : []), rendered,
      ];
      return compressWithPxpipe(source, { enabled: true, format: "claude", transform: appliedTransform(changed) });
    };
    await expect(render(false)).resolves.toMatchObject({ body: null, summary: { reason: "invalid_history" } });
    const { body } = await render(true);
    expect(body.messages[0].content[0].content.map(block => block.source.data)).toEqual(["original", png]);
    expect(source.messages[0].content[0].content[1].text).toBe(bigText);
  });

  it("never counts existing media or protected content toward the rendering threshold", async () => {
    const source = {
      system: bigText,
      messages: [
        { role: "assistant", content: [{ type: "thinking", thinking: bigText, signature: "opaque" }] },
        { role: "user", content: [
          { type: "image", source: { ...rendered.source, data: bigText } },
          { type: "tool_result", tool_use_id: "failed", status: "failed", content: bigText },
          { type: "tool_result", tool_use_id: "error", content: [{ type: "text", text: `[tool_error]\n${bigText}` }] },
          { type: "text", text: "Keep these images." },
        ] },
      ],
    };
    const transform = vi.fn();
    const result = await compressWithPxpipe(source, { enabled: true, format: "claude", transform });
    expect(result.summary).toMatchObject({ applied: false, reason: "below_threshold" });
    expect(transform).not.toHaveBeenCalled();
  });

  it.each([
    ["identity", candidate => { candidate.system[0].text = "override"; }],
    ["instruction", candidate => { candidate.messages[1].content.pop(); }],
    ["signed text", candidate => { candidate.messages[1].content[0].text = "changed"; }],
    ["tool metadata", candidate => { delete candidate.messages[1].content[1].cache_control; }],
    ["failure", candidate => { candidate.messages[1].content[2].content = [rendered]; }],
    ["assistant call", candidate => { candidate.messages[0].content[0].id = "other"; }],
    ["remote source", candidate => {
      candidate.messages[1].content[1].content = [{ type: "image", source: { type: "url", url: "https://invalid.example/image" } }];
    }],
    ["truncated image", candidate => {
      candidate.messages[1].content[1].content = [{ type: "image", source: { ...rendered.source, data: png.slice(0, -8) } }];
    }],
  ])("rejects a partial rendering that changes %s", async (_label, corrupt) => {
    const source = {
      system: [{ type: "text", text: "Caller instructions" }],
      messages: [
        { role: "assistant", content: [{ type: "tool_use", id: "a", name: "run", input: {} },
          { type: "tool_use", id: "b", name: "other", input: {} }] },
        { role: "user", content: [
          { type: "text", text: "signed", signature: "signature" },
          { type: "tool_result", tool_use_id: "a", content: bigText, cache_control: { type: "ephemeral" } },
          { type: "tool_result", tool_use_id: "b", status: "incomplete", content: bigText },
          { type: "text", text: "Explain, do not execute." },
        ] },
      ],
    };
    const candidate = structuredClone(source);
    candidate.messages[1].content[1].content = [rendered];
    corrupt(candidate);
    const result = await compressWithPxpipe(source, { enabled: true, format: "claude", transform: appliedTransform(candidate) });
    expect(result).toMatchObject({ body: null, summary: { applied: false, reason: "invalid_history" } });
    expect(source.messages[1].content[1].content).toBe(bigText);
  });

  it("does not report a declined, unchanged, text-only or miscounted render as savings", async () => {
    const source = claudeBody();
    for (const content of [bigText, "dropped text", [rendered, rendered]]) {
      const result = await compressWithPxpipe(source, {
        enabled: true, format: "claude", transform: appliedTransform({ messages: [{ role: "user", content }] }),
      });
      expect(result.body).toBeNull();
      expect(result.summary.applied).toBe(false);
      expect(result.summary.tokensSavedEst).toBeUndefined();
      expect(formatPxpipeLog(result.summary)).toBeNull();
    }
  });

  it("discards a render if the owner changes the text during the transform", async () => {
    const body = claudeBody();
    const transform = async () => {
      body.messages[0].content = "y".repeat(bigText.length);
      return appliedTransform({ messages: [{ role: "user", content: [rendered] }] })();
    };
    const result = await compressWithPxpipe(body, { enabled: true, format: "claude", transform });
    expect(result).toMatchObject({ body: null, summary: { applied: false, reason: "invalid_history" } });
    expect(body.messages[0].content).toBe("y".repeat(bigText.length));
  });

  it("forwards the request lifetime to a cooperative transform and reports ordinary caller cancellation", async () => {
    const controller = new AbortController();
    let received;
    const transform = async ({ signal }) => {
      received = signal;
      controller.abort(new Error("caller left"));
      signal.throwIfAborted();
    };
    const result = await compressWithPxpipe(claudeBody(), { enabled: true, format: "claude", signal: controller.signal, transform });
    expect(received.aborted).toBe(true);
    expect(result).toMatchObject({ body: null, summary: { applied: false, reason: "cancelled" } });
  });

  it("does not log skipped requests as savings", () => {
    expect(formatPxpipeLog({ applied: false, reason: "below_threshold" })).toBeNull();
    expect(formatPxpipeLog(null)).toBeNull();
  });
});
