import os from "node:os";
import path from "node:path";
import { normalizeProviderNodeBaseUrl, normalizeV1BaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import { CliConfigError, configDirectory, isRecord, readSettingsRequest } from "./configFiles.js";
import { defaultGatewayKey, selectedKey, usableKey } from "./gatewayKey.js";
import { isTrustedGatewayEndpoint } from "./trustedGatewayEndpoint.js";

export function vsCodeUserFile(name) {
  const home = os.homedir();
  const root = os.platform() === "win32" ? configDirectory("APPDATA", home)
    : os.platform() === "darwin" ? path.join(home, "Library", "Application Support")
      : configDirectory("XDG_CONFIG_HOME", path.join(home, ".config"));
  return path.join(root, "Code", "User", name);
}

const nonLiteral = /[\p{Cc}\p{Zl}\p{Zp}]|\$\{|\{(?:file|env):/iu;

export function validEditorModel(id) {
  return typeof id === "string" && id.trim().length > 0 && !nonLiteral.test(id) && !id.includes("://");
}

// Compare the URL actually stored by the client. Appending /v1 to an old
// arbitrary URL before comparing it could rebind a credential to another path.
export function savedEditorUrl(value) {
  return typeof value === "string" && !nonLiteral.test(value) ? normalizeProviderNodeBaseUrl(value) : null;
}

export async function readEditorSelection(request, multiple = false) {
  const body = await readSettingsRequest(request);
  const endpoint = normalizeV1BaseUrl(body.baseUrl);
  if (!endpoint || nonLiteral.test(body.baseUrl)) throw new CliConfigError(PROVIDER_NODE_URL_ERROR, 400);
  const ids = multiple ? body.models : [body.model];
  if (!Array.isArray(ids) || !ids.length || !ids.every(validEditorModel)) {
    throw new CliConfigError("Select a valid model for this gateway.", 400);
  }
  const models = ids.map(id => id.trim());
  if (new Set(models).size !== models.length) throw new CliConfigError("Select each model only once.", 400);
  const key = selectedKey(body.apiKey);
  const preserve = body.preserveCredential ?? false;
  if (typeof preserve !== "boolean" || (preserve && key)) {
    throw new CliConfigError("Either keep the saved API key or select a new one.", 400);
  }
  return { endpoint, key, preserve, models, syncExtension: body.syncExtension };
}

// Key references and custom auth mechanisms are not missing credentials.
// Never silently replace them with a dashboard key.
export function checkEditorAuth(apiKey, headers) {
  if (headers != null && (!isRecord(headers) ||
    Object.keys(headers).some(name => /^(?:authorization|proxy-authorization|cookie|(?:x-)?api-key)$/i.test(name)))) {
    throw new CliConfigError("This profile uses custom authentication headers. Resolve them before editing its API key.", 409);
  }
  try {
    selectedKey(apiKey);
  } catch (error) {
    if (!(error instanceof CliConfigError)) throw error;
    throw new CliConfigError("This profile uses an unsupported credential. Select a separate profile before editing.", 409);
  }
}

// Mark explicit custom destinations in generic client slots. The marker can
// identify a setting for Reset, never authorize a dashboard key lookup.
export function ownedEditorEndpoint(settings, endpoint) {
  if (settings?.kitsuneRouterEndpoint !== undefined) {
    if (endpoint && settings.kitsuneRouterEndpoint === endpoint) return true;
    throw new CliConfigError("The saved gateway and current endpoint no longer match. Check this client profile before editing.", 409);
  }
  if (!endpoint) return false;
  return endpoint.endsWith("/v1") && isTrustedGatewayEndpoint(endpoint);
}

export async function editorCredential(selection, currentUrl, apiKey, allowDefault = false) {
  const same = currentUrl === selection.endpoint;
  if (selection.preserve && !(same && usableKey(apiKey))) {
    throw new CliConfigError("The saved key is unavailable for this endpoint. Reload settings and select a key.", 409);
  }
  if (selection.key) return selection.key;
  if (same && usableKey(apiKey)) return apiKey;
  if (allowDefault && (!currentUrl || same)) return defaultGatewayKey(selection.endpoint);
  throw new CliConfigError("Select an active API key for this gateway endpoint.", 400);
}
