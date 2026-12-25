// A rule may turn a saver off for a workload. It cannot opt a caller into
// a disabled service, override the inbound opt-out or relax another rule.
export const TOKEN_SAVERS = Object.freeze({ rtk: "RTK", headroom: "Headroom", caveman: "Caveman", ponytail: "Ponytail", pxpipe: "PXPIPE" });

export function validComboSaverRules(rules) {
  if (!Array.isArray(rules) || rules.length > 128) return false;
  const names = new Set();
  let members = 0;
  for (const rule of rules) {
    if (!rule || typeof rule !== "object" || Object.keys(rule).length !== 3) return false;
    const { name, comboIds, skip } = rule;
    if (typeof name !== "string" || !name || name.length > 64 || name !== name.trim() ||
      /[\u0000-\u001f\u007f]/.test(name) || names.has(name)) return false;
    names.add(name);
    if (!Array.isArray(comboIds) || !comboIds.length || (members += comboIds.length) > 1024 ||
      new Set(comboIds).size !== comboIds.length || comboIds.some(id => typeof id !== "string" || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(id))) return false;
    if (!Array.isArray(skip) || !skip.length || skip.length > 5 || new Set(skip).size !== skip.length ||
      skip.some(key => typeof key !== "string" || !Object.hasOwn(TOKEN_SAVERS, key))) return false;
  }
  return true;
}

// IDs survive renames. An unrelated combo reusing an old name never inherits
// the old rule. The server captures IDs while reading each combo's members.
export function excludedTokenSavers(rules, names, ids) {
  if (!ids || !names?.length) return null;
  let excluded = null;
  for (const rule of rules) {
    if (!names.some(name => rule.comboIds.includes(ids.get(name)))) continue;
    excluded ??= new Set();
    for (const saver of rule.skip) excluded.add(saver);
  }
  return excluded;
}
