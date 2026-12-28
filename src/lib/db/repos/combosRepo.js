import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { getScopedCache } from "../helpers/scopedCache.js";
import { bumpScopeRevisions, invalidateCommittedScopes } from "../helpers/cacheRevisions.js";

export function invalidateComboCache(db) {
  if (db) invalidateCommittedScopes(db, ["combos"]);
}

function rowToCombo(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    models: parseJson(row.models, []),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export async function getCombos() {
  const db = await getAdapter();
  return getScopedCache(db, "combos").get(["combos", "internal", "list"], ["combos"], () =>
    db.all(`SELECT * FROM combos ORDER BY createdAt ASC`).map(rowToCombo));
}

export async function getComboById(id) {
  const db = await getAdapter();
  return getScopedCache(db, "combos").get(["combos", "internal", "id", id], ["combos"], () =>
    rowToCombo(db.get(`SELECT * FROM combos WHERE id = ?`, [id])));
}

export async function getComboByName(name) {
  const db = await getAdapter();
  return getScopedCache(db, "combos").get(["combos", "internal", "name", name], ["combos"], () =>
    rowToCombo(db.get(`SELECT * FROM combos WHERE name = ?`, [name])));
}

function checkName(db, name, id) {
  const existing = db.get("SELECT id FROM combos WHERE name = ? LIMIT 1", [name]);
  if (existing && String(existing.id) !== String(id)) {
    throw Object.assign(new Error("Combo name already exists"), { code: "COMBO_SETTINGS_CONFLICT" });
  }
}

function nextVersion(previous, now = Date.now()) {
  const before = Date.parse(previous);
  return new Date(before >= now ? before + 1 : now).toISOString();
}

function assertCurrent(row, expected) {
  if (expected && (row.name !== expected.name || row.createdAt !== expected.createdAt || row.updatedAt !== expected.updatedAt)) {
    throw Object.assign(new Error("Combo changed"), { code: "COMBO_CHANGED" });
  }
}

function checkPreset(db, name) {
  const settings = parseJson(db.get("SELECT data FROM settings WHERE id = 1")?.data);
  if (db.get("SELECT 1 FROM kv WHERE scope = 'modelAliases' AND key = ?", [name]) ||
      [settings?.comboStrategies, settings?.comboAttemptBudget].some(map => map && Object.hasOwn(map, name))) {
    throw Object.assign(new Error("Name is already in use"), { code: "COMBO_PRESET_CONFLICT" });
  }
}

function rewriteReferences(db, row, nextName, updatedAt) {
  const deleting = nextName === null;
  const inUse = () => {
    throw Object.assign(new Error("Remove this combo from other routes before deleting it."), { code: "COMBO_IN_USE" });
  };
  // An unqualified name denotes a nested combo. A provider/model that just
  // happens to share the final segment is not a reference to this row.
  const rewriteList = (list, legacyKey) => {
    if (!Array.isArray(list)) return false;
    let changed = false;
    for (let i = 0; i < list.length; i++) {
      const entry = list[i];
      const value = typeof entry === "string" ? entry : entry?.[legacyKey];
      if (typeof value !== "string" || value.trim() !== row.name) continue;
      if (deleting) inUse();
      list[i] = typeof entry === "string" ? nextName : { ...entry, [legacyKey]: nextName };
      changed = true;
    }
    return changed;
  };
  for (const parent of db.all("SELECT id, models, updatedAt FROM combos WHERE id <> ? AND instr(models, ?) > 0", [row.id, row.name])) {
    const models = parseJson(parent.models);
    if (rewriteList(models, "fullModel")) {
      const version = nextVersion(parent.updatedAt, Date.parse(updatedAt));
      db.run("UPDATE combos SET models = ?, updatedAt = ? WHERE id = ?", [stringifyJson(models), version, parent.id]);
    }
  }

  const settings = parseJson(db.get("SELECT data FROM settings WHERE id = 1")?.data);
  if (!settings) return;
  let changed = false;
  for (const key of ["comboStrategies", "comboAttemptBudget"]) {
    const map = settings[key];
    if (!map || typeof map !== "object" || Array.isArray(map)) continue;
    if (!deleting && Object.hasOwn(map, nextName)) {
      throw Object.assign(new Error("The new name already has routing settings."), { code: "COMBO_SETTINGS_CONFLICT" });
    }
    if (!Object.hasOwn(map, row.name)) continue;
    if (!deleting) Object.defineProperty(map, nextName, { value: map[row.name], enumerable: true });
    delete map[row.name];
    changed = true;
  }
  for (const config of Object.values(settings.comboStrategies || {})) {
    if (config?.judgeModel !== row.name) continue;
    if (deleting) inUse();
    config.judgeModel = nextName;
    changed = true;
  }
  for (const pool of Object.values(settings.capacityAdapter || {})) {
    if (rewriteList(Array.isArray(pool) ? pool : pool?.models, "model")) changed = true;
  }
  const rules = settings.comboTokenSaverRules;
  if (deleting && Array.isArray(rules) && rules.some(rule => rule.comboIds.includes(row.id))) {
    settings.comboTokenSaverRules = rules.map(rule => ({
      ...rule, comboIds: rule.comboIds.filter(comboId => comboId !== row.id),
    })).filter(rule => rule.comboIds.length);
    changed = true;
  }
  if (changed) {
    db.run("UPDATE settings SET data = ? WHERE id = 1", [stringifyJson(settings)]);
    bumpScopeRevisions(db, ["settings"]);
  }
}

export async function createCombo(data, { preset = false } = {}) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  const combo = {
    id: uuidv4(), name: data.name, kind: data.kind || null,
    models: data.models || [], createdAt: now, updatedAt: now,
  };
  db.transaction(() => {
    checkName(db, combo.name, combo.id);
    if (preset) checkPreset(db, combo.name);
    db.run(`INSERT INTO combos(id, name, kind, models, createdAt, updatedAt) VALUES(?, ?, ?, ?, ?, ?)`,
      [combo.id, combo.name, combo.kind, stringifyJson(combo.models), combo.createdAt, combo.updatedAt]);
    bumpScopeRevisions(db, ["combos"]);
  });
  invalidateComboCache(db);
  return combo;
}

