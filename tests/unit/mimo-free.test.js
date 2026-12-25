import { beforeEach, describe, expect, it, vi } from "vitest";
import { getExecutor } from "../../open-sse/executors/index.js";
import { MimoFreeExecutor } from "../../open-sse/executors/mimo-free.js";
import { isRetiredMiMoChannel } from "../../open-sse/config/mimoFree.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { PROVIDER_MODELS, PROVIDER_ID_TO_ALIAS } from "../../open-sse/config/providerModels.js";
import { FREE_PROVIDERS } from "../../src/shared/constants/providers.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));
beforeEach(() => vi.clearAllMocks());

describe("retired MiMo Free service", () => {
  it.each([["mimo-free", "mimo-auto"], ["mmf", "legacy/custom-model"]])("refuses saved %s routes locally without submitting a prompt", async (provider, model) => {
    const executor = getExecutor(provider);
    expect(executor).toBeInstanceOf(MimoFreeExecutor);
    const { response, headers, transformedBody } = await executor.execute({ model,
      body: { messages: [{ role: "user", content: "private prompt" }] }, credentials: { apiKey: "synthetic" }, stream: true });
    expect(response.status).toBe(410);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await response.json()).toMatchObject({ error: { type: "invalid_request_error", code: "model_retired" } });
    expect(headers).toEqual({});
    expect(transformedBody).toBeNull();
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("prioritizes caller cancellation even on saved legacy routes", async () => {
    const reason = new Error("caller disconnected");
    await expect(getExecutor("mmf").execute({ signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("retains the old route identity without retiring any other service", () => {
    expect(PROVIDER_ID_TO_ALIAS["mimo-free"]).toBe("mmf");
    expect(PROVIDER_MODELS.mmf.map(m => m.id)).toEqual(["mimo-auto"]);
    expect(FREE_PROVIDERS["mimo-free"]).toMatchObject({ alias: "mmf", noAuth: true });
    for (const provider of ["xiaomi-mimo", "xiaomi-tokenplan", "opencode", "mimo-free-compatible"]) {
      expect(isRetiredMiMoChannel(provider)).toBe(false);
      expect(getExecutor(provider)).not.toBeInstanceOf(MimoFreeExecutor);
    }
  });
});
