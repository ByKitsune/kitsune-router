const states = globalThis[Symbol.for("kitsunerouter.db.usageOutbox")] ||= new WeakMap();
const MAX_EVENTS = 100_000;
const MAX_BYTES = 128 * 1024 * 1024;
const MAX_ACTIVE_ADMISSIONS = 256;
const BATCH_SIZE = 20;
const BATCH_BYTES = 256 * 1024;
const BATCH_WRITE_MS = 8;

function admissionLimit(value, fallback, maximum) {
  const limit = Number(value);
  return Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, maximum) : fallback;
}

export function initializeOutbox(db, project, onProjected = () => {}) {
  if (states.has(db)) return states.get(db);
  const state = {
    timer: null, timerDue: 0, stopped: false, project, onProjected,
    accepted: 0, projected: 0, duplicates: 0, retries: 0, rejected: 0, errors: 0,
    maxAdmissions: admissionLimit(process.env.USAGE_ADMISSION_MAX_EVENTS, 4096, MAX_EVENTS),
    maxAdmissionBytes: admissionLimit(process.env.USAGE_ADMISSION_MAX_BYTES, 16 * 1024 * 1024, MAX_BYTES),
    activeAdmissions: 0, admissionBytes: 0, admissionTimer: null, firstAdmission: null, lastAdmission: null,
    admissions: new Map(), identities: new WeakMap(), snapshots: new WeakMap(), closed: false,
  };
  states.set(db, state);
  const close = db.close.bind(db);
  db.close = () => {
    state.stopped = true;
    state.closed = true;
    if (state.admissionTimer) clearImmediate(state.admissionTimer);
    state.admissionTimer = null;
    while (state.firstAdmission) {
      const job = shiftAdmission(state);
      state.admissions.delete(job.id);
      state.admissionBytes -= job.bytes;
      job.reject(closedUsageError(job.id));
    }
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

function closedUsageError(eventId) {
  return Object.assign(new Error("Usage database is closed"), { code: "USAGE_DB_CLOSED", eventId });
}

function shiftAdmission(state) {
  const job = state.firstAdmission;
  state.firstAdmission = job.next;
  if (!state.firstAdmission) state.lastAdmission = null;
  job.next = null;
  return job;
}

async function startAdmission(state, job) {
  state.activeAdmissions++;
  try {
    job.resolve(await job.accept());
  } catch (error) {
    state.errors++;
    job.reject(error);
  } finally {
    state.activeAdmissions--;
    state.admissionBytes -= job.bytes;
    state.admissions.delete(job.id);
    if (state.firstAdmission && !state.admissionTimer) {
      // Yield to request I/O and the projector between waves of priced writes.
      state.admissionTimer = setImmediate(() => {
        state.admissionTimer = null;
        while (state.firstAdmission && state.activeAdmissions < MAX_ACTIVE_ADMISSIONS) {
          void startAdmission(state, shiftAdmission(state));
        }
      });
    }
  }
}

export function admitUsage(state, id, bytes, accept) {
  const previous = state.admissions.get(id);
  if (previous) return previous;
  if (state.closed) throw closedUsageError(id);
  if (state.admissions.size >= state.maxAdmissions || state.admissionBytes + bytes > state.maxAdmissionBytes) {
    state.rejected++;
    throw Object.assign(new Error("Usage acceptance capacity exceeded; retry with the same eventId"), { code: "USAGE_ACCEPT_BUSY", eventId: id });
  }

  let job;
  const operation = new Promise((resolve, reject) => { job = { id, bytes, accept, resolve, reject, next: null }; });
  state.admissions.set(id, operation);
  state.admissionBytes += bytes;
  if (state.activeAdmissions < MAX_ACTIVE_ADMISSIONS && !state.firstAdmission) {
    void startAdmission(state, job);
  } else {
    if (state.lastAdmission) state.lastAdmission.next = job;
    else state.firstAdmission = job;
    state.lastAdmission = job;
  }
  return operation;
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
  if (state.closed) throw closedUsageError(payload?.eventId);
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
  let moreReady = false;
  db.transaction(() => {
    const started = performance.now();
    // SQLite otherwise uses the retry-time range index, sorting the entire
    // ready backlog under the writer lock for each small FIFO batch. The
    // event-specific path already has a unique index lookup.
    const source = eventId ? "usageOutbox" : "usageOutbox INDEXED BY idx_uo_fifo";
    const rows = db.all(`SELECT eventId, payload, bytes, attempts FROM ${source} WHERE ${eligible} ORDER BY acceptedAt, rowid LIMIT ?`,
      [...params, BATCH_SIZE]);
    moreReady = rows.length === BATCH_SIZE;
    let bytes = 0;
    for (const row of rows) {
      if (bytes && (bytes + row.bytes > BATCH_BYTES || performance.now() - started >= BATCH_WRITE_MS)) {
        moreReady = true;
        break;
      }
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
    scheduleOutbox(db, moreReady ? 0 : 25);
  }
  if (projectionError) throw projectionError;
  return processed;
}

export function usageOutboxMetrics(db) {
  const state = outboxState(db);
  // One SQLite snapshot: triggers maintain the two capacity counters; the
  // other gauges use the FIFO and sparse failed-event indexes.
  const queue = db.get(`SELECT
    CAST((SELECT value FROM _meta WHERE key = 'usageOutboxDepth') AS INTEGER) AS depth,
    CAST((SELECT value FROM _meta WHERE key = 'usageOutboxBytes') AS INTEGER) AS bytes,
    (SELECT MIN(acceptedAt) FROM usageOutbox) AS oldest,
    (SELECT COUNT(*) FROM usageOutbox WHERE attempts > 0) AS failedEvents`);
  return {
    accepted: state.accepted, projected: state.projected, duplicates: state.duplicates, retries: state.retries,
    errors: state.errors, rejected: state.rejected, accepting: state.admissions.size,
    activeAdmissions: state.activeAdmissions, admissionBytes: state.admissionBytes,
    depth: queue.depth, bytes: queue.bytes, failedEvents: queue.failedEvents || 0,
    oldestAgeMs: queue.oldest == null ? 0 : Math.max(0, Date.now() - queue.oldest),
  };
}
