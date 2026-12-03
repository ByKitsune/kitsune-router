import { setTimeout as delay } from "node:timers/promises";
import { NextResponse } from "next/server";
import { createProxyPool } from "@/models";
import { createDeploymentClient, DeploymentError, deploymentFailure, deploymentId } from "@/lib/network/deploymentControl";
import { getRelayProjectName, managedRelaySource, prepareManagedRelay, publicProxyPool } from "@/lib/network/managedRelayDeployment";

const DENO_V2_API = "https://api.deno.com/v2";
const DENO_TIMEOUT_MS = 60_000;
const CHECK_APP = "Check the app in Deno Deploy before starting another deployment.";

export async function POST(request) {
  const signal = AbortSignal.any([request.signal, AbortSignal.timeout(DENO_TIMEOUT_MS)]);
  try {
    const body = await request.json().catch(() => null);
    const denoToken = typeof body?.denoToken === "string" ? body.denoToken.trim() : "";
    const orgDomain = typeof body?.orgDomain === "string" ? body.orgDomain.trim() : "";
    const projectName = getRelayProjectName(body?.projectName);

    if (!orgDomain) return NextResponse.json({ error: "Organization domain is required" }, { status: 400 });
    if (!denoToken) return NextResponse.json({ error: "Deno Deploy API token is required" }, { status: 400 });
    if (!projectName || projectName.length < 3 || projectName.length > 32 || projectName.slice(2, 4) === "--") {
      return NextResponse.json({ error: "Invalid Deno app slug. Use 3–32 lowercase letters, digits or hyphens, without hyphens in both positions 3 and 4." }, { status: 400 });
    }
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.deno\.net$/.test(orgDomain)) {
      return NextResponse.json({ error: "Invalid Deno organization domain" }, { status: 400 });
    }

    const relay = prepareManagedRelay(body.allowedOrigins, body.originMode);
    if (relay.error) return NextResponse.json({ error: relay.error }, { status: 400 });

    const api = createDeploymentClient(DENO_V2_API, denoToken, signal);
    let app;
    try {
      app = await api("/apps", "Failed to create app in Deno Deploy.", "POST", {
        slug: projectName,
        labels: { "custom.kind": "kitsunerouter-relay" },
        config: { runtime: { type: "dynamic", entrypoint: "main.ts" } },
      });
    } catch (error) {
      if (error.status === 409) {
        return NextResponse.json({ error: `App "${projectName}" already exists. Check it in Deno Deploy.` }, { status: 409 });
      }
      throw error;
    }
    const appId = deploymentId(app?.id);
    if (!appId) return NextResponse.json({ error: `Deno returned an invalid app ID. ${CHECK_APP}` }, { status: 502 });

    const appPath = `/apps/${appId}`;
    async function removeFailedApp() {
      try {
        await api(appPath, "Failed to clean up Deno app.", "DELETE");
        return "The newly created app was removed.";
      } catch {
        return `App cleanup could not be confirmed. ${CHECK_APP}`;
      }
    }
    let revision;
    try {
      revision = await api(`${appPath}/deploy`, `Deno could not confirm revision creation. ${CHECK_APP}`, "POST", {
        assets: {
          "deno.json": {
            kind: "file", encoding: "utf-8",
            content: JSON.stringify({ unstable: ["no-legacy-abort"] }),
          },
          "main.ts": { kind: "file", content: managedRelaySource("deno", relay), encoding: "utf-8" },
        },
      });
    } catch (error) {
      if (error instanceof DeploymentError && [400, 422].includes(error.status)) {
        return NextResponse.json({ error: `Deno rejected the revision. ${await removeFailedApp()}` }, { status: error.status });
      }
      throw error;
    }
    const revisionId = deploymentId(revision?.id);
    if (!revisionId) return NextResponse.json({ error: `Deno returned an invalid revision ID. ${CHECK_APP}` }, { status: 502 });

    while (revision?.status === "queued" || revision?.status === "building") {
      await delay(2000, undefined, { signal });
      revision = await api(`/revisions/${revisionId}`, `Could not read Deno revision status. ${CHECK_APP}`);
    }
    if (revision?.status === "failed" || revision?.status === "skipped") {
      // Only remove this request's new app after Deno confirms a terminal failure.
      return NextResponse.json({ error: `Deno revision ${revision.status}. ${await removeFailedApp()}` }, { status: 502 });
    }

    const hostname = `${projectName}.${orgDomain}`;
    const hasProductionHost = Array.isArray(revision?.timelines) && revision.timelines.some(
      (timeline) => timeline?.name === "Production" && Array.isArray(timeline.hostnames) && timeline.hostnames.includes(hostname)
    );
    if (revision?.status !== "succeeded" || !hasProductionHost) {
      return NextResponse.json({ error: `Deno has not confirmed the relay hostname for this revision. Verify the organization domain. ${CHECK_APP}` }, { status: 502 });
    }

    const deployUrl = `https://${hostname}`;
    const proxyPool = await createProxyPool({
      name: projectName,
      proxyUrl: deployUrl,
      relayToken: relay.token,
      allowedOrigins: relay.allowedOrigins,
      originMode: relay.originMode,
      type: "deno",
      noProxy: "",
      isActive: true,
      strictProxy: false,
    });
    return NextResponse.json({ proxyPool: publicProxyPool(proxyPool), deployUrl }, { status: 201 });
  } catch (error) {
    return deploymentFailure(error, signal, CHECK_APP);
  }
}
