import { NextResponse } from "next/server";
import { normalizeProviderNodeBaseUrl, normalizeV1BaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import { CliConfigError, configError, hasCliBinary, isRecord, readConfigFile, readSettingsRequest, serializeConfig, writeConfigFiles } from "@/lib/cliTools/configFiles.js";
import { isHermesKey } from "@/lib/cliTools/keySyntax.js";
import { defaultGatewayKey, selectedKey } from "@/lib/cliTools/gatewayKey.js";
import { isTrustedGatewayEndpoint } from "@/lib/cliTools/trustedGatewayEndpoint.js";
import { editHermesModel, KEY_REFERENCE, LEGACY_REFERENCE, parseHermesConfig, readHermesEnv, usesGatewayKeyElsewhere } from "./hermesConfig.js";
import { hermesProfile } from "./profiles.js";

function ownedModel(model) {
  if (model?.provider !== "custom" || !normalizeProviderNodeBaseUrl(model.base_url)) return false;
  return model.api_key === KEY_REFERENCE || (model.api_key === LEGACY_REFERENCE && isTrustedGatewayEndpoint(model.base_url));
}

function visibleModel(model) {
  if (!isRecord(model)) return typeof model === "string" && model ? { default: model } : null;
  return {
    default: typeof model.default === "string" ? model.default : null,
    provider: typeof model.provider === "string" ? model.provider : null,
    base_url: normalizeProviderNodeBaseUrl(model.base_url),
  };
}

export async function GET(request) {
  try {
    const profile = await hermesProfile(request);
    const { configPath, envPath, visible } = profile;
    return await serializeConfig(configPath, async () => {
      const snapshot = await readConfigFile(configPath);
      const { model } = parseHermesConfig(snapshot.content);
      const installed = profile.installed || snapshot.content !== null || hasCliBinary("hermes");
      const canReset = ownedModel(model);
      const env = canReset && readHermesEnv((await readConfigFile(envPath)).content ?? "");
      const hasSavedCredential = canReset && isHermesKey(model.api_key === KEY_REFERENCE ? env.current : env.legacy);
      return NextResponse.json({
        ...visible, installed, hasSavedCredential, canReset, hasKitsuneRouter: hasSavedCredential && Boolean(model.default),
        settings: installed ? { model: visibleModel(model) } : null,
      }, { headers: { "Cache-Control": "no-store" } });
    });
  } catch (error) {
    return configError(error, "Failed to check Hermes settings");
  }
}

export async function POST(request) {
  try {
    const body = await readSettingsRequest(request);
    const { baseUrl, apiKey, model } = body;
    const endpoint = normalizeV1BaseUrl(baseUrl);
    if (!endpoint || /[\p{Cc}\p{Zl}\p{Zp}]|\$\{/u.test(baseUrl)) throw new CliConfigError(PROVIDER_NODE_URL_ERROR, 400);
    if (typeof model !== "string" || !model.trim() || /[\p{Cc}\p{Zl}\p{Zp}]|\$\{/u.test(model)) {
      throw new CliConfigError("Select a valid Hermes model.", 400);
    }
    const explicitKey = selectedKey(apiKey);
    const { configPath, envPath, visible, checkIdentity } = await hermesProfile(request, body);
    await serializeConfig(configPath, async () => {
      const yaml = await readConfigFile(configPath);
      const config = parseHermesConfig(yaml.content);
      const envFile = await readConfigFile(envPath);
      const env = readHermesEnv(envFile.content || "");
      const previous = config.model;
      const sameDestination = normalizeProviderNodeBaseUrl(previous?.base_url) === endpoint;
      if (!sameDestination && ["key_env", "api_key_env", "headers", "extra_headers", "http_headers", "auth"].some(field => previous?.[field])) {
        throw new CliConfigError("Hermes has custom authentication for another endpoint. Use a separate Hermes profile.", 409);
      }
      // A running Hermes session can keep its old URL while rereading .env.
      // Rotating the shared variable across destinations would send the new
      // key to the previous gateway even with atomic per-file replacement.
      if (previous?.api_key === KEY_REFERENCE && !sameDestination) {
        throw new CliConfigError("Stop Hermes and reset the previous gateway before changing destinations.", 409);
      }
      const priorKey = previous?.api_key === LEGACY_REFERENCE ? env.legacy : env.current;
      const reuse = sameDestination && ownedModel(previous) && !explicitKey && isHermesKey(priorKey);
      if (body.preserveCredential === true && !reuse) {
        throw new CliConfigError("The saved Hermes key is unavailable for this profile and gateway. Reload and select a key.", 409);
      }
      // Only retain a working legacy OPENAI_API_KEY reference at the same
      // gateway. New keys must never replace a user's global OpenAI credential.
      const key = reuse ? null : explicitKey || await defaultGatewayKey(endpoint);
      const settings = {
        default: model.trim(), provider: "custom", base_url: endpoint,
        api_key: reuse ? previous.api_key : KEY_REFERENCE,
      };
      const nextYaml = editHermesModel(yaml.content || "", config, settings);
      if (key && key !== env.current && (usesGatewayKeyElsewhere(config)
          || (previous?.api_key !== KEY_REFERENCE && env.current !== undefined))) {
        throw new CliConfigError("Another Hermes setting uses KITSUNE_ROUTER_API_KEY. Use a separate Hermes profile.", 409);
      }
      const nextEnv = settings.api_key !== KEY_REFERENCE ? undefined
        : key && key !== env.current ? env.setKey(key) : envFile.content;
      if (checkIdentity) await checkIdentity();
      await writeConfigFiles([[envFile, nextEnv], [yaml, nextYaml]]);
    });
    return NextResponse.json({ success: true, message: "Hermes settings applied successfully!", ...visible });
  } catch (error) {
    return configError(error, "Failed to update Hermes settings");
  }
}

export async function DELETE(request) {
  try {
    const body = request?.body ? await readSettingsRequest(request) : undefined;
    const { configPath, envPath } = await hermesProfile(request, body);
    await serializeConfig(configPath, async () => {
      const yaml = await readConfigFile(configPath);
      const config = parseHermesConfig(yaml.content);
      if (!ownedModel(config.model)) return;
      const entries = [[yaml, editHermesModel(yaml.content, config, null)]];
      if (config.model.api_key === KEY_REFERENCE && !usesGatewayKeyElsewhere(config)) {
        const envFile = await readConfigFile(envPath);
        const env = readHermesEnv(envFile.content || "");
        if (env.current !== undefined) entries.push([envFile, env.setKey(null)]);
      }
      await writeConfigFiles(entries);
    });
    return NextResponse.json({ success: true, message: "Hermes gateway settings removed" });
  } catch (error) {
    return configError(error, "Failed to reset Hermes settings");
  }
}
