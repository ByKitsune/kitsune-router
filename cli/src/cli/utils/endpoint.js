const api = require("../api/client");

const COLORS = {
  reset: "\x1b[0m",
  green: "\x1b[32m"
};

/**
 * Get endpoint URL based on tunnel status
 * @param {number} port - Local server port
 * Return a usable destination separately from its safe terminal label.
 * The managed subdomain is a secret. Never use an arbitrary URL from
 * persisted state to configure a tool with a gateway key.
 */
async function getEndpoint(port) {
  const localOrigin = api.getLocalOrigin(port);
  if (!localOrigin) {
    return { label: "Unavailable", error: "Check the local server address." };
  }
  const local = `${localOrigin}/v1`;
  const result = await api.getTunnelStatus();
  if (!result.success) return { label: local, error: result.error };
  const { enabled, running, settingsEnabled, publicUrl, shortId } = result.data.tunnel;
  if (!enabled && !settingsEnabled) return { endpoint: local, label: local, tunnelEnabled: false };
  if (!enabled || !running || settingsEnabled === false ||
      typeof shortId !== "string" || !/^[a-z0-9]{1,62}$/i.test(shortId) ||
      publicUrl !== `https://r${shortId}.abc-tunnel.us`) {
    return { label: local, error: "Managed tunnel is not ready. Check its status in the dashboard." };
  }
  return { endpoint: `${publicUrl}/v1`, label: "Managed tunnel (HTTPS)", local, tunnelEnabled: true };
}

/**
 * Get endpoint with color formatting
 * @param {number} port - Local server port
 * @returns {Promise<string>} Colored endpoint string
 */
async function getEndpointColored(port) {
  const { label, tunnelEnabled } = await getEndpoint(port);
  return tunnelEnabled ? `${COLORS.green}${label}${COLORS.reset}` : label;
}

module.exports = { getEndpoint, getEndpointColored };
