import { NextResponse } from "next/server";
import { FormData as MultipartFormData, Request as MultipartRequest } from "undici/index.js";
import { createProxyPool } from "@/models";
import { getRelayProjectName, managedRelaySource, prepareManagedRelay, publicProxyPool } from "@/lib/network/managedRelayDeployment";
import { readJsonResponse } from "@/shared/utils/readJsonResponse.js";

const CLOUDFLARE_DEPLOY_TIMEOUT_MS = 30_000;
const MAX_CLOUDFLARE_RESPONSE_BYTES = 64 * 1024;

// POST /api/proxy-pools/cloudflare-deploy
export async function POST(request) {
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Invalid Cloudflare deployment request" }, { status: 400 });
    }
    const accountId = typeof body.accountId === "string" ? body.accountId.trim() : "";
    const apiToken = typeof body.apiToken === "string" ? body.apiToken.trim() : "";
    const projectName = getRelayProjectName(body.projectName);

    if (!accountId || !apiToken) {
      return NextResponse.json({ error: "Cloudflare Account ID and API Token are required" }, { status: 400 });
    }
    if (!/^[0-9a-f]{32}$/i.test(accountId)) {
      return NextResponse.json({ error: "Invalid Cloudflare Account ID" }, { status: 400 });
    }
    if (!projectName) return NextResponse.json({ error: "Invalid relay project name" }, { status: 400 });

    const relay = prepareManagedRelay(body.allowedOrigins, body.originMode);
    if (relay.error) return NextResponse.json({ error: relay.error }, { status: 400 });

    const workerScriptUrl = `https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${projectName}`;
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(CLOUDFLARE_DEPLOY_TIMEOUT_MS)]);
    const authorizedFetch = (url, init = {}) => fetch(url, {
      ...init, signal, redirect: "error",
      headers: { ...init.headers, Authorization: `Bearer ${apiToken}` },
    });

    // A workers.dev account subdomain is required for the pool URL. Verify it
    // before creating a Worker so an account setup error leaves no deployment.
    const subdomainRes = await authorizedFetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/subdomain`, { cache: "no-store" });
    if (!subdomainRes.ok) {
      await subdomainRes.body?.cancel().catch(() => {});
      return NextResponse.json({
        error: "Could not read the account's workers.dev subdomain. Check the account, API token permissions and workers.dev setup in Cloudflare.",
      }, { status: subdomainRes.status });
    }
    const subdomainData = await readJsonResponse(subdomainRes, MAX_CLOUDFLARE_RESPONSE_BYTES);
    const subdomain = subdomainData?.result?.subdomain;
    if (typeof subdomain !== "string" || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(subdomain)) {
      return NextResponse.json({ error: "Configure a workers.dev subdomain in Cloudflare before deploying this relay." }, { status: 400 });
    }
    const deployUrl = `https://${projectName}.${subdomain}.workers.dev`;

    // Serialize with matching multipart primitives before using the configured
    // transport, which may be native fetch, Next's wrapper, or Undici.
    const formData = new MultipartFormData();
    formData.append("index.js", new Blob([managedRelaySource("cloudflare", relay)], { type: "application/javascript+module" }), "index.js");
    formData.append("metadata", new Blob([JSON.stringify({
      main_module: "index.js",
      compatibility_date: "2026-11-17",
      observability: { enabled: true }
    })], { type: "application/json" }), "metadata.json");

    const upload = new MultipartRequest(workerScriptUrl, { method: "PUT", body: formData });
    const uploadRes = await authorizedFetch(workerScriptUrl, {
      method: "PUT",
      headers: { "Content-Type": upload.headers.get("content-type") },
      body: await upload.arrayBuffer(),
    });

    await uploadRes.body?.cancel().catch(() => {});
    if (!uploadRes.ok) {
      return NextResponse.json(
        { error: "Failed to upload Worker to Cloudflare" },
        { status: uploadRes.status }
      );
    }

    const enableSubdomainRes = await authorizedFetch(`${workerScriptUrl}/subdomain`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });

    await enableSubdomainRes.body?.cancel().catch(() => {});
    if (!enableSubdomainRes.ok) {
      return NextResponse.json(
        { error: "Worker uploaded but Cloudflare could not enable its workers.dev subdomain" },
        { status: enableSubdomainRes.status }
      );
    }

    // Create proxy pool entry with type cloudflare
    const proxyPool = await createProxyPool({
      name: projectName,
      proxyUrl: deployUrl,
      relayToken: relay.token,
      allowedOrigins: relay.allowedOrigins,
      originMode: relay.originMode,
      type: "cloudflare",
      noProxy: "",
      isActive: true,
      strictProxy: false,
    });

    return NextResponse.json({ proxyPool: publicProxyPool(proxyPool), deployUrl }, { status: 201 });
  } catch (error) {
    return NextResponse.json({ error: "Failed to deploy Cloudflare relay" },
      { status: error.name === "TimeoutError" ? 504 : 502 });
  }
}
