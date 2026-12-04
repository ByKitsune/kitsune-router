import { setTimeout as delay } from "node:timers/promises";
import { fetch as directFetch } from "undici/index.js";
import { MANAGED_RELAY, getManagedRelayBearer } from "open-sse/config/managedRelay.js";
import { NextResponse } from "next/server";
import { createProxyPool } from "@/models";
import { createDeploymentClient, DeploymentError, deploymentFailure, deploymentId } from "@/lib/network/deploymentControl";
import { getRelayProjectName, managedRelaySource, prepareManagedRelay, publicProxyPool } from "@/lib/network/managedRelayDeployment";

const VERCEL_API = "https://api.vercel.com";

const VERCEL_TIMEOUT_MS = 120_000;
const CHECK_DEPLOYMENT = "Check the project in Vercel before starting another deployment.";

const VERCEL_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.vercel\.app$/;

function isVercelHost(value) {
  return typeof value === "string" && VERCEL_HOST.test(value);
}

async function confirmedAlias(api, deployment, id, projectName) {
  if (deployment.aliasAssigned !== true || (deployment.readySubstate && deployment.readySubstate !== "PROMOTED")) return null;
  const aliases = Array.isArray(deployment.alias) ? deployment.alias.filter(isVercelHost) : [];
  const projectAlias = `${projectName}.vercel.app`;
  const candidate = aliases.includes(projectAlias) ? projectAlias : aliases[0];
  if (!candidate) return null;

  // The deployment lists aliases assigned at creation; the alias endpoint
  // identifies the deployment it actually routes to now.
  try {
    const binding = await api(`/v4/aliases/${candidate}`, "Could not confirm the Vercel production alias.");
    return binding?.alias === candidate && binding.deploymentId === id ? candidate : null;
  } catch (error) {
    if (error instanceof DeploymentError && [403, 404, 410].includes(error.status)) return null;
    throw error;
  }
}

async function relayResponds(hostname, token, signal) {
  const response = await directFetch(`https://${hostname}`, {
    method: "GET", redirect: "manual", cache: "no-store",
    signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    headers: { [MANAGED_RELAY.authHeader]: token, [MANAGED_RELAY.healthHeader]: "1" },
  }).catch(() => null);
  signal.throwIfAborted();
  await response?.body?.cancel().catch(() => {});
  return response?.status === 204;
}

// POST /api/proxy-pools/vercel-deploy
export async function POST(request) {
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(VERCEL_TIMEOUT_MS)]);
  try {
    const body = await request.json().catch(() => null);
    const vercelToken = typeof body?.vercelToken === "string" ? body.vercelToken.trim() : "";
    const projectName = getRelayProjectName(body?.projectName);

    if (!vercelToken) {
      return NextResponse.json({ error: "Vercel API token is required" }, { status: 400 });
    }
    if (!projectName) return NextResponse.json({ error: "Invalid relay project name" }, { status: 400 });

    const relay = prepareManagedRelay(body.allowedOrigins, body.originMode);
    if (relay.error) return NextResponse.json({ error: relay.error }, { status: 400 });

    const api = createDeploymentClient(VERCEL_API, vercelToken, signal);
    const deployment = await api("/v13/deployments", `Could not create Vercel deployment. ${CHECK_DEPLOYMENT}`, "POST", {
      name: projectName,
      files: [
        {
          file: "api/relay.js",
          data: managedRelaySource("vercel", relay),
        },
        {
          file: "package.json",
          data: JSON.stringify({ name: projectName, version: "1.0.0" }),
        },
        {
          file: "vercel.json",
          data: JSON.stringify({
            rewrites: [{ source: "/(.*)", destination: "/api/relay" }],
          }),
        },
      ],
      projectSettings: {
        framework: null,
      },
      target: "production",
    });

    const id = deploymentId(deployment?.id || deployment?.uid);
    if (!id) return NextResponse.json({ error: `Vercel returned an invalid deployment ID. ${CHECK_DEPLOYMENT}` }, { status: 502 });

    const checkedHosts = new Set();
    let deployUrl;
    let promotionChecks = 0;
    while (!deployUrl) {
      const ready = await api(`/v13/deployments/${id}`, `Could not read Vercel deployment status. ${CHECK_DEPLOYMENT}`);
      if (ready?.readyState === "READY") {
        if (ready.id !== id || !isVercelHost(ready.url)) {
          return NextResponse.json({ error: "Vercel returned an invalid deployment ID or relay URL" }, { status: 502 });
        }
        const alias = await confirmedAlias(api, ready, id, projectName);
        for (const host of [alias, ready.url]) {
          if (!host || checkedHosts.has(host)) continue;
          checkedHosts.add(host);
          if (await relayResponds(host, getManagedRelayBearer(relay.token, relay.originMode), signal)) {
            deployUrl = `https://${host}`;
            break;
          }
        }
        if (deployUrl) break;
        // The build can be READY before Vercel has promoted the production
        // alias. A protected generated URL may never be usable by this relay.
        if (ready.readySubstate === "PROMOTED" || promotionChecks >= 3) {
          return NextResponse.json({ error: "The deployed Vercel relay did not pass its health check. Check production promotion, Deployment Protection and the function logs in Vercel." }, { status: 502 });
        }
        promotionChecks++;
      } else if (["BLOCKED", "ERROR", "CANCELED"].includes(ready?.readyState)) {
        return NextResponse.json({ error: `Vercel deployment is ${ready.readyState}. Check the deployment logs in Vercel.` }, { status: 502 });
      } else if (!["QUEUED", "INITIALIZING", "BUILDING"].includes(ready?.readyState)) {
        return NextResponse.json({ error: `Vercel returned an unknown deployment state. ${CHECK_DEPLOYMENT}` }, { status: 502 });
      }
      await delay(3000, undefined, { signal });
    }

    // Create proxy pool entry with type vercel
    const proxyPool = await createProxyPool({
      name: projectName,
      proxyUrl: deployUrl,
      relayToken: relay.token,
      allowedOrigins: relay.allowedOrigins,
      originMode: relay.originMode,
      type: "vercel",
      noProxy: "",
      isActive: true,
      strictProxy: false,
    });

    return NextResponse.json({ proxyPool: publicProxyPool(proxyPool), deployUrl }, { status: 201 });
  } catch (error) {
    return deploymentFailure(error, signal, CHECK_DEPLOYMENT);
  }
}
