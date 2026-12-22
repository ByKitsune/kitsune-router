// Offline exporter. Only run against a trusted checkout of Kitsune Router.
// The Rust runtime never loads a JS module. Regenerate with Node >= 24.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const rootArg = process.argv.find(arg => arg.startsWith('--source='));
const root = rootArg ? resolve(rootArg.slice('--source='.length)) : fileURLToPath(new URL('../../', import.meta.url));
const source = (name) => pathToFileURL(resolve(root, 'open-sse', name)).href;
const target = new URL('../catalog/providers.json', import.meta.url);
// No deployment-specific endpoints, proxy settings, or overrides in a public artifact.
for (const k of Object.keys(process.env)) delete process.env[k];

// V1 exports point queries for retirement but no enumeration. Expose the
// constructed map only in this process, including shutdowns for unlisted IDs.
const lifecycle = source('providers/modelLifecycle.js');
const hook = registerHooks({
  load(url, context, nextLoad) {
    if (url !== lifecycle) return nextLoad(url, context);
    const text = readFileSync(new URL(url), 'utf8');
    return { format: 'module', shortCircuit: true, source: text + '\nexport { byProvider as schedule };\n' };
  },
});
const { schedule } = await import(lifecycle);
hook.deregister();
const { default: registry } = await import(source('providers/registry/index.js'));
const { PROVIDERS, PROVIDER_MODELS } = await import(source('providers/index.js'));
const { PROVIDER_IDENTITIES, PROVIDER_STORAGE_ALIASES } = await import(source('providers/identity.js'));
const { isAdvertisedModel, getModelUpstreamId } = await import(source('config/providerModels.js'));
const { modelKind } = await import(source('providers/models/schema.js'));
const { getCapabilitiesForModel, capabilitiesFromServiceKind } = await import(source('providers/capabilities.js'));
const { getReviewedModelMetadata, applyReviewedCapabilities } = await import(source('providers/metadata/reviewed.js'));
const { getTtsVoicesForModel } = await import(source('config/ttsModels.js'));
const { ANTHROPIC_API_VERSION } = await import(source('providers/shared.js'));
const { isFreeOpenCodeModel, OPENCODE_FREE_PUBLISHED_CHAT_MODELS, openCodeTransports } = await import(source('config/opencodeCatalog.js'));
const { openCodeZenCatalog } = await import(source('providers/metadata/opencodeCatalogData.js'));

// Output uses an allowlist, not a copy of the transport / OAuth objects.
// Headers generated from the local OS or JS runtime must stay out of the snapshot.
function fixedHeaders(id, headers = {}) {
  const out = {};
  for (const [name, value] of Object.entries(headers)) {
    if (/^(authorization|cookie|set-cookie|proxy-authorization|x-stainless-(arch|os|runtime-version))$|secret|token|api[-_]?key|password/i.test(name)) continue;
    if (id === 'grok-cli' && name.toLowerCase() === 'user-agent') continue;
    assert.equal(typeof value, 'string');
    assert(!/[\r\n]/.test(value));
    out[name] = value;
  }
  return out;
}
function authKind(p) {
  if (p.noAuth || p.transport?.noAuth) return 'none';
  if (p.id === 'ollama-local') return 'optional';
  if (['vertex', 'vertex-partner'].includes(p.id)) return 'service_account';
  if (p.authType) return p.authType;
  if (p.category === 'webCookie') return 'cookie';
  return p.authModes?.[0] ?? (p.category === 'oauth' || p.oauth ? 'oauth' : 'apikey');
}
function authSpec(p, t, format) {
  const kind = authKind(p);
  if (kind === 'none' || t.authHeader === 'none') return ['', 'none'];
  if (kind === 'cookie') return ['Cookie', 'raw'];
  if (p.id === 'azure') return ['api-key', 'raw'];
  if (t.authHeader) {
    if (['bearer','basic','token'].includes(t.authHeader)) return ['Authorization', t.authHeader];
    if (['aws-sigv4','playht'].includes(t.authHeader)) return ['', t.authHeader];
    if (['api_key','key'].includes(t.authHeader)) return [t.authHeader, 'query'];
    return [t.authHeader, 'raw'];
  }
  const auth = t.auth?.combined ? t.auth : t.auth?.[kind === 'oauth' ? 'oauth' : 'apiKey'];
  if (auth) return [auth.header, auth.scheme];
  if (format === 'claude') return ['x-api-key', 'raw'];
  return ['Authorization', 'bearer'];
}
function endpoint(p, t, operation = 'llm') {
  const format = t.format ?? (operation === 'llm' ? 'openai' : operation);
  const transport = PROVIDERS[p.id];
  const headers = fixedHeaders(p.id, t.headers);
  if (t.auth?.anthropicVersion && !headers['anthropic-version']) headers['anthropic-version'] = ANTHROPIC_API_VERSION;
  const [auth_header, auth_scheme] = authSpec(p, t, format);
  let base_url = t.baseUrl ?? t.baseUrls?.[0] ?? '';
  if (p.id === 'xiaomi-tokenplan' && !base_url) {
    const region = transport.regions[transport.defaultRegion];
    base_url = format === 'claude' ? region.replace(/\/v1\/?$/, '') + '/anthropic/v1/messages' : region + '/chat/completions';
  }
  return {
    base_url, format, method: t.method || 'POST', headers, auth_header, auth_scheme,
    force_stream: operation === 'llm' && !!transport?.forceStream,
    url_suffix: t.urlSuffix, chat_path: t.chatPath, base_urls: t.baseUrls,
    model_ids: t.modelIds, model_urls: t.modelUrls, regions: t.regions, default_region: t.defaultRegion,
    honor_client_stream_for: operation === 'llm' ? transport?.honorClientStreamFor : undefined,
    auth_hooks: t.auth?.hooks, poll_url: t.pollUrl,
  };
}

