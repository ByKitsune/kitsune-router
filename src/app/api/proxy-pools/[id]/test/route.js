import { NextResponse } from "next/server";
import { getProxyPoolById, updateProxyPool } from "@/models";
import { testProxyUrl } from "@/lib/network/proxyTest";
import { fetch as undiciFetch } from "undici/index.js";
import { MANAGED_RELAY, unwrapManagedRelay, withManagedRelayToken } from "open-sse/config/managedRelay.js";

async function testRelay(pool, signal) {
  const controller = new AbortController();
  const startedAt = performance.now();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const relay = pool.relayToken
      ? unwrapManagedRelay(withManagedRelayToken(pool.proxyUrl, pool.relayToken, pool))
      : { url: pool.proxyUrl, token: null };
    const res = await undiciFetch(relay.url, {
      method: "GET",
      headers: relay.token ? {
        [MANAGED_RELAY.authHeader]: relay.token,
        [MANAGED_RELAY.healthHeader]: "1",
      } : {
        [MANAGED_RELAY.targetHeader]: "https://httpbin.org",
        [MANAGED_RELAY.pathHeader]: "/get",
      },
      redirect: "error",
      signal: AbortSignal.any([controller.signal, signal]),
    });
    await res.body?.cancel();
    return {
      ok: relay.token ? res.status === 204 : res.ok,
      status: res.status,
      statusText: res.statusText,
      elapsedMs: Math.round(performance.now() - startedAt),
    };
  } catch {
    return {
      ok: false,
      status: controller.signal.aborted ? 504 : 502,
      error: controller.signal.aborted ? "Relay test timed out" : "Relay test failed",
      elapsedMs: Math.round(performance.now() - startedAt),
    };
  } finally {
    clearTimeout(timer);
  }
}

// POST /api/proxy-pools/[id]/test - Test proxy pool entry
export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const proxyPool = await getProxyPoolById(id);

    if (!proxyPool) {
      return NextResponse.json({ error: "Proxy pool not found" }, { status: 404 });
    }

    const result = proxyPool.type === "vercel" || proxyPool.type === "cloudflare" || proxyPool.type === "deno"
      ? await testRelay(proxyPool, request.signal)
      : await testProxyUrl({ proxyUrl: proxyPool.proxyUrl, signal: request.signal });
    if (request.signal.aborted) return new NextResponse(null, { status: 499 });
    const now = new Date().toISOString();

    const saved = await updateProxyPool(id, {
      testStatus: result.ok ? "active" : "error",
      lastTestedAt: now,
      lastError: result.ok ? null : (result.error || `Proxy test failed with status ${result.status}`),
      lastTestElapsedMs: result.elapsedMs ?? null,
    }, proxyPool);
    if (!saved) {
      return NextResponse.json({ error: "Proxy or health result changed during the check. Run it again." }, { status: 409 });
    }

    return NextResponse.json({
      ok: result.ok,
      status: result.status,
      statusText: result.statusText || null,
      error: result.error || null,
      elapsedMs: result.elapsedMs ?? null,
      testedAt: now,
    });
  } catch (error) {
    console.log("Error testing proxy pool:", error);
    return NextResponse.json({ error: "Failed to test proxy pool" }, { status: 500 });
  }
}
