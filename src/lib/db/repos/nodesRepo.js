import { v4 as uuidv4 } from "uuid";
import { isDeepStrictEqual } from "node:util";
import { PROVIDER_IDENTITIES } from "open-sse/providers/identity.js";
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

export async function getProviderNodeById(id, snapshot) {
  const db = await getAdapter();
  const read = () => getScopedCache(db, "nodes").get(["providerNodes", "internal", "id", id], ["nodes"], () =>
    rowToNode(db.get(`SELECT * FROM providerNodes WHERE id = ?`, [id])));
  if (!snapshot) return read();
  for (;;) {
    const revision = readScopeRevision(db, ["connectionImport"]);
    const node = await read();
    if (readScopeRevision(db, ["connectionImport"]) !== revision) continue;
    snapshot.importRevision = revision;
    return node;
  }
}

// Inactive nodes still reserve their public names. An account without a node
// can also be published under its stored prefix. Never claim either identity.
function otherOwners(db, id) {
  return db.all(`SELECT id, json_extract(data, '$.prefix') AS prefix FROM providerNodes WHERE id <> ?
    UNION ALL
    SELECT DISTINCT provider, json_extract(data, '$.providerSpecificData.prefix') FROM providerConnections
    WHERE provider <> ? AND NOT EXISTS (SELECT 1 FROM providerNodes WHERE id = provider)`, [id, id]);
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
  if (Object.hasOwn(PROVIDER_IDENTITIES, prefix)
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
    if (checkPrefix) {
      if (db.get("SELECT 1 FROM providerNodes WHERE id = ?", [node.id])) prefixConflict();
      assertPrefixAvailable(db, node.prefix, otherOwners(db, node.id));
    }
    upsert(db, node);
    bumpScopeRevisions(db, ["nodes"]);
  });
  invalidateNodeCache(db);
  return node;
}

export async function updateProviderNode(id, data, { expected, importRevision, updatedAt } = {}) {
  const db = await getAdapter();
  let result = null;
  let scopes;
  db.transaction(() => {
    const row = db.get(`SELECT * FROM providerNodes WHERE id = ?`, [id]);
    if (!row) return;
    const current = rowToNode(row);
    if (Object.hasOwn(PROVIDER_IDENTITIES, id)) prefixConflict();
    // Disjoint sparse edits may merge. The URL and API type are one decision:
    // either changing in flight invalidates validation of the other.
    if ((updatedAt !== undefined && current.updatedAt !== updatedAt)
      || (importRevision !== undefined && readScopeRevision(db, ["connectionImport"]) !== importRevision)
      || (expected && (current.type !== expected.type || current.createdAt !== expected.createdAt
        || Object.keys(data).some(key => current[key] !== expected[key])
        || (Object.hasOwn(data, "apiType") && current.baseUrl !== expected.baseUrl)
        || (Object.hasOwn(data, "baseUrl") && current.apiType !== expected.apiType)))) {
      throw Object.assign(new Error("Provider node changed"), { code: "STALE_PROVIDER_NODE" });
    }
    scopes = ["nodes"];
    let nativeIds;
    if (data.prefix && data.prefix !== current.prefix) {
      const others = otherOwners(db, id);
      assertPrefixAvailable(db, data.prefix, others);
      if (current.prefix !== id && nodeModelOwners(current, others).has(current.prefix)) {
        nativeIds = migratePrefix(db, current, scopes);
      }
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
          const route = current.prefix + "/";
          // A declared "team/model" is a native ID, not a prefix to strip.
          providerSpecificData.enabledModels = providerSpecificData.enabledModels.map(value => {
            const model = typeof value === "string" ? value.trim() : "";
            return model.startsWith(route) && !nativeIds.has(model) ? id + model.slice(current.prefix.length) : value;
          });
        }
        for (const [source, target] of [["name", "nodeName"], ["prefix", "prefix"], ["baseUrl", "baseUrl"]]) {
          if (result[source] !== undefined) providerSpecificData[target] = result[source];
        }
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

export async function deleteProviderNode(id) {
  const db = await getAdapter();
  let removed = null;
  let scopes;
  db.transaction(() => {
    const row = db.get(`SELECT * FROM providerNodes WHERE id = ?`, [id]);
    if (!row) return;
    removed = rowToNode(row);
    const owners = nodeModelOwners(removed, otherOwners(db, id));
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
