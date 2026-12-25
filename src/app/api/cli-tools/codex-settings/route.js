import { NextResponse } from "next/server";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { isDeepStrictEqual } from "node:util";
import { parseTOML, stringifyTOML } from "confbox";
import { normalizeProviderNodeBaseUrl, normalizeV1BaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import { CliConfigError, configDirectory, configError, hasCliBinary, isRecord, readConfigFile, readSettingsRequest, serializeConfig, writeConfigFiles } from "@/lib/cliTools/configFiles.js";
import { defaultGatewayKey, selectedKey, usableKey } from "@/lib/cliTools/gatewayKey.js";

export const dynamic = "force-dynamic";

async function getCodexConfigPath() {
  const dir = configDirectory("CODEX_HOME", path.join(os.homedir(), ".codex"));
  if (process.env.CODEX_HOME && !(await fs.lstat(dir)).isDirectory()) {
    throw new CliConfigError("CODEX_HOME must point to a real directory, not a symbolic link.", 409);
  }
  return path.join(dir, "config.toml");
}

function readToml(snapshot) {
  if (snapshot.content === null) return null;
  try {
    const parsed = parseTOML(snapshot.content);
    const provider = parsed.model_providers?.kitsunerouter;
    for (const table of [parsed.model_providers, provider, provider?.http_headers, provider?.env_http_headers, parsed.agents]) {
      if (table !== undefined && (!isRecord(table) || table instanceof Date)) throw new Error("Expected a TOML table");
    }
    return parsed;
  } catch {
    throw new CliConfigError("The existing Codex config could not be parsed; refusing to overwrite it.");
  }
}

async function saveConfig(snapshot, parsed) {
  const text = stringifyTOML(parsed);
  if (!isDeepStrictEqual(parseTOML(text), parsed)) {
    throw new CliConfigError("Cannot safely preserve the Codex config; refusing to overwrite it.");
  }
  await writeConfigFiles([[snapshot, text]]);
}

// Older versions wrote exactly { model: "..." }. Do not discard named roles.
function removeLegacySubagent(parsed) {
  const role = parsed.agents?.subagent;
  if (typeof role?.model === "string" && Object.keys(role).length === 1) delete parsed.agents.subagent;
}

function hasCredential(provider) {
  if (!provider) return false;
  const authorization = Object.entries(provider.http_headers || {}).filter(([key]) => key.toLowerCase() === "authorization");
  if (authorization.length) {
    const value = authorization[0][1];
    return authorization.length === 1 && typeof value === "string" && usableKey(value.trim().replace(/^Bearer(?:\s+|$)/i, ""));
  }
  return [provider.env_key, provider.credential_file, provider.experimental_bearer_token].some(usableKey)
    || Boolean(provider.auth || provider.gateway_oauth)
    || Object.entries(provider.env_http_headers || {}).some(([name, value]) => name.toLowerCase() === "authorization" && usableKey(value));
}

function replaceCredential(provider, apiKey) {
  // Keep unrelated options and headers for the same gateway, but remove
  // competing authentication mechanisms and differently cased bearer headers.
  for (const field of ["env_key", "credential_file", "experimental_bearer_token", "auth", "gateway_oauth", "requires_openai_auth"]) {
    delete provider[field];
  }
  for (const headers of [provider.http_headers, provider.env_http_headers]) {
    for (const name of Object.keys(headers || {})) {
      if (name.toLowerCase() === "authorization") delete headers[name];
    }
  }
  provider.http_headers ??= Object.create(null);
  provider.http_headers.Authorization = `Bearer ${apiKey}`;
}

function visibleSettings(parsed) {
  if (!parsed) return { config: null, hasKitsuneRouter: false, hasSavedCredential: false };
  const active = parsed.model_provider === "kitsunerouter";
  const provider = active ? parsed.model_providers?.kitsunerouter : null;
  const base = normalizeProviderNodeBaseUrl(provider?.base_url);
  const visible = { model_provider: active ? "kitsunerouter" : "other" };
  if (typeof parsed.model === "string") visible.model = parsed.model;
  if (typeof parsed.agents?.default_subagent_model === "string") {
    visible.agents = { default_subagent_model: parsed.agents.default_subagent_model };
  }
  if (base) visible.model_providers = { kitsunerouter: { base_url: base } };
  return { config: stringifyTOML(visible), hasKitsuneRouter: Boolean(base), hasSavedCredential: Boolean(base && hasCredential(provider)) };
}

export async function GET() {
  try {
    const configPath = await getCodexConfigPath();
    const parsed = readToml(await readConfigFile(configPath));
    const installed = parsed !== null || hasCliBinary("codex");
    return NextResponse.json(installed
      ? { installed, ...visibleSettings(parsed), configPath }
      : { installed, config: null, message: "Codex CLI is not installed" },
    { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return configError(error, "Failed to check Codex settings");
  }
}

const validModel = value => typeof value === "string" && value.trim() && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(value);

export async function POST(request) {
  try {
    const { baseUrl, apiKey, model, subagentModel, preserveCredential } = await readSettingsRequest(request);
    if (!validModel(model) || (subagentModel != null && subagentModel !== "" && !validModel(subagentModel))) {
      throw new CliConfigError("Select a valid Codex model.", 400);
    }
    const explicitKey = selectedKey(apiKey);
    const normalizedBaseUrl = normalizeV1BaseUrl(baseUrl);
    if (!normalizedBaseUrl || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(baseUrl)) throw new CliConfigError(PROVIDER_NODE_URL_ERROR, 400);
    const configPath = await getCodexConfigPath();
    await serializeConfig(configPath, async () => {
      const snapshot = await readConfigFile(configPath);
      // confbox returns null-prototype TOML tables. Use the same representation
      // for new tables so round-trip validation compares like with like.
      const parsed = readToml(snapshot) ?? Object.create(null);
      const previous = parsed.model_providers?.kitsunerouter || Object.create(null);
      const sameDestination = normalizeProviderNodeBaseUrl(previous.base_url) === normalizedBaseUrl;
      const reuse = sameDestination && hasCredential(previous) && (preserveCredential === true || !explicitKey);
      if (preserveCredential === true && !reuse) {
        throw new CliConfigError("The saved credential is unavailable for this gateway URL. Select a key and try again.", 409);
      }

      const provider = sameDestination ? previous : Object.create(null);
      if (!sameDestination) {
        for (const key of ["request_max_retries", "stream_max_retries", "stream_idle_timeout_ms", "websocket_connect_timeout_ms"]) {
          if (previous[key] !== undefined) provider[key] = previous[key];
        }
      }
      if (!reuse) replaceCredential(provider, explicitKey || await defaultGatewayKey(normalizedBaseUrl));
      parsed.model = model.trim();
      parsed.model_provider = "kitsunerouter";
      parsed.model_providers ??= Object.create(null);
      provider.name ??= "Kitsune Router";
      provider.base_url = normalizedBaseUrl;
      provider.wire_api = "responses";
      parsed.model_providers.kitsunerouter = provider;
      removeLegacySubagent(parsed);
      parsed.agents ??= Object.create(null);
      parsed.agents.default_subagent_model = (subagentModel || model).trim();
      await saveConfig(snapshot, parsed);
    });
    return NextResponse.json({ success: true, message: "Codex settings applied successfully!", configPath });
  } catch (error) {
    return configError(error, "Failed to update Codex settings");
  }
}

export async function DELETE() {
  try {
    const configPath = await getCodexConfigPath();
    await serializeConfig(configPath, async () => {
      const snapshot = await readConfigFile(configPath);
      const parsed = readToml(snapshot);
      if (!parsed?.model_providers?.kitsunerouter) return;
      if (parsed.model_provider === "kitsunerouter") {
        removeLegacySubagent(parsed);
        delete parsed.agents?.default_subagent_model;
        delete parsed.model;
        delete parsed.model_provider;
      }
      delete parsed.model_providers.kitsunerouter;
      await saveConfig(snapshot, parsed);
    });
    return NextResponse.json({ success: true, message: "Kitsune Router settings removed successfully" });
  } catch (error) {
    return configError(error, "Failed to reset Codex settings");
  }
}