export async function updateCombo(id, data, { expected } = {}) {
  const db = await getAdapter();
  let result = null;
  db.transaction(() => {
    const row = db.get(`SELECT * FROM combos WHERE id = ?`, [id]);
    if (!row) return;
    assertCurrent(row, expected);
    result = rowToCombo(row);
    for (const key of ["name", "models", "kind"]) if (Object.hasOwn(data, key)) result[key] = data[key];
    result.updatedAt = nextVersion(row.updatedAt);
    if (row.name !== result.name) {
      checkName(db, result.name, row.id);
      rewriteReferences(db, row, result.name, result.updatedAt);
    }
    db.run(`UPDATE combos SET name = ?, kind = ?, models = ?, updatedAt = ? WHERE id = ?`,
      [result.name, result.kind, stringifyJson(result.models || []), result.updatedAt, id]);
    bumpScopeRevisions(db, ["combos"]);
  });
  if (result) invalidateComboCache(db);
  return result;
}

export async function deleteCombo(id, { expected } = {}) {
  const db = await getAdapter();
  let removed = false;
  db.transaction(() => {
    const row = db.get("SELECT id, name, createdAt, updatedAt FROM combos WHERE id = ?", [id]);
    if (!row) return;
    assertCurrent(row, expected);
    rewriteReferences(db, row, null);
    removed = (db.run("DELETE FROM combos WHERE id = ?", [id])?.changes ?? 0) > 0;
    bumpScopeRevisions(db, ["combos"]);
  });
  if (removed) invalidateComboCache(db);
  return removed;
}
