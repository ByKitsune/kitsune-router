import { resolveUsageKey } from "./usageKey.js";

const states = globalThis[Symbol.for("kitsunerouter.db.usageOutbox")] ||= new WeakMap();
const MAX_EVENTS = 100_000;
const MAX_BYTES = 128 * 1024 * 1024;
const MAX_ACTIVE_ADMISSIONS = 256;
const ADMISSION_COMMIT_SIZE = 64;
const ADMISSION_COMMIT_BYTES = 512 * 1024;
const BATCH_SIZE = 20;
const BACKLOG_THRESHOLD = 64;
const BACKLOG_BATCH_SIZE = 128;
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
    commitBatches: 0, groupedReceipts: 0, commitBatchMax: 0, commitFailures: 0,
    projectionBatches: 0, projectionBatchMax: 0,
    maxAdmissions: admissionLimit(process.env.USAGE_ADMISSION_MAX_EVENTS, 4096, MAX_EVENTS),
    maxAdmissionBytes: admissionLimit(process.env.USAGE_ADMISSION_MAX_BYTES, 16 * 1024 * 1024, MAX_BYTES),
    activeAdmissions: 0, admissionBytes: 0, admissionTimer: null, firstAdmission: null, lastAdmission: null,
    admissions: new Map(), identities: new WeakMap(), snapshots: new WeakMap(), pendingCommits: [], closed: false,
  };
  states.set(db, state);
  const close = db.close.bind(db);
  db.close = () => {
    state.stopped = true;
    state.closed = true;
    if (state.admissionTimer) clearImmediate(state.admissionTimer);
    state.admissionTimer = null;
    for (const record of state.pendingCommits.splice(0)) record.reject(closedUsageError(record.eventId));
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

export function hasAcceptedUsage(db, eventId) {
  return Boolean(db.get(`SELECT 1 FROM usageHistory WHERE eventId = ?
    UNION ALL SELECT 1 FROM usageOutbox WHERE eventId = ? LIMIT 1`, [eventId, eventId]));
}

function encodeOutboxRecord(db, state, payload) {
  if (state.closed) throw closedUsageError(payload?.eventId);
  if (typeof payload?.eventId !== "string" || !payload.eventId || payload.eventId.length > 200) throw new TypeError("Invalid usage eventId");
  // Direct producers can supply a frozen quote without going through admission.
  if (payload.apiKey != null) {
    const { apiKey, ...record } = payload;
    payload = Object.assign(record, resolveUsageKey(db, apiKey));
  }
  const serialized = JSON.stringify(payload);
  const bytes = Buffer.byteLength(serialized);
  if (bytes > 256 * 1024) {
    state.rejected++;
    throw Object.assign(new Error("Usage event exceeds durable record limit"), { code: "USAGE_EVENT_TOO_LARGE" });
  }
  return { eventId: payload.eventId, serialized, bytes, acceptedAt: Date.now() };
}

function commitOutboxRecords(db, state, records) {
  const outcomes = db.transaction(() => {
    const limits = db.get(`SELECT
      (SELECT value FROM _meta WHERE key = 'usageOutboxDepth') AS depth,
      (SELECT value FROM _meta WHERE key = 'usageOutboxBytes') AS bytes`);
    let count = Number(limits.depth || 0);
    let storedBytes = Number(limits.bytes || 0);
    return records.map(({ eventId, serialized, bytes, acceptedAt }) => {
      // The pricing pre-check can race another process. Keep both identity
      // checks in the insert under the writer lock. Only re-read duplicates
      // or a full queue so a prior receipt always takes precedence over capacity.
      const full = count >= MAX_EVENTS || storedBytes + bytes > MAX_BYTES;
      const inserted = !full && db.run(`INSERT INTO usageOutbox(eventId, payload, bytes, acceptedAt)
        SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM usageHistory WHERE eventId = ?)
        ON CONFLICT(eventId) DO NOTHING`, [eventId, serialized, bytes, acceptedAt, eventId]);
      if (!inserted || !inserted.changes) {
        if (hasAcceptedUsage(db, eventId)) return { eventId, accepted: true, duplicate: true };
        if (!full) throw new Error("Usage outbox insert was ignored");
        return Object.assign(new Error("Durable usage outbox is full; retry acceptance"), { code: "USAGE_OUTBOX_FULL", eventId });
      }
      count++;
      storedBytes += bytes;
      return { eventId, accepted: true, duplicate: false };
    });
  });
  let accepted = 0;
  for (const outcome of outcomes) {
    if (outcome.accepted) {
      accepted++;
      state[outcome.duplicate ? "duplicates" : "accepted"]++;
    } else state.rejected++;
  }
  if (accepted) {
    state.commitBatches++;
    state.commitBatchMax = Math.max(state.commitBatchMax, accepted);
    if (accepted > 1) state.groupedReceipts += accepted;
    scheduleOutbox(db);
  }
  return outcomes;
}

export function acceptOutbox(db, payload) {
  const state = outboxState(db);
  const [outcome] = commitOutboxRecords(db, state, [encodeOutboxRecord(db, state, payload)]);
  if (!outcome.accepted) throw outcome;
  return outcome;
}

function commitPendingOutbox(db, state) {
  while (state.pendingCommits.length) {
    let count = 0, bytes = 0;
    for (const record of state.pendingCommits) {
      if (count === ADMISSION_COMMIT_SIZE || bytes + record.bytes > ADMISSION_COMMIT_BYTES) break;
      count++;
      bytes += record.bytes;
    }
    const batch = state.pendingCommits.splice(0, count);
    try {
      const outcomes = commitOutboxRecords(db, state, batch);
      for (const [index, record] of batch.entries()) {
        const outcome = outcomes[index];
        if (outcome.accepted) record.resolve(outcome);
        else record.reject(outcome);
      }
    } catch (error) {
      state.commitFailures++;
      for (const record of batch) record.reject(error);
    }
  }
}

export function queueOutboxAcceptance(db, payload) {
  const state = outboxState(db);
  const record = encodeOutboxRecord(db, state, payload);
  // Pricing is already admission-limited. Group records priced in the same
  // turn under one writer lock, but settle receipts only after the commit and
  // any adapter-specific durable flush complete.
  return new Promise((resolve, reject) => {
    state.pendingCommits.push({ ...record, resolve, reject });
    if (state.pendingCommits.length === 1) void Promise.resolve().then(() => commitPendingOutbox(db, state));
  });
}

function visitProjectionRows(rows, started, apply) {
  let bytes = 0;
  let visited = 0;
  for (const row of rows) {
    if (bytes && (bytes + row.bytes > BATCH_BYTES || performance.now() - started >= BATCH_WRITE_MS)) break;
    bytes += row.bytes;
    visited++;
    if (apply(row) === false) break;
  }
  return visited;
}

function hasWriterLock(db) {
  return db.raw?.inTransaction ?? db.raw?.isTransaction;
}

function projectReceipt(db, row, project) {
  const entry = JSON.parse(row.payload);
  // Never consume a damaged receipt under another attempt's identity, even
  // when that other attempt is already present in history.
  if (!row.eventId || entry?.eventId !== row.eventId) throw new Error("Usage receipt identity mismatch");
  const updated = project(entry);
  if (db.run("DELETE FROM usageOutbox WHERE eventId = ?", [row.eventId]).changes !== 1) {
    throw new Error("Usage receipt deletion was ignored");
  }
  return updated;
}

export function projectOutboxBatch(db, { eventId = null, force = false } = {}) {
  const state = outboxState(db);
  const now = Date.now();
  // Honor leases left by older routers during a rolling update. Current
  // projectors select and delete under the same SQLite writer transaction.
  const eligible = `leaseUntil <= ?${force ? "" : " AND nextAttemptAt <= ?"}${eventId ? " AND eventId = ?" : ""}`;
  const params = [now, ...(force ? [] : [now]), ...(eventId ? [eventId] : [])];
  if (!db.get(`SELECT 1 AS ready FROM usageOutbox WHERE ${eligible} LIMIT 1`, params)) return 0;

  let projected = 0;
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
    const fifo = `FROM ${source} WHERE ${eligible} ORDER BY acceptedAt, rowid LIMIT ?`;
    let limit = 1;
    if (!eventId) {
      // Bound the payload read itself, not just the later projection loop.
      // The writer lock keeps the eligible FIFO prefix stable between scans.
      const sizes = db.all(`SELECT bytes ${fifo}`, [...params, BACKLOG_BATCH_SIZE]);
      const maxRows = sizes.length >= BACKLOG_THRESHOLD ? BACKLOG_BATCH_SIZE : BATCH_SIZE;
      let bytes = 0;
      limit = 0;
      for (const row of sizes) {
        if (limit >= maxRows || (limit && bytes + row.bytes > BATCH_BYTES)) break;
        bytes += row.bytes;
        limit++;
      }
      if (!limit) return;
      moreReady = sizes.length > limit || sizes.length === BACKLOG_BATCH_SIZE;
    }
    const rows = db.all(`SELECT eventId, payload, bytes, attempts ${fifo}`, [...params, limit]);
    if (rows.length > 1 && hasWriterLock(db) === true) {
      // Most events complete together. Accumulate the daily totals while the
      // writer owns this batch and flush one summary per touched day.
      try {
        const group = db.transaction(() => state.project(db, project => {
          let updated = 0;
          const visited = visitProjectionRows(rows, started, row => {
            if (projectReceipt(db, row, project)) updated++;
          });
          return { updated, visited };
        }));
        projected = group.updated;
        processed = group.visited;
        moreReady ||= processed < rows.length;
        return;
      } catch (error) {
        // A failed savepoint leaves its siblings queued. An engine rollback
        // can release the outer lock too; that requires retrying the batch.
        if (!hasWriterLock(db)) throw error;
      }
    }

    const visited = visitProjectionRows(rows, performance.now(), row => {
      try {
        // One bad event rolls back to its savepoint without dropping the
        // queued event or losing successfully projected siblings.
        const result = db.transaction(() => state.project(db, project => projectReceipt(db, row, project)));
        if (result) projected++;
        processed++;
      } catch (error) {
        // SQLite may roll back the entire transaction on an engine failure.
        // In particular, never continue writing outside the writer lock.
        if (hasWriterLock(db) === false) throw error;
        retries++;
        const attempts = row.attempts + 1;
        db.run("UPDATE usageOutbox SET attempts = ?, nextAttemptAt = ?, leaseOwner = NULL, leaseUntil = 0, lastError = ? WHERE eventId = ?",
          [attempts, Date.now() + Math.min(60_000, 250 * 2 ** Math.min(attempts, 8)), String(error.code || error.name || "Error").slice(0, 80), row.eventId]);
        if (eventId) { projectionError = error; return false; }
      }
    });
    moreReady ||= visited < rows.length;
  });

  if (processed || retries) {
    state.projectionBatches++;
    state.projectionBatchMax = Math.max(state.projectionBatchMax, processed + retries);
    state.projected += projected;
    state.retries += retries;
    if (projected) {
      try { state.onProjected(); } catch { state.errors++; }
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
    activeAdmissions: state.activeAdmissions, waitingAdmissions: state.admissions.size - state.activeAdmissions,
    admissionBytes: state.admissionBytes,
    commitBatches: state.commitBatches, groupedReceipts: state.groupedReceipts,
    commitBatchMax: state.commitBatchMax, commitFailures: state.commitFailures,
    projectionBatches: state.projectionBatches, projectionBatchMax: state.projectionBatchMax,
    depth: queue.depth, bytes: queue.bytes, failedEvents: queue.failedEvents || 0,
    oldestAgeMs: queue.oldest == null ? 0 : Math.max(0, Date.now() - queue.oldest),
  };
}
