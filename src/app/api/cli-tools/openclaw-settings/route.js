import { NextResponse } from "next/server";
import path from "node:path";
import os from "node:os";
import { normalizeProviderNodeBaseUrl, normalizeV1BaseUrl, PROVIDER_NODE_URL_ERROR } from "open-sse/utils/providerNodeUrl.js";
import { CliConfigError, configError, hasCliBinary, isRecord, readConfigFile, readSettingsRequest, serializeConfig, writeConfigFiles } from "@/lib/cliTools/configFiles.js";
import { editJsonConfig, parseJsonConfig } from "@/lib/cliTools/jsonConfig.js";
import { defaultGatewayKey, selectedKey, usableKey } from "@/lib/cliTools/gatewayKey.js";

const settingsPath = () => path.join(os.homedir(), ".openclaw", "openclaw.json");
const prefix = "kitsunerouter/";
const managed = value => typeof value === "string" && value.startsWith(prefix);
const validId = value => typeof value === "string" && value.trim() && !/[\p{Cc}\p{Zl}\p{Zp}]|\$\{/u.test(value);
const primary = model => typeof model === "string" ? model : model?.primary;
const modelId = model => managed(primary(model)) ? primary(model).slice(prefix.length) : "";
const sameTarget = (provider, endpoint) => normalizeProviderNodeBaseUrl(provider?.baseUrl) === endpoint;

function invalidSettings() {
  throw new CliConfigError("Invalid OpenClaw provider or agent settings; refusing to overwrite them.");
}

function readProvider(providers) {
  if (providers === undefined) return;
  if (!isRecord(providers)) invalidSettings();
  const provider = providers.kitsunerouter;
  if (provider === undefined) return;
  if (!isRecord(provider) || (provider.baseUrl != null && typeof provider.baseUrl !== "string")
      || (provider.apiKey != null && typeof provider.apiKey !== "string")) invalidSettings();
  const { models = [] } = provider;
  if (!Array.isArray(models) || models.some(model => !isRecord(model) || !validId(model.id))
      || new Set(models.map(model => model.id)).size !== models.length) invalidSettings();
  return provider;
}

function validateModel(model) {
  // Both legacy strings and { primary, fallbacks } are native OpenClaw forms.
  if (model === undefined || validId(model)) return;
  if (!isRecord(model) || (model.primary !== undefined && !validId(model.primary))
      || (model.fallbacks !== undefined && (!Array.isArray(model.fallbacks) || !model.fallbacks.every(validId)))) invalidSettings();
}

function agentFile(root, agent) {
  if (agent.agentDir === undefined) return path.join(root, "agents", agent.id, "agent", "models.json");
  const dir = agent.agentDir;
  const fail = () => { throw new CliConfigError("Choose a distinct OpenClaw agent directory inside ~/.openclaw.", 409); };
  if (!validId(dir) || dir.split(/[\\/]/).includes("..")) fail();
  const absolute = dir.startsWith("~/") ? path.join(os.homedir(), dir.slice(2)) : dir;
  const relative = path.relative(root, absolute);
  if (!path.isAbsolute(absolute) || !relative || path.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${path.sep}`)) fail();
  return path.join(absolute, "models.json");
}

async function readProfiles(file) {
  const snapshot = await readConfigFile(file);
  const document = parseJsonConfig(snapshot);
  const { agents = {}, models = {} } = document.config || {};
  const { defaults = {}, list = [] } = agents || {};
  if (!isRecord(models) || !isRecord(agents) || !isRecord(defaults) || !Array.isArray(list)
      || (defaults.models !== undefined && !isRecord(defaults.models))) invalidSettings();
  validateModel(defaults.model);
  const provider = readProvider(models.providers);
  const profiles = new Map();
  const files = new Set();
  // OpenClaw generates the implicit main profile even without an agents.list.
  // Never create an inferred profile; only update an existing generated file.
  for (const agent of list.length ? list : [{ id: "main" }]) {
    if (!isRecord(agent) || typeof agent.id !== "string" || !/^[\w-]+$/.test(agent.id) || profiles.has(agent.id)) invalidSettings();
    validateModel(agent.model);
    const target = agentFile(path.dirname(file), agent);
    const identity = process.platform === "win32" ? target.toLowerCase() : target;
    if (files.has(identity)) throw new CliConfigError("Two OpenClaw agents share a models.json. Choose separate directories.", 409);
    files.add(identity);
    const agentSnapshot = await readConfigFile(target);
    const doc = parseJsonConfig(agentSnapshot);
    profiles.set(agent.id, {
      snapshot: agentSnapshot, document: doc, provider: readProvider(doc.config?.providers),
      write: Boolean(doc.config || agent.agentDir),
    });
  }
  return { snapshot, document, provider, profiles, list, defaults };
}

export async function GET() {
  try {
    const { document, provider, list, profiles, defaults } = await readProfiles(settingsPath());
    const headers = { "Cache-Control": "no-store" };
    if (!document.config && !hasCliBinary("openclaw")) {
      return NextResponse.json({ installed: false, settings: null, message: "OpenClaw CLI is not installed" }, { headers });
    }
    const baseUrl = normalizeProviderNodeBaseUrl(provider?.baseUrl);
    const current = modelId(defaults.model);
    // models.json is an availability catalog, not proof of an agent override.
    const agents = list.map(agent => ({ id: agent.id, currentModel: modelId(agent.model) }));
    return NextResponse.json({
      installed: true,
      settings: document.config ? {
        agents: { defaults: { model: { primary: current && prefix + current } } },
        models: { providers: provider ? { kitsunerouter: { baseUrl } } : {} },
      } : null,
      agents,
      hasKitsuneRouter: Boolean(provider || current || agents.some(agent => agent.currentModel)
        || Array.from(profiles.values()).some(profile => profile.provider)),
      hasSavedCredential: Boolean(baseUrl && usableKey(provider?.apiKey)),
    }, { headers });
  } catch (error) {
    return configError(error, "Failed to check OpenClaw settings.");
  }
}

function setModel(owner, id, reset = false) {
  const current = owner.model;
  if (!id && !managed(primary(current)) && !(reset && current?.fallbacks?.some(managed))) return;
  if (isRecord(current)) {
    const next = { ...current };
    if (id) next.primary = prefix + id;
    else if (managed(next.primary)) delete next.primary;
    if (reset && next.fallbacks) next.fallbacks = next.fallbacks.filter(value => !managed(value));
    if (Object.keys(next).length) owner.model = next;
    else delete owner.model;
  } else if (id) owner.model = prefix + id;
  else if (managed(current)) delete owner.model;
}

const portableProvider = new Set(["baseUrl", "apiKey", "api", "models", "authHeader"]);
const portableModel = new Set(["id", "name", "api", "reasoning", "input", "cost", "contextWindow", "maxTokens", "compat"]);

function updateProvider(previous, ids, endpoint, key) {
  const models = previous?.models || [];
  if (previous && !sameTarget(previous, endpoint)
      && (Object.keys(previous).some(field => !portableProvider.has(field))
        || models.some(model => Object.keys(model).some(field => !portableModel.has(field))))) {
    throw new CliConfigError("OpenClaw has custom provider settings for another endpoint. Review them before changing gateways.", 409);
  }
  const existing = new Map(models.map(model => [model.id, model]));
  const selected = Array.from(ids, id => existing.get(id) || { id, name: id.split("/").pop() || id });
  return {
    api: "openai-completions", ...previous, baseUrl: endpoint, apiKey: key,
    models: selected.concat(models.filter(model => !ids.has(model.id))),
  };
}

function removeProvider(owner) {
  if (!owner.providers?.kitsunerouter) return;
  owner.providers = { ...owner.providers };
  delete owner.providers.kitsunerouter;
  if (!Object.keys(owner.providers).length) delete owner.providers;
}

async function updateSettings(file, selection) {
  const { snapshot, document, provider, list, profiles, defaults } = await readProfiles(file);
  const settings = { ...document.config };
  const agents = { ...settings.agents };
  const nextDefaults = { ...defaults };
  const entries = [];
  const reset = !selection;
  const { model, endpoint, explicit, overrides, preserveCredential } = selection || {};
  if (selection && Object.keys(overrides).some(id => !profiles.has(id) || !list.length)) {
    throw new CliConfigError("The OpenClaw agent list changed. Reload and select models again.", 409);
  }
  const selected = new Set();
  if (model) selected.add(model);
  if (list.length) {
    agents.list = list.map(agent => {
      const updated = { ...agent };
      if (reset || Object.hasOwn(overrides, agent.id)) setModel(updated, overrides?.[agent.id]?.trim(), reset);
      const id = modelId(updated.model);
      if (id) selected.add(id);
      return updated;
    });
  }

  let key;
  if (reset) {
    setModel(nextDefaults, null, true);
    if (defaults.models && Object.keys(defaults.models).some(managed)) {
      nextDefaults.models = { ...defaults.models };
      for (const name of Object.keys(defaults.models)) if (managed(name)) delete nextDefaults.models[name];
      if (!Object.keys(nextDefaults.models).length) delete nextDefaults.models;
    }
    if (settings.models) {
      settings.models = { ...settings.models };
      removeProvider(settings.models);
    }
  } else {
    const reuse = sameTarget(provider, endpoint) && usableKey(provider.apiKey);
    if (preserveCredential === true && !reuse) {
      throw new CliConfigError("The saved OpenClaw key is no longer available for this gateway. Select a key and retry.", 409);
    }
    key = explicit || (reuse ? provider.apiKey.trim() : await defaultGatewayKey(endpoint));
    nextDefaults.model = { ...(isRecord(defaults.model) ? defaults.model : {}), primary: prefix + model };
    nextDefaults.models = { ...defaults.models };
    for (const id of selected) nextDefaults.models[prefix + id] ??= {};
    settings.models = { ...settings.models, providers: {
      ...settings.models?.providers, kitsunerouter: updateProvider(provider, selected, endpoint, key),
    } };
  }
  if (!reset || agents.defaults) agents.defaults = nextDefaults;
  if (!reset || settings.agents) settings.agents = agents;

  const agentModels = new Map(agents.list?.map(agent => [agent.id, modelId(agent.model)]));
  for (const [id, profile] of profiles) {
    const previous = profile.provider;
    if (!profile.write || (reset && !previous)) {
      entries.push([profile.snapshot]);
      continue;
    }
    const config = { ...profile.document.config };
    if (reset) removeProvider(config);
    else {
      if (!explicit && usableKey(previous?.apiKey) && !sameTarget(previous, endpoint)) {
        throw new CliConfigError("An OpenClaw agent uses a different gateway. Select a key to change its endpoint.", 409);
      }
      const agentKey = !explicit && usableKey(previous?.apiKey) ? previous.apiKey.trim() : key;
      const ids = new Set([agentModels.get(id) || model]);
      config.providers = { ...config.providers, kitsunerouter: updateProvider(previous, ids, endpoint, agentKey) };
    }
    entries.push([profile.snapshot, editJsonConfig(profile.document, config)]);
  }
  const content = !reset || document.config ? editJsonConfig(document, settings) : null;
  entries.push(content === snapshot.content && reset ? [snapshot] : [snapshot, content]);
  await writeConfigFiles(entries);
}

export async function POST(request) {
  try {
    const { baseUrl, apiKey, model, agentModels = {}, preserveCredential } = await readSettingsRequest(request);
    const endpoint = normalizeV1BaseUrl(baseUrl);
    if (!endpoint || /\$\{/.test(baseUrl)) throw new CliConfigError(PROVIDER_NODE_URL_ERROR, 400);
    if (!validId(model) || !isRecord(agentModels) || Object.values(agentModels).some(id => id !== "" && !validId(id))) {
      throw new CliConfigError("Select valid OpenClaw models.", 400);
    }
    const file = settingsPath();
    const selection = { endpoint, explicit: selectedKey(apiKey), model: model.trim(), overrides: agentModels, preserveCredential };
    await serializeConfig(file, () => updateSettings(file, selection));
    return NextResponse.json({ success: true, message: "OpenClaw settings applied." });
  } catch (error) {
    return configError(error, "Failed to update OpenClaw settings.");
  }
}

export async function DELETE() {
  try {
    const file = settingsPath();
    await serializeConfig(file, () => updateSettings(file));
    return NextResponse.json({ success: true, message: "Kitsune Router settings removed from OpenClaw." });
  } catch (error) {
    return configError(error, "Failed to reset OpenClaw settings.");
  }
}
