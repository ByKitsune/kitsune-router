import { getSettings } from "@/lib/localDb";
import { DEFAULT_HEADROOM_URL, isLoopbackHeadroomUrl } from "@/lib/headroom/detect";
import { restartHeadroomProxy, startHeadroomProxy, stopHeadroomProxy } from "@/lib/headroom/process";

// The dashboard guard admits host and CLI operators only. The process owner
// still verifies its child handle and the endpoint before signaling anything.
export async function manageHeadroom(operation) {
  try {
    const settings = await getSettings();
    const url = settings.headroomUrl || DEFAULT_HEADROOM_URL;
    if (!isLoopbackHeadroomUrl(url)) {
      return Response.json({ error: "External Headroom proxies must be managed separately", code: "EXTERNAL_PROXY" }, { status: 400 });
    }
    if (operation === "stop") {
      const { stopped } = await stopHeadroomProxy({ url });
      return stopped ? Response.json({ stopped: true }) : Response.json({ stopped: false, reason: "not_running" }, { status: 409 });
    }
    const start = operation === "restart" ? restartHeadroomProxy : startHeadroomProxy;
    const { managed, alreadyRunning } = await start({ url, codeAware: settings.headroomCodeAware === true, kompress: settings.headroomKompress !== false });
    if (operation === "restart" && !managed) {
      return Response.json({ error: "Headroom is managed outside Kitsune Router", code: "EXTERNAL_PROXY" }, { status: 409 });
    }
    return Response.json({ success: true, managed, alreadyRunning });
  } catch (error) {
    const status = ["NOT_INSTALLED", "EXTERNAL_PROXY"].includes(error.code) ? 400 : ["PROXY_BUSY", "STOP_FAILED"].includes(error.code) ? 409 : 500;
    return Response.json(status === 500 ? { error: `Failed to ${operation} Headroom` } : { error: error.message, code: error.code }, { status });
  }
}
