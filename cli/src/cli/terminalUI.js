const api = require("./api/client");
const { getEndpoint } = require("./utils/endpoint");
const { maskKey } = require("./utils/format");
const { showMenuWithBack } = require("./utils/menuHelper");
const { showProvidersMenu } = require("./menus/providers");
const { showApiKeysMenu } = require("./menus/apiKeys");
const { showCombosMenu } = require("./menus/combos");
const { showSettingsMenu } = require("./menus/settings");
const { showCliToolsMenu } = require("./menus/cliTools");

const COLORS = {
  reset: "\x1b[0m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  dim: "\x1b[2m",
  cyan: "\x1b[36m"
};

// Fetch once per menu render, in parallel. Do not cache keys or display the
// preceding installation's status after a port change or an auth failure.
async function getHeader(port) {
  const [keys, endpoint] = await Promise.all([api.getApiKeys(), getEndpoint(port)]);
  const tunnel = endpoint.error ? `${COLORS.red}Unavailable: ${endpoint.error}`
    : endpoint.tunnelEnabled ? `${COLORS.green}ON` : `${COLORS.dim}OFF`;
  const labels = keys.success ? keys.data.keys.map(record => maskKey(record.key)) : [];
  const keyStatus = !keys.success ? `${COLORS.red}Unavailable: ${keys.error}`
    : labels.length ? `${COLORS.cyan}${labels.join("\n          ")}` : `${COLORS.dim}No API keys yet`;
  return `Endpoint: ${endpoint.label}\nTunnel:   ${tunnel}${COLORS.reset}\nKey:      ${keyStatus}${COLORS.reset}`;
}

/**
 * Start Terminal UI
 * @param {number} port - Server port number
 */
async function startTerminalUI(port) {
  // Configure API client
  api.configure({ port });

  const basePath = ["Kitsune Router"];

  // Main menu
  await showMenuWithBack({
    title: "📡 Kitsune Router Terminal UI",
    breadcrumb: basePath,
    headerContent: () => getHeader(port),
    items: [
      {
        label: "Providers",
        action: async () => {
          await showProvidersMenu([...basePath, "Providers"]);
          return true; // Continue
        }
      },
      {
        label: "API Keys",
        action: async () => {
          await showApiKeysMenu(port, [...basePath, "API Keys"]);
          return true;
        }
      },
      {
        label: "Combos",
        action: async () => {
          await showCombosMenu([...basePath, "Combos"]);
          return true;
        }
      },
      {
        label: "CLI Tools",
        action: async () => {
          await showCliToolsMenu(port, [...basePath, "CLI Tools"]);
          return true;
        }
      },
      {
        label: "Settings",
        action: async () => {
          await showSettingsMenu(port, [...basePath, "Settings"]);
          return true;
        }
      }
    ],
    backLabel: "← Back to Interface Menu"
  });
}

module.exports = { startTerminalUI };
