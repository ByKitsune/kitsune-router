import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { makeKv } from "../helpers/kvStore.js";
import { isProviderNodeId } from "../helpers/nodeOwnership.js";
import { getScopedCache, readScopeRevision } from "../helpers/scopedCache.js";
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
export async function getCustomModels(snapshot) {
  const db = await getAdapter();
  const read = () => getScopedCache(db, "customModels").get(["customModels", "internal", "list"], CUSTOM_MODEL_SCOPES, () => readCustomModels(db));
  if (!snapshot) return read();
  for (;;) {
    const revision = readScopeRevision(db, ["connectionImport"]);
    const models = await read();
    if (readScopeRevision(db, ["connectionImport"]) !== revision) continue;
    snapshot.importRevision = revision;
    return models;
  }
}

function currentOwner(db, providerAlias, importRevision) {
  return importRevision === undefined || (readScopeRevision(db, ["connectionImport"]) === importRevision
    && (!isProviderNodeId(providerAlias) || db.get("SELECT 1 FROM providerNodes WHERE id = ?", [providerAlias])));
}

// Atomic upsert inside transaction to prevent duplicate races.
// Re-adding an existing model updates caps/name without resetting omitted fields.
export async function addCustomModel({ providerAlias, id, type = "llm", name, caps, resetCaps, importRevision }) {
  const k = customKey(providerAlias, id, type);
  const db = await getAdapter();
  const added = db.transaction(() => {
    if (!currentOwner(db, providerAlias, importRevision)) return null;
    const row = db.get(`SELECT value FROM kv WHERE scope = 'customModels' AND key = ?`, [k]);
    if (row) {
      const prev = parseJson(row.value) || {};
      const next = { ...prev, ...(name ? { name } : {}) };
      if (caps || resetCaps?.length) {
        const nextCaps = { ...prev.caps, ...caps };
        for (const key of resetCaps || []) delete nextCaps[key];
        if (Object.keys(nextCaps).length) next.caps = nextCaps;
        else delete next.caps;
      }
      db.run(`UPDATE kv SET value = ? WHERE scope = 'customModels' AND key = ?`, [stringifyJson(next), k]);
      return false;
    }
    const value = stringifyJson({ providerAlias, id, type, name: name || id, ...(caps ? { caps } : {}) });
    db.run(`INSERT INTO kv(scope, key, value) VALUES('customModels', ?, ?)`, [k, value]);
    return true;
  });
  if (added !== null) invalidateCommittedScopes(db, ["customModels"]);
  return added;
}

// The operator previews a catalog before accepting it. Check ownership again
// under the writer lock; a stale preview must never overwrite a newer edit.
export async function importCustomModels({ providerAlias, connectionId, models, importRevision }) {
  const db = await getAdapter();
  const added = db.transaction(() => {
    if (!currentOwner(db, providerAlias, importRevision)
      || !db.get("SELECT 1 FROM providerConnections WHERE id = ? AND provider = ? AND isActive = 1", [connectionId, providerAlias])) {
      return null;
    }
    let count = 0;
    for (const model of models) {
      const key = customKey(providerAlias, model.id, model.type);
      count += db.run("INSERT INTO kv(scope, key, value) VALUES('customModels', ?, ?) ON CONFLICT(scope, key) DO NOTHING",
        [key, stringifyJson({ ...model, providerAlias })]).changes;
    }
    return count;
  });
  if (added) invalidateCommittedScopes(db, ["customModels"]);
  return added;
}

export async function deleteCustomModel({ providerAlias, id, type = "llm", importRevision }) {
  const db = await getAdapter();
  const result = db.transaction(() => {
    if (!currentOwner(db, providerAlias, importRevision)) return null;
    return db.run("DELETE FROM kv WHERE scope = 'customModels' AND key = ?", [customKey(providerAlias, id, type)]);
  });
  if (!result) return null;
  if (result.changes) invalidateCommittedScopes(db, ["customModels"]);
  return result.changes > 0;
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
