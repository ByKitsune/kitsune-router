const states = globalThis[Symbol.for("kitsunerouter.db.usageOutbox")] ||= new WeakMap();
const MAX_EVENTS = 100_000;
const MAX_BYTES = 128 * 1024 * 1024;
const BATCH_SIZE = 20;
const BATCH_BYTES = 256 * 1024;
const BATCH_WRITE_MS = 8;

export function initializeOutbox(db, project, onProjected = () => {}) {
  if (states.has(db)) return states.get(db);
  const state = {
    timer: null, timerDue: 0, stopped: false, project, onProjected,
    accepted: 0, projected: 0, duplicates: 0, retries: 0, rejected: 0, errors: 0,
    accepting: new Set(), admissions: new Map(), identities: new WeakMap(), snapshots: new WeakMap(), closed: false,
  };
  states.set(db, state);
  const close = db.close.bind(db);
  db.close = () => {
    state.stopped = true;
    state.closed = true;
    if (state.timer) { clearTimeout(state.timer); state.timer = null; }
    return close();
  };
  scheduleOutbox(db, 0);
  return state;
}

export function outboxState(db) {
  const state = states.get(db);
  if (!state) throw new Error("Usage persistence is not initialized");
  return state;
}

export function scheduleOutbox(db, delayMs = 25) {
  const state = outboxState(db);
  if (state.stopped) return;
  const due = performance.now() + delayMs;
  if (state.timer && state.timerDue <= due) return;
  if (state.timer) clearTimeout(state.timer);
  state.timerDue = due;
  state.timer = setTimeout(() => {
    state.timer = null;
    try { projectOutboxBatch(db); }
    catch { state.errors++; }
    if (!state.stopped) scheduleOutbox(db, 1000);
  }, delayMs);
  state.timer.unref?.();
}

export function acceptOutbox(db, payload) {
  const state = outboxState(db);
  if (state.closed) throw Object.assign(new Error("Usage database is closed"), { code: "USAGE_DB_CLOSED" });
  if (typeof payload?.eventId !== "string" || !payload.eventId || payload.eventId.length > 200) throw new TypeError("Invalid usage eventId");
  const serialized = JSON.stringify(payload);
  const bytes = Buffer.byteLength(serialized);
  if (bytes > 256 * 1024) {
    state.rejected++;
    throw Object.assign(new Error("Usage event exceeds durable record limit"), { code: "USAGE_EVENT_TOO_LARGE" });
  }
  let duplicate = false;
  db.transaction(() => {
    if (db.get("SELECT id FROM usageHistory WHERE eventId = ?", [payload.eventId])
      || db.get("SELECT eventId FROM usageOutbox WHERE eventId = ?", [payload.eventId])) { duplicate = true; return; }
    const count = Number(db.get("SELECT value FROM _meta WHERE key = 'usageOutboxDepth'")?.value || 0);
    const storedBytes = Number(db.get("SELECT value FROM _meta WHERE key = 'usageOutboxBytes'")?.value || 0);
    if (count >= MAX_EVENTS || storedBytes + bytes > MAX_BYTES) {
      state.rejected++;
      throw Object.assign(new Error("Durable usage outbox is full; retry acceptance"), { code: "USAGE_OUTBOX_FULL" });
    }
    db.run("INSERT INTO usageOutbox(eventId, payload, bytes, acceptedAt) VALUES(?, ?, ?, ?)",
      [payload.eventId, serialized, bytes, Date.now()]);
  });
  db.flushDurable?.();
  state[duplicate ? "duplicates" : "accepted"]++;
  scheduleOutbox(db);
  return { eventId: payload.eventId, accepted: true, duplicate };
}

export function projectOutboxBatch(db, { eventId = null, force = false } = {}) {
  const state = outboxState(db);
  const now = Date.now();
  // Honor leases left by older routers during a rolling update. Current
  // projectors select and delete under the same SQLite writer transaction.
  const eligible = `leaseUntil <= ?${force ? "" : " AND nextAttemptAt <= ?"}${eventId ? " AND eventId = ?" : ""}`;
  const params = [now, ...(force ? [] : [now]), ...(eventId ? [eventId] : [])];
  if (!db.get(`SELECT 1 AS ready FROM usageOutbox WHERE ${eligible} LIMIT 1`, params)) return 0;

  const results = [];
  let processed = 0;
  let retries = 0;
  let projectionError;
  db.transaction(() => {
    const started = performance.now();
    const rows = db.all(`SELECT eventId, payload, bytes, attempts FROM usageOutbox WHERE ${eligible} ORDER BY acceptedAt, rowid LIMIT ?`,
      [...params, BATCH_SIZE]);
    let bytes = 0;
    for (const row of rows) {
      if (bytes && (bytes + row.bytes > BATCH_BYTES || performance.now() - started >= BATCH_WRITE_MS)) break;
      bytes += row.bytes;
      try {
        // One bad event rolls back to its savepoint without dropping the
        // queued event or losing successfully projected siblings.
        const result = db.transaction(() => {
          const projected = state.project(db, JSON.parse(row.payload));
          db.run("DELETE FROM usageOutbox WHERE eventId = ?", [row.eventId]);
          return projected;
        });
        if (result) results.push(result);
        processed++;
      } catch (error) {
        // SQLite may roll back the entire transaction on an engine failure.
        // In particular, never continue writing outside the writer lock.
        if (db.raw?.inTransaction === false || db.raw?.isTransaction === false) throw error;
        retries++;
        const attempts = row.attempts + 1;
        db.run("UPDATE usageOutbox SET attempts = ?, nextAttemptAt = ?, leaseOwner = NULL, leaseUntil = 0, lastError = ? WHERE eventId = ?",
          [attempts, Date.now() + Math.min(60_000, 250 * 2 ** Math.min(attempts, 8)), String(error.code || error.name || "Error").slice(0, 80), row.eventId]);
        if (eventId) { projectionError = error; break; }
      }
    }
  });

  if (processed || retries) {
    db.flushDurable?.();
    state.projected += results.length;
    state.retries += retries;
    for (const result of results) {
      try { state.onProjected(result); } catch { state.errors++; }
    }
    scheduleOutbox(db, 25);
  }
  if (projectionError) throw projectionError;
  return processed;
}

export function usageOutboxMetrics(db) {
  const state = outboxState(db);
  const queue = db.get("SELECT COUNT(*) AS depth, COALESCE(SUM(bytes), 0) AS bytes, MIN(acceptedAt) AS oldest, SUM(CASE WHEN attempts > 0 THEN 1 ELSE 0 END) AS failedEvents FROM usageOutbox");
  return {
    accepted: state.accepted, projected: state.projected, duplicates: state.duplicates, retries: state.retries,
    errors: state.errors, rejected: state.rejected, accepting: state.accepting.size,
    depth: queue.depth, bytes: queue.bytes, failedEvents: queue.failedEvents || 0,
    oldestAgeMs: queue.oldest == null ? 0 : Math.max(0, Date.now() - queue.oldest),
  };
}
