import { dirname } from "node:path";
import { APP_CONFIG, NPM_PACKAGE_NAME } from "@/shared/constants/config.js";
import { fetchPublic } from "@/shared/utils/ssrfGuard.js";
import { discardProbe, probeSignal, readProbeJson, waitForProbe } from "@/lib/network/probeResponse.js";
import { installedVersion, packageVersion } from "../../../../cli/src/cli/utils/releaseVersion.js";

const VERSION_CACHE_TTL_MS = 3600000;
const versionCache = (global.__npmVersionCache ??= { value: null, fetchedAt: 0 });

// Only a validated registry release can be cached. The installed version is
// read separately on every request, even while the registry result is fresh.
async function getLatestVersionCached(caller) {
  if (versionCache.value && Date.now() - versionCache.fetchedAt < VERSION_CACHE_TTL_MS) {
    return versionCache.value;
  }
  const signal = probeSignal(caller, 4000);
  try {
    const url = `https://registry.npmjs.org/${NPM_PACKAGE_NAME}/latest`;
    const response = await waitForProbe(() => fetchPublic(url, { signal }, { maxRedirects: 0 }), signal);
    if (response.status !== 200) {
      discardProbe(response);
      return null;
    }
    const latest = packageVersion(await readProbeJson(response, signal, 1024 * 1024), NPM_PACKAGE_NAME);
    signal.throwIfAborted();
    if (latest) {
      versionCache.value = latest;
      versionCache.fetchedAt = Date.now();
    }
    return latest;
  } catch {
    // An optional update check must not make local version reporting fail.
    return null;
  }
}

export async function GET(request) {
  const type = process.env.KITSUNE_ROUTER_INSTALL_TYPE;
  // Only the packaged launcher runs with its own app/ as the working directory.
  const installed = type === "cli" ? installedVersion(dirname(process.cwd()), NPM_PACKAGE_NAME) : APP_CONFIG.version;
  const currentVersion = installed || APP_CONFIG.version;
  // The npm dist-tag says nothing about image availability. Do not offer a
  // global package install (or its shutdown action) to a container operator.
  const check = installed && type !== "docker" && process.env.KITSUNE_ROUTER_DISABLE_UPDATE_CHECK !== "1";
  const latestVersion = check ? await getLatestVersionCached(request?.signal) : null;
  const hasUpdate = latestVersion !== null && globalThis.Bun.semver.order(latestVersion, currentVersion) > 0;
  return Response.json({ currentVersion, latestVersion, hasUpdate }, { headers: { "Cache-Control": "no-store" } });
}
