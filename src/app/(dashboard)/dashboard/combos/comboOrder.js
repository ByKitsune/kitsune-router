// Positions are one-based in the final list. Move occurrences, not model IDs:
// repeated models are distinct seats and keep their original relative order.
export function moveSelection(rows, selection, position) {
  if (!selection.size || !Number.isSafeInteger(position) || position < 1 || position > rows.length - selection.size + 1) return rows;
  const ordered = new Array(rows.length);
  const start = position - 1;
  let moved = start;
  let rest = 0;
  // Reserve the target block and fill both runs in one pass. Spreading an
  // arbitrary selection into splice can exceed the engine's argument limit.
  for (const row of rows) {
    if (selection.has(row.id)) ordered[moved++] = row;
    else {
      if (rest === start) rest += selection.size;
      ordered[rest++] = row;
    }
  }
  return moved - start === selection.size ? ordered : rows;
}

// Only authenticated rows can enter the list. Browser storage holds an order
// preference, never names, routes, selections or a source of mutation targets.
export function applyComboOrder(rows, preference) {
  if (!preference) return rows;
  let ids;
  try { ids = JSON.parse(preference); } catch { return rows; }
  if (!Array.isArray(ids)) return rows;
  const remaining = new Map();
  for (const row of rows) remaining.set(String(row.id), row);
  const ordered = [];
  for (const id of ids) {
    const row = remaining.get(id);
    if (row) {
      ordered.push(row);
      remaining.delete(id);
    }
  }
  for (const row of remaining.values()) ordered.push(row);
  return ordered;
}

export function sameMembers(a, b) {
  return a.length === b.length && a.every((model, index) => model === b[index]);
}

export function sameCombo(row, snapshot) {
  return row === snapshot || (row.id === snapshot.id && row.name === snapshot.name && row.kind === snapshot.kind &&
    row.createdAt === snapshot.createdAt && row.updatedAt === snapshot.updatedAt && sameMembers(row.models, snapshot.models));
}
