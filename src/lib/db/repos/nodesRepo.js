import { v4 as uuidv4 } from "uuid";
import { isDeepStrictEqual } from "node:util";
import { PROVIDER_IDENTITIES } from "open-sse/providers/identity.js";
import { enabledModelId } from "../../../shared/utils/enabledModels.js";
import { providerPrefixError } from "../../../shared/utils/providerNodePrefix.js";
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { getScopedCache, readScopeRevision } from "../helpers/scopedCache.js";
import { bumpScopeRevisions, connectionScopes, invalidateCommittedScopes } from "../helpers/cacheRevisions.js";
import { nodeModelOwners } from "../helpers/nodeOwnership.js";

export function invalidateNodeCache(db) {
  if (db) invalidateCommittedScopes(db, ["nodes"]);
}

function rowToNode(row) {
  if (!row) return null;
  const extra = parseJson(row.data, {});
  return {
    ...extra,
    id: row.id,
    type: row.type,
    name: row.name,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function nodeToRow(n) {
  const { id, type, name, createdAt, updatedAt, ...rest } = n;
  return {
    id,
    type: type ?? null,
    name: name ?? null,
    data: stringifyJson(rest),
    createdAt,
    updatedAt,
  };
}

function upsert(db, n) {
  const r = nodeToRow(n);
  db.run(
    `INSERT INTO providerNodes(id, type, name, data, createdAt, updatedAt)
     VALUES(?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       type=excluded.type, name=excluded.name, data=excluded.data, updatedAt=excluded.updatedAt`,
    [r.id, r.type, r.name, r.data, r.createdAt, r.updatedAt]
  );
}

export async function getProviderNodes(filter = {}) {
  const db = await getAdapter();
  const type = filter.type || null;
  return getScopedCache(db, "nodes").get(["providerNodes", "internal", "list", type], ["nodes"], () =>
    db.all(`SELECT * FROM providerNodes${type ? " WHERE type = ?" : ""}`, type ? [type] : []).map(rowToNode));
}

// Synchronous, uncached read for the writer that owns the transaction.
export function readProviderNode(db, id) {
  return rowToNode(db.get("SELECT * FROM providerNodes WHERE id = ?", [id]));
}

export async function getProviderNodeById(id, snapshot) {
  const db = await getAdapter();
  const read = () => getScopedCache(db, "nodes").get(["providerNodes", "internal", "id", id], ["nodes"], () =>
    readProviderNode(db, id));
  if (!snapshot) return read();
  for (;;) {
    const revision = readScopeRevision(db, ["connectionImport"]);
    const connectionRevision = readScopeRevision(db, [`connections:${id}`]);
    const node = await read();
    if (readScopeRevision(db, ["connectionImport"]) !== revision) continue;
    snapshot.importRevision = revision;
    snapshot.connectionRevision = connectionRevision;
    return node;
  }
}

// Discovery falls back to account labels when an imported node has no
// prefix. Reserve them even for inactive accounts, as for orphan accounts.
function otherOwners(db, id) {
  return db.all(`SELECT id, json_extract(data, '$.prefix') AS prefix FROM providerNodes WHERE id <> ?
    UNION ALL
    SELECT DISTINCT c.provider, json_extract(c.data, '$.providerSpecificData.prefix')
    FROM providerConnections c LEFT JOIN providerNodes n ON n.id = c.provider
    WHERE c.provider <> ? AND COALESCE(json_extract(n.data, '$.prefix'), '') = ''`, [id, id]);
}

// A legacy account label can own declarations only if the pool agrees on
// one label and no other node, account or built-in can claim it.
function modelOwners(db, node, others) {
  let { prefix } = node;
  if (!prefix) {
    const labels = db.all(`SELECT DISTINCT json_extract(data, '$.providerSpecificData.prefix') AS label
      FROM providerConnections WHERE provider = ? AND label IS NOT NULL AND label <> '' LIMIT 2`, [node.id]);
    if (labels.length === 1) prefix = labels[0].label;
  }
  const owners = nodeModelOwners({ id: node.id, prefix }, others);
  return { owners, ownedPrefix: prefix !== node.id && owners.has(prefix) ? prefix : null };
}

function prefixConflict() {
  throw Object.assign(new Error("Provider prefix conflict"), { code: "PROVIDER_PREFIX_CONFLICT" });
}

// Use the indexed providerAlias| range (the next ASCII byte after | is }).
// Check the stored owner too: older keys can contain literal | characters.
function ownerModels(db, owner) {
  const rows = db.all(`SELECT key, value FROM kv WHERE scope = 'customModels' AND key >= ? AND key < ?`,
    [`${owner}|`, `${owner}}`]);
  for (const row of rows) row.value = JSON.parse(row.value);
  return rows.filter(row => row.value.providerAlias === owner);
}

function assertPrefixAvailable(db, prefix, others) {
  if (providerPrefixError(prefix) || prefix !== prefix.trim()
    || others.some(row => row.id === prefix || row.prefix === prefix)
    || db.get("SELECT 1 FROM kv WHERE scope = 'disabledModels' AND key = ?", [prefix])
    || ownerModels(db, prefix).length) prefixConflict();
}

// Prefixes are mutable display names. Move their owned state to the stable
// node ID on rename, so reusing a former prefix cannot inherit it.
function migratePrefix(db, { id, prefix }, scopes) {
  const declarations = ownerModels(db, id);
  const nativeIds = new Set(declarations.map(row => row.value.id));
  const legacy = ownerModels(db, prefix);
  if (legacy.length) {
    const stored = new Map(declarations.map(row => [row.key, row.value]));
    for (const row of legacy) {
      const key = id + row.key.slice(prefix.length);
      const value = { ...row.value, providerAlias: id };
      nativeIds.add(value.id);
      if (stored.has(key)) {
        if (!isDeepStrictEqual(stored.get(key), value)) {
          throw Object.assign(new Error("Conflicting model declarations"), { code: "PROVIDER_MODEL_CONFLICT" });
        }
        db.run("DELETE FROM kv WHERE scope = 'customModels' AND key = ?", [row.key]);
      } else {
        db.run("UPDATE kv SET key = ?, value = ? WHERE scope = 'customModels' AND key = ?",
          [key, stringifyJson(value), row.key]);
      }
    }
    scopes.push("customModels");
  }
  const disabled = key => db.get("SELECT value FROM kv WHERE scope = 'disabledModels' AND key = ?", [key]);
  const previous = disabled(prefix);
  if (previous) {
    const current = disabled(id);
    const ids = new Set([...(current ? JSON.parse(current.value) : []), ...JSON.parse(previous.value)]);
    db.run(`INSERT INTO kv(scope, key, value) VALUES('disabledModels', ?, ?)
      ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`, [id, stringifyJson([...ids])]);
    db.run("DELETE FROM kv WHERE scope = 'disabledModels' AND key = ?", [prefix]);
    scopes.push("disabledModels");
  }
  return nativeIds;
}

// Re-qualify a choice only when the new prefix changes its meaning. A
// native "team/model" must not become "model" when renamed to "team".
function moveSelections(values, id, before, after, nativeIds) {
  const registered = model => nativeIds.has(model);
  return values.map(value => {
    const model = enabledModelId(value, id, before, registered);
    if (!model || model === enabledModelId(value, id, after, registered)) return value;
    const stable = `${id}/${model}`;
    if (!registered(stable)) return stable;
    if (enabledModelId(model, id, after, registered) === model) return model;
    throw Object.assign(new Error("Ambiguous model selection"), { code: "PROVIDER_MODEL_CONFLICT" });
  });
}

function superseded(current, expected, data) {
  if (current.id !== expected.id || current.type !== expected.type || current.createdAt !== expected.createdAt) return true;
  if (!data) return current.updatedAt !== expected.updatedAt;
  // The URL and API type are validated as one decision.
  return Object.keys(data).some(key => current[key] !== expected[key])
    || (Object.hasOwn(data, "apiType") && current.baseUrl !== expected.baseUrl)
    || (Object.hasOwn(data, "baseUrl") && current.apiType !== expected.apiType);
}

function assertCurrent(db, current, { expected, importRevision, connectionRevision, updatedAt }, data) {
  // A destination change or delete must not capture a replacement pool.
  // Disjoint sparse edits still merge with the current row under this lock.
  const changesDestination = !data || (Object.hasOwn(data, "baseUrl") && data.baseUrl !== current.baseUrl)
    || (Object.hasOwn(data, "apiType") && data.apiType !== current.apiType);
  if ((updatedAt !== undefined && current.updatedAt !== updatedAt)
    || (importRevision !== undefined && readScopeRevision(db, ["connectionImport"]) !== importRevision)
    || (changesDestination && connectionRevision !== undefined
      && readScopeRevision(db, [`connections:${current.id}`]) !== connectionRevision)
    || (expected && superseded(current, expected, data))) {
    throw Object.assign(new Error("Provider node changed"), { code: "STALE_PROVIDER_NODE" });
  }
}

function removeNodeSettings(db, id, scopes) {
  const row = db.get("SELECT data FROM settings WHERE id = 1");
  if (!row) return;
  const settings = JSON.parse(row.data);
  let changed = false;
  for (const key of ["providerStrategies", "providerThinking", "providerServiceTier"]) {
    if (settings[key] && Object.hasOwn(settings[key], id)) {
      delete settings[key][id];
      changed = true;
    }
  }
  if (changed) {
    db.run("UPDATE settings SET data = ? WHERE id = 1", [stringifyJson(settings)]);
    scopes.push("settings");
  }
}

// Low-level imports may represent legacy colliding nodes. Management routes
// validate the prefix against built-ins and require a unique reservation.
export async function createProviderNode(data, { checkPrefix = false } = {}) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  const node = {
    id: data.id || uuidv4(), type: data.type, name: data.name, prefix: data.prefix,
    apiType: data.apiType, baseUrl: data.baseUrl, createdAt: now, updatedAt: now,
    ...(data.type === "openai-compatible" ? { forceStream: data.forceStream === true } : {}),
  };
  db.transaction(() => {
    if (db.get("SELECT 1 FROM providerNodes WHERE id = ?", [node.id])) prefixConflict();
    if (checkPrefix) assertPrefixAvailable(db, node.prefix, otherOwners(db, node.id));
    upsert(db, node);
    bumpScopeRevisions(db, ["nodes"]);
  });
  invalidateNodeCache(db);
  return node;
}

export async function updateProviderNode(id, data, snapshot = {}) {
  const db = await getAdapter();
  let result = null;
  let scopes;
  db.transaction(() => {
    const current = readProviderNode(db, id);
    if (!current) return;
    if (Object.hasOwn(PROVIDER_IDENTITIES, id)) prefixConflict();
    assertCurrent(db, current, snapshot, data);
    scopes = ["nodes"];
    let nativeIds, previousPrefix;
    if (Object.hasOwn(data, "prefix") && data.prefix !== current.prefix) {
      const others = otherOwners(db, id);
      previousPrefix = modelOwners(db, current, others).ownedPrefix;
      if (!previousPrefix || data.prefix !== previousPrefix) assertPrefixAvailable(db, data.prefix, others);
      if (previousPrefix) nativeIds = migratePrefix(db, { id, prefix: previousPrefix }, scopes);
      else nativeIds = new Set(ownerModels(db, id).map(row => row.value.id));
    }
    const previous = Date.parse(current.updatedAt);
    const now = Date.now();
    result = { ...current, ...data, id, updatedAt: new Date(previous >= now ? previous + 1 : now).toISOString() };
    if (result.type !== "openai-compatible") delete result.forceStream;
    else if (Object.hasOwn(result, "forceStream")) result.forceStream = result.forceStream === true;
    upsert(db, result);
    if (["name", "prefix", "apiType", "baseUrl", "type", "forceStream"].some(key => Object.hasOwn(data, key))) {
      for (const account of db.all(`SELECT id, data FROM providerConnections WHERE provider = ?`, [id])) {
        const extra = JSON.parse(account.data);
        const providerSpecificData = { ...extra.providerSpecificData };
        if (nativeIds && Array.isArray(providerSpecificData.enabledModels)) {
          providerSpecificData.enabledModels = moveSelections(providerSpecificData.enabledModels, id,
            providerSpecificData.prefix || previousPrefix || id, result.prefix, nativeIds);
        }
        if (result.name !== undefined) providerSpecificData.nodeName = result.name;
        if (result.baseUrl !== undefined) providerSpecificData.baseUrl = result.baseUrl;
        if (result.prefix) providerSpecificData.prefix = result.prefix;
        if (result.type === "openai-compatible") {
          if (result.apiType !== undefined) providerSpecificData.apiType = result.apiType;
          providerSpecificData.forceStream = result.forceStream === true;
        } else {
          delete providerSpecificData.apiType;
          delete providerSpecificData.forceStream;
        }
        // Preserve account credentials, proxy, disabled state and runtime.
        // Fence delayed probes even after an A -> B -> A endpoint edit.
        if (isDeepStrictEqual(providerSpecificData, extra.providerSpecificData)) continue;
        extra.providerSpecificData = providerSpecificData;
        extra.credentialEpoch = uuidv4();
        db.run(`UPDATE providerConnections SET data = ?, updatedAt = ? WHERE id = ?`,
          [stringifyJson(extra), result.updatedAt, account.id]);
      }
      scopes.push(...connectionScopes([id]));
    }
    bumpScopeRevisions(db, scopes);
  });
  if (result) invalidateCommittedScopes(db, scopes);
  return result;
}

export async function deleteProviderNode(id, snapshot = {}) {
  const db = await getAdapter();
  let removed = null;
  let scopes;
  db.transaction(() => {
    removed = readProviderNode(db, id);
    if (!removed) return;
    assertCurrent(db, removed, snapshot);
    const { owners } = modelOwners(db, removed, otherOwners(db, id));
    scopes = ["nodes"];
    if (owners.has(id)) {
      db.run(`DELETE FROM providerConnections WHERE provider = ?`, [id]);
      db.run(`DELETE FROM connectionRuntime WHERE provider = ?`, [id]);
      scopes.push(...connectionScopes([id]), ...connectionScopes([id], true));
      removeNodeSettings(db, id, scopes);
    }
    for (const owner of owners) {
      for (const model of ownerModels(db, owner)) {
        db.run(`DELETE FROM kv WHERE scope = 'customModels' AND key = ?`, [model.key]);
      }
      db.run("DELETE FROM kv WHERE scope = 'disabledModels' AND key = ?", [owner]);
    }
    scopes.push("customModels", "disabledModels");
    db.run(`DELETE FROM providerNodes WHERE id = ?`, [id]);
    bumpScopeRevisions(db, scopes);
  });
  if (removed) invalidateCommittedScopes(db, scopes);
  return removed;
}

// PR 3623: custom-compatible providers expose only configured models.
// The allowlist enforcement lives in src/app/api/v1/models/route.js where
// rawModelIds is initialized as [] for compatible providers and only
// customModels / modelAliases are merged. This helper identifies such nodes.
export function isCustomCompatibleNode(node) {
  return node?.type === "openai-compatible" || node?.type === "anthropic-compatible";
}
