import { resolveDevinBin, resolveWorkspaceCwd } from "open-sse/services/devinClient.js";

// Listing tools must not execute a host program or expose filesystem paths.
// Neither a discoverable binary nor a workspace proves agent authorization.
export async function GET() {
  const installed = !!resolveDevinBin();
  let workspaceConfigured = false;
  if (installed) {
    try { workspaceConfigured = !!resolveWorkspaceCwd(); }
    catch { /* An unconfigured or unavailable workspace is not an installation failure. */ }
  }
  const message = !installed ? "Devin CLI was not found."
    : !workspaceConfigured ? "Set KITSUNE_ROUTER_DEVIN_WORKSPACE to an approved absolute directory on the gateway host."
      : "Devin CLI and a workspace were detected. Check authentication and permissions locally.";
  return Response.json({ installed, workspaceConfigured, message, installUrl: "https://cli.devin.ai" },
    { headers: { "Cache-Control": "private, no-store" } });
}
