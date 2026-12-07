import crypto from "node:crypto";
import { DATA_DIR } from "@/lib/dataDir.mjs";
import installationIdentity from "../../../cli/hooks/installationIdentity.js";

const { CLI_AUTH_SALT, createInstallationIdentity } = installationIdentity;
const identity = createInstallationIdentity(DATA_DIR);

export async function getConsistentMachineId(salt = null) {
  const saltValue = salt || process.env.MACHINE_ID_SALT || "endpoint-proxy-salt";
  if (saltValue === CLI_AUTH_SALT) return identity.getCliToken();
  return crypto.createHash("sha256").update(identity.getRawMachineId() + saltValue).digest("hex").substring(0, 16);
}

export async function getRawMachineId() {
  return identity.getRawMachineId();
}

export function isBrowser() {
  return typeof window !== "undefined";
}
