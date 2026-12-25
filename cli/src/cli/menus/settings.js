const api = require("../api/client");
const { confirm, pause } = require("../utils/input");
const { showStatus } = require("../utils/display");
const { showMenuWithBack } = require("../utils/menuHelper");
const { getEndpoint } = require("../utils/endpoint");
const { endpointLabel } = require("../utils/format");

// ANSI colors
const COLORS = {
  reset: "\x1b[0m",
  green: "\x1b[32m",
  red: "\x1b[31m",
  yellow: "\x1b[33m",
  dim: "\x1b[2m",
  cyan: "\x1b[36m"
};

/**
 * Show settings menu (tunnel + RTK + reset password)
 * @param {number} port - Local server port
 * @param {Array<string>} breadcrumb - Breadcrumb path
 */
async function showSettingsMenu(port, breadcrumb = []) {
  await showMenuWithBack({
    title: "⚙️  Settings",
    breadcrumb,
    headerContent: async (data) => {
      const lines = [];

      const { endpoint } = data;
      lines.push(`  Endpoint: ${endpoint.label}`);
      const tunnelStatus = endpoint.error ? `${COLORS.red}Unavailable: ${endpoint.error}`
        : endpoint.tunnelEnabled ? `${COLORS.green}ON` : `${COLORS.red}OFF`;
      lines.push(`  Tunnel:   ${tunnelStatus}${COLORS.reset}`);

      // RTK section
      const rtkOn = data?.settings?.rtkEnabled !== false;
      lines.push(`  RTK:      ${rtkOn ? `${COLORS.green}ON${COLORS.reset}` : `${COLORS.red}OFF${COLORS.reset}`} ${COLORS.dim}(Token Saver)${COLORS.reset}`);
      const headroomOn = data?.settings?.headroomEnabled === true;
      lines.push(`  Headroom: ${headroomOn ? `${COLORS.green}ON${COLORS.reset}` : `${COLORS.red}OFF${COLORS.reset}`} ${COLORS.dim}(${endpointLabel(data.settings.headroomUrl || "http://localhost:8787")})${COLORS.reset}`);

      // Auth mode section
      const authMode = ["password", "both", "sso", "oidc", "saml"].includes(data.settings.authMode)
        ? data.settings.authMode : "unknown";
      const authColor = authMode === "password" ? COLORS.green : COLORS.yellow;
      lines.push(`  Auth:     ${authColor}${authMode.toUpperCase()}${COLORS.reset} ${COLORS.dim}(login mode)${COLORS.reset}`);

      return lines.join("\n");
    },
    refresh: async () => {
      const [endpoint, result] = await Promise.all([getEndpoint(port), api.getSettings()]);
      if (!result.success) {
        showStatus(`Cannot load settings: ${result.error}`, "error");
        await pause();
        return null;
      }
      return { endpoint, settings: result.data };
    },
    items: [
      {
        label: "Tunnel ON",
        action: async () => { await enableTunnel(); return true; }
      },
      {
        label: "Tunnel OFF",
        action: async () => { await disableTunnel(); return true; }
      },
      {
        label: (d) => {
          const on = d?.settings?.rtkEnabled !== false;
          return `Token Saver (RTK): ${on ? "ON" : "OFF"} → toggle`;
        },
        action: async (d) => { await toggleRtk(d?.settings?.rtkEnabled !== false); return true; }
      },
      {
        label: (d) => {
          const on = d?.settings?.headroomEnabled === true;
          return `Token Saver (Headroom): ${on ? "ON" : "OFF"} → toggle`;
        },
        action: async (d) => { await toggleHeadroom(d?.settings?.headroomEnabled === true); return true; }
      },
      {
        label: "🔑 Reset Dashboard Password",
        action: async () => { await resetPassword(); return true; }
      },
      {
        label: "Change sign-in mode (dashboard)",
        action: async () => {
          showStatus("Sign in and open /dashboard/profile → Single Sign-On (SSO) to change the sign-in mode.", "info");
          await pause();
          return true;
        }
      }
    ]
  });
}

/**
 * Enable tunnel via API
 */
async function enableTunnel() {
  showStatus("Creating tunnel...", "info");
  const result = await api.enableTunnel();

  if (result.success) {
    showStatus(result.data.alreadyRunning ? "Tunnel already running." : "Tunnel enabled.", "success");
  } else {
    showStatus(`Failed: ${result.error}`, "error");
  }

  await pause();
}

/**
 * Disable tunnel via API
 */
async function disableTunnel() {
  const result = await api.disableTunnel();

  if (result.success) {
    showStatus("Tunnel disabled", "success");
  } else {
    showStatus(`Failed: ${result.error}`, "error");
  }

  await pause();
}

/**
 * Toggle RTK (Token Saver) via API
 * @param {boolean} currentlyOn
 */
async function toggleRtk(currentlyOn) {
  const next = !currentlyOn;
  const result = await api.updateSettings({ rtkEnabled: next });
  if (result.success) {
    showStatus(`Token Saver ${next ? "enabled" : "disabled"}`, "success");
  } else {
    showStatus(`Failed: ${result.error}`, "error");
  }
  await pause();
}

async function toggleHeadroom(currentlyOn) {
  const next = !currentlyOn;
  const result = await api.updateSettings({ headroomEnabled: next });
  if (result.success) {
    showStatus(`Headroom ${next ? "enabled" : "disabled"}`, "success");
  } else {
    showStatus(`Failed: ${result.error}`, "error");
  }
  await pause();
}

async function resetPassword() {
  const ok = await confirm("Reset the dashboard password to the installation's initial value and sign out existing sessions?");
  if (!ok) {
    showStatus("Cancelled", "info");
    await pause();
    return;
  }

  const result = await api.resetPassword();
  if (result.success) {
    showStatus("Password reset. Use the installation's initial password to sign in.", "success");
  } else {
    showStatus(`Failed to reset password: ${result.error}`, "error");
  }
  await pause();
}

module.exports = { showSettingsMenu };