function exportModel(p, row) {
  const kind = modelKind(row, p);
  const llm = kind === 'llm' || kind === 'imageToText';
  const capabilities = applyReviewedCapabilities({
    ...(llm ? getCapabilitiesForModel(p.id, row.id) :
      { tools: false, reasoning: false, search: false, contextWindow: null, maxInput: null, maxOutput: null }),
    ...(row.contextLength ? { contextWindow: row.contextLength } : {}),
    ...(row.maxOutputTokens ? { maxOutput: row.maxOutputTokens } : {}),
    ...(!Array.isArray(row.capabilities) ? row.capabilities : {}),
    ...capabilitiesFromServiceKind(kind),
  }, p.id, row.id);
  const reviewed = getReviewedModelMetadata(p.id, row.id);
  const model = {
    id: row.id, name: row.name, kind, capabilities,
    deprecated: !!row.deprecated, deprecation_date: row.deprecationDate,
    route_available: reviewed?.limits?.routeAvailable !== false,
    upstream_model_id: row.upstreamModelId,
    target_format: row.targetFormat, supported_formats: row.supportedFormats,
    quota_family: row.quotaFamily ?? 'normal', strip: row.strip,
    resolve_thinking_tier: row.resolveThinkingTier,
    params: row.params, param_options: row.paramOptions, dimensions: row.dimensions,
    media_capabilities: Array.isArray(row.capabilities) ? row.capabilities : undefined,
    catalog_fallback: row.catalogFallback, image_gen: row.imageGen,
  };
  assert.equal(model.route_available && !model.deprecated, isAdvertisedModel(p.id, row, 0, kind), p.id + '/' + row.id);
  assert.equal(model.upstream_model_id ?? model.id, getModelUpstreamId(p.alias || p.id, row.id), p.id + '/' + row.id);
  return model;
}

// open-sse/executors/opencode.js builds full URLs from the free host.
// A subset of the free models moved to the published Zen endpoints.
function openCodeEndpoints(p, transport) {
  const published = openCodeTransports('zen');
  const responses = openCodeZenCatalog.models
    .filter(m => m.targetFormat === 'openai-responses' && isFreeOpenCodeModel(m))
    .map(m => m.id);
  return [['openai', 'chat/completions', [...OPENCODE_FREE_PUBLISHED_CHAT_MODELS]],
    ['openai-responses', 'responses', responses]].flatMap(([format, path, modelIds]) => {
    const baseUrl = published.find(t => t.format === format).baseUrl;
    const fallback = endpoint(p, {...transport, format, baseUrl: transport.baseUrl + '/zen/v1/' + path});
    return modelIds.length ? [endpoint(p, {...transport, format, baseUrl, modelIds}), fallback] : [fallback];
  });
}

