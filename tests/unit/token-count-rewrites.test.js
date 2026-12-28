import { describe, expect, it } from "vitest";
import { getRewrittenUrl, unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import nextConfig from "../../next.config.mjs";

async function rewrite(path) {
  const response = await unstable_getResponseFromNextConfig({ url: `https://router.invalid${path}`, nextConfig });
  const url = getRewrittenUrl(response);
  return url ? new URL(url).pathname : null;
}

describe("count-only paths never become generation", () => {
  it.each(["/v1", "/v1/v1"])("retains the tokenizer operation under %s", async prefix => {
    expect(await rewrite(`${prefix}/responses/input_tokens`)).toBe("/api/v1/responses/input_tokens");
    expect(await rewrite(`${prefix}/messages/count_tokens?beta=true`)).toBe("/api/v1/messages/count_tokens");
  });

  it.each(["/responses/input_tokens", "/codex/responses/input_tokens", "/codex/input_tokens", "/codex/v1/responses/input_tokens",
    "/codex/v1/messages/count_tokens", "/codex/responses/another_operation"])('does not dispatch unsupported "%s"', async path => {
    expect(await rewrite(path)).toBeNull();
  });

  it.each(["/responses", "/codex", "/codex/responses", "/codex/v1/responses"])('retains the generation alias "%s"', async path => {
    expect(await rewrite(path)).toBe("/api/v1/responses");
  });
});
