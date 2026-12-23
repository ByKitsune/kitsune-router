import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { makeKv } from "../helpers/kvStore.js";
import { isProviderNodeId } from "../helpers/nodeOwnership.js";
import { getScopedCache } from "../helpers/scopedCache.js";
import { invalidateCommittedScopes } from "../helpers/cacheRevisions.js";

const aliasKv = makeKv("modelAliases");
const mitmKv = makeKv("mitmAlias");
const CUSTOM_MODEL_SCOPES = ["customModels", "nodes"];

// modelAliases: key=alias, value=modelString
export async function getModelAliases() {
  return await aliasKv.getAll();
}

export async function setModelAlias(alias, model) {
  await aliasKv.set(alias, model);
}

export async function deleteModelAlias(alias) {
  await aliasKv.remove(alias);
}

// customModels: key=`${providerAlias}|${id}|${type}`, value=full model object
function customKey(providerAlias, id, type) {
  return `${providerAlias}|${id}|${type}`;
}

function readCustomModels(db) {
  const models = db.all("SELECT value FROM kv WHERE scope = 'customModels'").map(row => parseJson(row.value));
  if (!models.some(model => isProviderNodeId(model?.providerAlias))) return models;
  const nodes = new Set(db.all("SELECT id FROM providerNodes").map(node => node.id));
  // Prior versions left declarations behind on node removal. Hide only this
  // reserved ID namespace; retain the underlying KV/export data for recovery.
  return models.filter(model => !isProviderNodeId(model?.providerAlias) || nodes.has(model.providerAlias));
}

// A node restoration can make a saved declaration visible without changing
// the KV row. SQLite triggers revision both scopes in the writer's transaction.
export async function getCustomModels() {
  const db = await getAdapter();
  return getScopedCache(db, "customModels").get(["customModels", "internal", "list"], CUSTOM_MODEL_SCOPES, () => readCustomModels(db));
}

// Atomic upsert inside transaction to prevent duplicate races.
// Re-adding an existing model updates caps/name without resetting omitted fields.
export async function addCustomModel({ providerAlias, id, type = "llm", name, caps }) {
  const k = customKey(providerAlias, id, type);
  const db = await getAdapter();
  let added = false;
  db.transaction(() => {
    const row = db.get(`SELECT value FROM kv WHERE scope = 'customModels' AND key = ?`, [k]);
    if (row) {
      const prev = parseJson(row.value) || {};
      const nextCaps = caps ? { ...(prev.caps || {}), ...caps } : prev.caps;
      const next = { ...prev, ...(name ? { name } : {}), ...(nextCaps ? { caps: nextCaps } : {}) };
      db.run(`UPDATE kv SET value = ? WHERE scope = 'customModels' AND key = ?`, [stringifyJson(next), k]);
      return;
    }
    const value = stringifyJson({ providerAlias, id, type, name: name || id, ...(caps ? { caps } : {}) });
    db.run(`INSERT INTO kv(scope, key, value) VALUES('customModels', ?, ?)`, [k, value]);
    added = true;
  });
  invalidateCommittedScopes(db, ["customModels"]);
  return added;
}

export async function deleteCustomModel({ providerAlias, id, type = "llm" }) {
  const db = await getAdapter();
  const result = db.run("DELETE FROM kv WHERE scope = 'customModels' AND key = ?", [customKey(providerAlias, id, type)]);
  if (result.changes) invalidateCommittedScopes(db, ["customModels"]);
}

// mitmAlias: key=toolName, value=mappings object
export async function getMitmAlias(toolName) {
  if (toolName) {
    const v = await mitmKv.get(toolName);
    return v || {};
  }
  return await mitmKv.getAll();
}

export async function setMitmAliasAll(toolName, mappings) {
  await mitmKv.set(toolName, mappings || {});
}