const mediaFields = {
  embeddingConfig: 'embedding', ttsConfig: 'tts', sttConfig: 'stt', imageConfig: 'image',
  videoConfig: 'video', searchConfig: 'webSearch', fetchConfig: 'webFetch',
};
const providers = registry.map(p => {
  const alias = PROVIDER_STORAGE_ALIASES[p.id];
  assert.equal(alias, p.alias || p.id);
  const aliases = Object.keys(PROVIDER_IDENTITIES).filter(key => PROVIDER_IDENTITIES[key] === p.id && key !== p.id);
  const transport = PROVIDERS[p.id];
  const media = {};
  for (const [field, kind] of Object.entries(mediaFields)) {
    if (p[field]) media[kind] = endpoint(p, p[field], kind);
  }
  if (p.searchViaChat?.endpoint) {
    media.webSearch = endpoint(p, { baseUrl: p.searchViaChat.endpoint, format: 'searchViaChat' }, 'webSearch');
  }
  const models = (PROVIDER_MODELS[alias] ?? []).map(row => exportModel(p, row));
  // The voice tables are catalog metadata, not fake chat models.
  const tts_models = (PROVIDER_MODELS[p.id + '-tts-models'] ?? []).map(row => ({
    id: row.id, name: row.name, voices: (getTtsVoicesForModel(p.id, row.id) || []).map(({id,name}) => ({id,name})),
  }));
  const retirements = [...(schedule.get(p.id)?.values() || [])].flat().map(row => ({
    model: row.model, kind: row.kind, effective_at_ms: row.effectiveAtMs, date: row.shutdownDate, source: row.source,
  }));
  const fetcher = p.modelsFetcher ?? transport?.modelsFetcher;
  const auth = authKind(p);
  return {
    id: p.id, alias, aliases, ui_alias: p.uiAlias || alias,
    route_aliases: [...new Set([alias, ...(p.aliases || [])])].filter(x => x !== p.id),
    name: p.display?.name ?? p.id, category: p.category, hidden: !!p.hidden,
    auth, auth_modes: p.authModes ?? [auth], no_auth: auth === 'none', credential_fallback: p.credentialFallback,
    service_kinds: p.serviceKinds ?? ['llm'], hidden_kinds: p.hiddenKinds ?? [],
    passthrough_models: !!p.passthroughModels, usage: !!p.features?.usage, usage_apikey: !!p.features?.usageApikey,
    transport: transport ? endpoint(p, transport) : null, transports: (p.transports || []).map(t => endpoint(p, t)),
    executor_transports: p.id === 'opencode' ? openCodeEndpoints(p, transport) : undefined,
    media, models_url: fetcher?.url ?? transport?.modelsUrl,
    validate_url: transport?.validateUrl, search_model: p.searchViaChat?.defaultModel,
    models, tts_models, retirements,
  };
});

assert.equal(new Set(providers.map(p => p.id)).size, registry.length);
assert.equal(providers.reduce((sum, p) => sum + p.aliases.length + 1, 0), Object.keys(PROVIDER_IDENTITIES).length);
assert.equal(providers.reduce((sum, p) => sum + p.retirements.length, 0),
  [...schedule.values()].flatMap(rows => [...rows.values()].flat()).length);
const json = JSON.stringify({ providers }, null, 2) + '\n';
assert(!/client[_-]?secret|access[_-]?token"\s*:|refresh[_-]?token"\s*:|GOCSPX-|\bsk-[A-Za-z0-9_-]{18,}/i.test(json), 'Unexpected sensitive field in catalog');
if (process.argv.includes('--check')) {
  if (readFileSync(target, 'utf8') !== json) throw Error('Catalog is stale. Run node tools/export_providers.mjs');
} else {
  writeFileSync(target, json);
}
console.log('Providers:', providers.length, 'Models:', providers.flatMap(p => p.models).length,
  'Retirements:', providers.flatMap(p => p.retirements).length);
