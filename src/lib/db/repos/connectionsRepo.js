import { v4 as uuidv4 } from "uuid";
import { getAdapter, getAdapterSync } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { getScopedCache, readScopeRevision } from "../helpers/scopedCache.js";
import { bumpScopeRevisions, connectionScopes } from "../helpers/cacheRevisions.js";
import { isOpenAICompatibleProvider } from "../../../shared/constants/providerNodeTypes.js";
import { claudeAccessDetails, savedClaudeAccessRestriction } from "../../../../open-sse/services/claudeAccountPolicy.js";
import { providerAccessDetails } from "../../../../open-sse/services/providerAccess.js";

const RUNTIME_FIELDS = new Set(["lastUsedAt", "consecutiveUseCount"]);

const OPTIONAL_FIELDS = [
  "displayName", "email", "globalPriority", "defaultModel", "quotaCaps", "pausedUntil",
  "accessToken", "refreshToken", "expiresAt", "tokenType",
  "scope", "projectId", "apiKey", "testStatus",
  "lastTested", "lastError", "lastErrorAt", "rateLimitedUntil", "expiresIn", "errorCode",
  "consecutiveUseCount", "idToken", "lastRefreshAt",
];

const MODEL_LOCK_PREFIX = "modelLock_";
const CODEX_QUOTA_EVIDENCE_PREFIX = "codexQuotaLock_";
const HEALTH_FIELDS = ["testStatus", "lastError", "lastErrorAt", "errorCode", "backoffLevel", "rateLimitedUntil"];

function isNewProof(value, previous) {
  return typeof value === "string" && value.trim() !== "" && value.trim() !== String(previous ?? "").trim();
}

// Exported for unit tests (pure function, no DB access).
export function resetHealthStateOnActivation(existing, patch, { replacingCredential = false } = {}) {
  const decision = providerAccessDetails(existing?.providerAccessFailure, existing?.provider);
  const restriction = savedClaudeAccessRestriction(existing);
  // Some imported rows predate the structured access reason. A health write
  // or manual toggle must not turn absence of that metadata into permission.
  const legacyHold = existing?.testStatus === "restricted" || existing?.testStatus === "needs_reauth";
  if (decision || restriction || legacyHold) {
    // Replacing an expired credential and releasing a provider-imposed hold
    // are different operations. A grant cannot clear an account restriction.
    const claude = restriction && claudeAccessDetails(restriction);
    const blocked = decision?.status === 403 ? decision : claude || decision || {
      status: existing.testStatus === "restricted" ? 403 : 401,
      message: existing.lastError,
    };
    if (!replacingCredential || blocked.status !== 401) {
      return { ...patch, isActive: false,
        ...(decision && { providerAccessFailure: decision.providerAccessFailure }),
        ...(restriction && { claudeAccessFailure: restriction }),
        testStatus: blocked.status === 401 ? "needs_reauth" : "restricted",
        lastError: blocked.message, errorCode: blocked.status, lastErrorAt: existing.lastErrorAt };
    }
    patch = { ...patch, ...(decision && { providerAccessFailure: null }), ...(restriction && { claudeAccessFailure: null }),
      ...(existing.authType === "oauth" && { isActive: patch.isActive !== false }),
      testStatus: patch.testStatus === "active" ? "active" : "unknown", lastError: null, errorCode: null, lastErrorAt: null };
  }
  if (patch?.testStatus !== "active") return patch;

  // A model-specific release is not a credential reactivation. Do not let
  // clearing one cooldown implicitly remove the other models (or a later
  // account-wide deadline) and their diagnostics.
  const scoped = Object.keys(patch).some(key => key.startsWith(MODEL_LOCK_PREFIX));
  const now = Date.now();
  if (scoped && existing && (new Date(existing.rateLimitedUntil).getTime() > now
    || existing.testStatus === "needs_reauth" || existing.testStatus === "restricted"
    || Object.keys(existing).some(key => key.startsWith(MODEL_LOCK_PREFIX)
      && new Date(Object.hasOwn(patch, key) ? patch[key] : existing[key]).getTime() > now))) {
    return Object.fromEntries(Object.entries(patch).filter(([field]) => !HEALTH_FIELDS.includes(field)));
  }

  const normalized = {
    ...patch,
    testStatus: "active",
    lastError: Object.hasOwn(patch, "lastError") ? patch.lastError : null,
    lastErrorAt: Object.hasOwn(patch, "lastErrorAt") ? patch.lastErrorAt : null,
    errorCode: null,
    rateLimitedUntil: null,
    backoffLevel: 0,
  };

  if (scoped) return normalized;

  // Preserve far-future operator kill-switches as well as long provider
  // resets on an explicit credential reactivation (9router #4250).
  const MANUAL_LOCK_MS = 24 * 60 * 60 * 1000;
  for (const key of Object.keys(existing || {})) {
    if (!key.startsWith(MODEL_LOCK_PREFIX)) continue;
    const until = new Date(existing[key]).getTime();
    if (Number.isFinite(until) && until - now > MANUAL_LOCK_MS) {
      normalized[key] = existing[key];
    } else {
      normalized[key] = null;
    }
  }

  return normalized;
}

function rowToConn(row) {
  if (!row) return null;
  const extra = parseJson(row.data, {});
  return {
    ...extra,
    id: row.id,
    provider: row.provider,
    authType: row.authType,
    name: row.name,
    email: row.email,
    priority: row.priority,
    isActive: row.isActive === 1 || row.isActive === true,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function connToRow(c) {
  const { id, provider, authType, name, email, priority, isActive, createdAt, updatedAt, ...rest } = c;
  return {
    id,
    provider,
    authType,
    name: name ?? null,
    email: email ?? null,
    priority: priority ?? null,
    isActive: isActive === false ? 0 : 1,
    data: stringifyJson(rest),
    createdAt,
    updatedAt,
  };
}

function upsert(db, c, previous = null) {
  // Node policy is not an account override. Resolve it under the write lock,
  // including when an editor echoes metadata fetched before a node edit.
  if (isOpenAICompatibleProvider(c.provider) &&
      (previous?.provider !== c.provider || previous.providerSpecificData !== c.providerSpecificData)) {
    const row = db.get("SELECT data FROM providerNodes WHERE id = ? AND type = 'openai-compatible'", [c.provider]);
    const forceStream = parseJson(row?.data)?.forceStream === true;
    if (c.providerSpecificData?.forceStream !== forceStream) {
      c.providerSpecificData = { ...c.providerSpecificData, forceStream };
    }
  }
  const r = connToRow(c);
  db.run(
    `INSERT INTO providerConnections(id, provider, authType, name, email, priority, isActive, data, createdAt, updatedAt)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       provider=excluded.provider, authType=excluded.authType, name=excluded.name,
       email=excluded.email, priority=excluded.priority, isActive=excluded.isActive,
       data=excluded.data, updatedAt=excluded.updatedAt`,
    [r.id, r.provider, r.authType, r.name, r.email, r.priority, r.isActive, r.data, r.createdAt, r.updatedAt]
  );
  db.run(`DELETE FROM connectionRuntime WHERE connectionId = ?`, [c.id]);
  bumpScopeRevisions(db, connectionScopes([c.provider]));
}

function deriveConnectionName(data, fallbackName) {
  if (data.provider === "github") {
    return data.providerSpecificData?.githubLogin
      || data.providerSpecificData?.githubEmail
      || data.email
      || data.providerSpecificData?.githubName
      || fallbackName;
  }
  return fallbackName;
}

export function invalidateConnectionCache() {
  try {
    const db = getAdapterSync();
    getScopedCache(db, "connections").invalidate();
    getScopedCache(db, "connectionViews").invalidate();
  } catch {}
}

function invalidateProviders(db, providers, runtime = false) {
  const scopes = connectionScopes(providers, runtime);
  if (!runtime) getScopedCache(db, "connections").invalidate(scopes);
  getScopedCache(db, "connectionViews").invalidate(scopes);
}

// Preserve the existing fallback for missing/zero priorities. Both reads and
// moves use rowid as the stable input order for equal priorities, regardless
// of which provider/activation index SQLite chooses.
function comparePriority(a, b) {
  return (a.priority || 999) - (b.priority || 999);
}

export async function getProviderConnections(filter = {}, selection = null) {
  const db = await getAdapter();
  const provider = filter.provider || null;
  const active = filter.isActive === undefined ? null : Boolean(filter.isActive);
  const descriptor = ["providerConnections", "internal", "list", provider, active];
  const scopes = provider ? ["connectionImport", `connections:${provider}`] : ["connectionImport", "connections"];
  const runtimeScopes = provider ? [`connectionRuntime:${provider}`] : ["connectionRuntime"];
  const { rows, importRevision, revision } = await getScopedCache(db, "connectionViews").get(descriptor, [...scopes, ...runtimeScopes], async () => {
    const base = await getScopedCache(db, "connections").get(descriptor, scopes, () => {
      const where = [];
      const params = [];
      if (provider) { where.push("provider = ?"); params.push(provider); }
      if (active !== null) { where.push("isActive = ?"); params.push(active ? 1 : 0); }
      const rows = db.all(`SELECT * FROM providerConnections${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY rowid`, params);
      return rows.map(rowToConn).sort(comparePriority);
    });
    const runtime = db.all(`SELECT connectionId, data, updatedAt FROM connectionRuntime${provider ? " WHERE provider = ?" : ""}`, provider ? [provider] : []);
    const byId = new Map(runtime.map(row => [row.connectionId, row]));
    const rows = base.map(connection => {
      const row = byId.get(connection.id);
      return row ? withRuntime(connection, row) : connection;
    });
    return { rows, importRevision: readScopeRevision(db, ["connectionImport"]), revision: readScopeRevision(db, scopes) };
  });
  // Capture the revision of the actual immutable view, not a separate read
  // after an import. Rotation counters do not supersede a routed attempt.
  if (selection) {
    selection.importRevision = importRevision;
    selection.isCurrent = () => readScopeRevision(db, scopes) === revision;
  }
  return rows;
}

export async function getProviderConnectionHealth() {
  const db = await getAdapter();
  // Last-used timestamps and round-robin counters do not change readiness.
  // Retain only the fields needed by the public probe and evaluate lock expiry
  // on every call, including when the connection configuration stays warm.
  const summary = await getScopedCache(db, "connectionHealth").get(
    ["providerConnectionHealth"], ["connectionImport", "connections"], () => {
      const rows = db.all("SELECT data FROM providerConnections");
      const lockDeadlines = [];
      let needsReauth = 0;
      for (const row of rows) {
        const data = parseJson(row.data);
        if (!data || typeof data !== "object") continue;
        if (data.testStatus === "needs_reauth") needsReauth++;
        let deadline = -Infinity;
        for (const [field, value] of Object.entries(data)) {
          if ((field !== "rateLimitedUntil" && field !== "pausedUntil" && !field.startsWith(MODEL_LOCK_PREFIX))
            || (typeof value !== "number" && typeof value !== "string")) continue;
          const until = new Date(value).getTime();
          if (Number.isFinite(until) && until > deadline) deadline = until;
        }
        if (deadline > -Infinity) lockDeadlines.push(deadline);
      }
      return { accounts: rows.length, needsReauth, lockDeadlines };
    },
  );
  const now = Date.now();
  let locked = 0;
  for (const deadline of summary.lockDeadlines) {
    if (deadline > now) locked++;
  }
  return { accounts: summary.accounts, needsReauth: summary.needsReauth, locked };
}

function withRuntime(connection, runtime) {
  return { ...connection, ...parseJson(runtime.data, {}),
    updatedAt: !connection.updatedAt || runtime.updatedAt > connection.updatedAt ? runtime.updatedAt : connection.updatedAt };
}

function readConnection(db, id) {
  const connection = rowToConn(db.get(`SELECT * FROM providerConnections WHERE id = ?`, [id]));
  if (!connection) return null;
  const runtime = db.get(`SELECT data, updatedAt FROM connectionRuntime WHERE connectionId = ?`, [id]);
  return runtime ? withRuntime(connection, runtime) : connection;
}

export async function getProviderConnectionById(id) {
  const db = await getAdapter();
  for (;;) {
    const revision = readScopeRevision(db, ["connectionImport"]);
    const connection = readConnection(db, id);
    if (readScopeRevision(db, ["connectionImport"]) !== revision) continue;
    if (connection) Object.defineProperty(connection, "_writeFence", { value: { importRevision: revision, connection: structuredClone(connection) } });
    return connection;
  }
}

// Internal sync reorder — must be called INSIDE a transaction.
//
// Normalizes priorities to a contiguous 1..N after a DELETE or an explicit
// reorder, so gaps don't accumulate over time.
//
// Deliberately NOT called on insert: a new connection already gets
// MAX(priority)+1, which sorts after every existing row, so the order is
// identical with or without the rewrite. Skipping it there is what makes
// import O(1) per key instead of O(pool) — see createProviderConnection.
function reorderInTx(db, providerId) {
  const list = db.all(`SELECT * FROM providerConnections WHERE provider = ?`, [providerId]).map(rowToConn);
  list.sort((a, b) => {
    const pDiff = (a.priority || 0) - (b.priority || 0);
    if (pDiff !== 0) return pDiff;
    return new Date(b.updatedAt || 0) - new Date(a.updatedAt || 0);
  });
  writePriorities(db, list);
}

function writePriorities(db, list) {
  list.forEach((c, i) => {
    const want = i + 1;
    if (c.priority !== want) {
      db.run(`UPDATE providerConnections SET priority = ? WHERE id = ?`, [want, c.id]);
    }
  });
}

// Check the exact edge the operator saw under the same write lock as the
// swap. An overlapping move or replay must not move the account a second time.
export async function moveProviderConnection(id, { provider, direction, neighborId }) {
  const db = await getAdapter();
  const result = db.transaction(() => {
    const owner = db.get("SELECT provider FROM providerConnections WHERE id = ?", [id]);
    if (!owner) return null;
    if (owner.provider !== provider) return { stale: true };

    // No credential JSON or runtime state is needed. Only changed ranks are
    // written (two for a normalized pool; ties/gaps are resolved in GET order).
    const rows = db.all("SELECT id, priority FROM providerConnections WHERE provider = ? ORDER BY rowid", [provider]);
    rows.sort(comparePriority);
    const index = rows.findIndex(row => row.id === id);
    const target = index + (direction === "up" ? -1 : 1);
    if (rows[target]?.id !== neighborId) return { stale: true };

    [rows[index], rows[target]] = [rows[target], rows[index]];
    writePriorities(db, rows);
    bumpScopeRevisions(db, connectionScopes([provider]));
    return {
      connection: { id, priority: target + 1 },
      neighbor: { id: neighborId, priority: index + 1 },
    };
  });
  if (result?.connection) invalidateProviders(db, [provider]);
  return result;
}

export async function createProviderConnection(data) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  let result;

  db.transaction(() => {
    // apikey connections are deduped by name and need only the current max
    // priority, so query for those directly instead of loading the whole pool
    // (O(pool) per key — the other half of the import cost in #4311). The oauth
    // branch below still scans, because its identity rules compare fields
    // inside providerSpecificData and have no single-column equivalent.
    const isApikey = data.authType === "apikey" && !!data.name;
    const all = isApikey
      ? db.all(
          `SELECT * FROM providerConnections WHERE provider = ? AND authType = ? AND name = ?`,
          [data.provider, "apikey", data.name]
        ).map(rowToConn)
      : db.all(`SELECT * FROM providerConnections WHERE provider = ?`, [data.provider]).map(rowToConn);
    // Named API keys already supply their label; counting every existing
    // provider row here made an otherwise indexed bulk insert quadratic.
    const poolSize = isApikey ? 0 : all.length;

    let existing = null;
    if (data.authType === "oauth" && data.email) {
      const incomingUsername = data.providerSpecificData?.username;
      const incomingWs = data.providerSpecificData?.chatgptAccountId;
      existing = all.find(c => {
        if (c.authType !== "oauth" || c.email !== data.email) return false;

        // Codex/OpenAI can issue multiple OAuth grants for the same email.
        // Refresh tokens are rotated single-use; collapsing a new login onto an
        // existing bare-email row overwrites the first account's token pair and
        // makes it look "invalid" after adding a second account. Only update an
        // existing Codex row when both rows expose the same ChatGPT account ID.
        if (data.provider === "codex") {
          const existingWs = c.providerSpecificData?.chatgptAccountId;
          return !!incomingWs && !!existingWs && incomingWs === existingWs;
        }

        // Workspace providers use workspace ID when both sides have it
        const existingWs = c.providerSpecificData?.chatgptAccountId;
        if (incomingWs && existingWs) return incomingWs === existingWs;
        if (incomingWs && !existingWs) return false;
        if (!incomingWs && existingWs) return false;
        // Non-workspace providers: match on (email + username) so cross-IdP
        // accounts don't overwrite each other. Require username on both sides
        // — if only one side has it, treat as a distinct identity rather than
        // collapsing onto the bare-email fallback (which would re-introduce
        // the cross-IdP overwrite).
        const existingUsername = c.providerSpecificData?.username;
        if (incomingUsername && existingUsername) {
          return incomingUsername === existingUsername;
        }
        if (incomingUsername || existingUsername) return false;
        return true;
      });
    } else if (data.authType === "apikey" && data.name) {
      existing = all.find(c => c.authType === "apikey" && c.name === data.name);
    }
    // access_token: never dedup — user manages duplicates manually

    if (existing) {
      // Name collision on an apikey connection used to silently replace the
      // stored apiKey, so a script that reused names ("Key 1", "Key 2", …)
      // destroyed existing pool entries with no 409 and no warning. Callers that
      // genuinely mean "update this one" pass allowOverwrite; everyone else gets
      // a typed error naming the row that would have been replaced. #4311
      if (data.allowOverwrite === false) {
        const err = new Error(
          `A connection named "${existing.name}" already exists for provider "${data.provider}". ` +
          `Pass allowOverwrite: true to replace it.`
        );
        err.code = "PROVIDER_NAME_CONFLICT";
        err.existingId = existing.id;
        err.existingName = existing.name;
        throw err;
      }
      const replacingCredential = data.authType === "apikey"
        ? isNewProof(data.apiKey, existing.apiKey)
        : isNewProof(data.accessToken, existing.accessToken) && isNewProof(data.refreshToken, existing.refreshToken);
      const normalized = resetHealthStateOnActivation(existing, data, { replacingCredential });
      if (data.authType === "oauth" && data.testStatus === "active" && (normalized.testStatus === "restricted" || normalized.testStatus === "needs_reauth")) {
        // Do not replace the old proof or report a successful login on a
        // blocked account or when the issuer repeated the rejected grant.
        throw Object.assign(new Error("Provider access remains restricted"), { code: "PROVIDER_ACCESS_RESTRICTED" });
      }
      const merged = { ...readConnection(db, existing.id), ...normalized, updatedAt: now, credentialEpoch: uuidv4() };
      upsert(db, merged);
      result = merged;
      return;
    }

    let connectionName = data.name || null;
    if (!connectionName && (data.authType === "oauth" || data.authType === "access_token")) {
      connectionName = deriveConnectionName(data, data.email || `Account ${poolSize + 1}`);
    }
    let connectionPriority = data.priority;
    if (!connectionPriority) {
      // MAX(priority)+1 in SQL rather than a reduce over the loaded pool: the
      // apikey path no longer has the whole pool in memory, and the aggregate
      // is served by the index instead of a row scan. #4311
      const maxRow = db.get(`SELECT MAX(priority) AS m FROM providerConnections WHERE provider = ?`, [data.provider]);
      connectionPriority = (maxRow?.m || 0) + 1;
    }

    const conn = {
      id: uuidv4(),
      provider: data.provider,
      authType: data.authType || "oauth",
      name: connectionName,
      priority: connectionPriority,
      isActive: data.isActive !== undefined ? data.isActive : true,
      createdAt: now,
      updatedAt: now,
    };
    for (const f of OPTIONAL_FIELDS) {
      if (data[f] !== undefined && data[f] !== null) conn[f] = data[f];
    }
    if (data.providerSpecificData && Object.keys(data.providerSpecificData).length > 0) {
      conn.providerSpecificData = data.providerSpecificData;
    }
    if (data.email !== undefined) conn.email = data.email;

    upsert(db, conn);
    // No reorderInTx here. `conn.priority` is already MAX(priority)+1, so the
    // row sorts last and the resulting order is what reorderInTx would have
    // produced anyway. The rewrite cost ~2N statements per insert — O(pool) —
    // which made a 5k-key import O(n*m): ~25M statements at a 5k pool, and it
    // serialized every parallel writer on the same transaction. #4311
    result = conn;
  });

  invalidateProviders(db, [result.provider]);
  return result;
}

export async function updateProviderConnection(id, data, { expected, expectedValues, expectedModelLocks, resolveHealth } = {}) {
  const db = await getAdapter();
  const runtimeOnly = Object.keys(data).length > 0 && Object.keys(data).every(key => RUNTIME_FIELDS.has(key));
  let result = null;
  let providers = [];
  db.transaction(() => {
    const existing = readConnection(db, id);
    if (!existing) return;
    if (expected) {
      const fields = ["provider", "authType", "isActive", "credentialEpoch", "apiKey", "accessToken", "refreshToken", "idToken", "expiresAt", "lastRefreshAt", "projectId", "providerSpecificData"];
      // A legacy writer may have recorded only the status, without changing
      // activation or the credential epoch. Reject a late renewal at commit.
      const blockedGrant = (existing.testStatus === "restricted" || existing.testStatus === "needs_reauth") &&
        (Object.hasOwn(data, "accessToken") || Object.hasOwn(data, "refreshToken") || Object.hasOwn(data, "idToken")
          || Object.hasOwn(data, "apiKey") || data.providerSpecificData?.copilotToken != null);
      if (blockedGrant || expected.importRevision !== readScopeRevision(db, ["connectionImport"])
        || fields.some(field => JSON.stringify(expected.connection?.[field]) !== JSON.stringify(existing[field]))) {
        const error = new Error("Provider credentials changed while refresh was in flight");
        error.code = "STALE_CONNECTION_WRITE";
        throw error;
      }
    }
    const modelLocks = expectedModelLocks && Object.entries(existing).filter(([field]) => field.startsWith(MODEL_LOCK_PREFIX));
    if ((expectedValues && Object.entries(expectedValues).some(([field, value]) =>
      JSON.stringify(value) !== JSON.stringify(existing[field])))
      || (modelLocks && (modelLocks.length !== Object.keys(expectedModelLocks).length
        || modelLocks.some(([field, value]) => value !== expectedModelLocks[field])))) {
      const error = new Error("Provider connection state changed before write");
      error.code = "STALE_CONNECTION_WRITE";
      throw error;
    }
    // Scope a delayed outcome under the same writer lock as the merge. A
    // conflicting model can keep its own lock without taking over the row's
    // newer diagnostics. Returning null is a rejected, non-writing outcome.
    const patch = resolveHealth ? resolveHealth(existing, data) : data;
    if (!patch) return;
    if (typeof patch.then === "function") throw new TypeError("Health updates must be synchronous");
    const replacingCredential = !expected && !resolveHealth && existing.authType === "apikey"
      && isNewProof(patch.apiKey, existing.apiKey);
    const normalized = resetHealthStateOnActivation(existing, patch, { replacingCredential });
    const merged = { ...existing, ...normalized, id, updatedAt: new Date().toISOString() };
    // A disable/enable cycle or operator replacement may restore identical
    // values. Fence that ABA case even across workers; routine fenced OAuth
    // rotation is still the same registration.
    if (existing.isActive !== merged.isActive || (!expected && !resolveHealth && (
      data.testStatus === "active" || ["apiKey", "accessToken", "refreshToken", "idToken"]
        .some(field => Object.hasOwn(data, field) && data[field] !== existing[field])))) {
      merged.credentialEpoch = uuidv4();
    }
    if (Object.keys(normalized).some(key => key.startsWith(MODEL_LOCK_PREFIX))) {
      for (const [key, evidence] of Object.entries(existing)) {
        if (key.startsWith(CODEX_QUOTA_EVIDENCE_PREFIX) && evidence?.key
          && Object.hasOwn(normalized, evidence.key) && !Object.hasOwn(normalized, key)) merged[key] = null;
      }
    }
    providers = [existing.provider, merged.provider];
    if (runtimeOnly) {
      const runtime = Object.fromEntries([...RUNTIME_FIELDS].filter(field => merged[field] !== undefined).map(field => [field, merged[field]]));
      db.run(`INSERT INTO connectionRuntime(connectionId, provider, data, updatedAt) VALUES(?, ?, ?, ?) ON CONFLICT(connectionId) DO UPDATE SET provider = excluded.provider, data = excluded.data, updatedAt = excluded.updatedAt`,
        [id, merged.provider, stringifyJson(runtime), merged.updatedAt]);
      bumpScopeRevisions(db, connectionScopes(providers, true));
    } else {
      upsert(db, merged, existing);
      if (data.priority !== undefined) reorderInTx(db, existing.provider);
      if (merged.provider !== existing.provider) bumpScopeRevisions(db, connectionScopes([existing.provider]));
    }
    result = merged;
  });
  if (result) invalidateProviders(db, providers, runtimeOnly);
  return result;
}

export async function deleteProviderConnection(id) {
  const db = await getAdapter();
  let provider = null;
  db.transaction(() => {
    const row = db.get(`SELECT provider FROM providerConnections WHERE id = ?`, [id]);
    if (!row) return;
    provider = row.provider;
    db.run(`DELETE FROM providerConnections WHERE id = ?`, [id]);
    db.run(`DELETE FROM connectionRuntime WHERE connectionId = ?`, [id]);
    reorderInTx(db, provider);
    bumpScopeRevisions(db, connectionScopes([provider]));
  });
  if (provider) invalidateProviders(db, [provider]);
  return provider !== null;
}

export async function deleteProviderConnectionsByProvider(providerId) {
  const db = await getAdapter();
  let count = 0;
  db.transaction(() => {
    count = db.get(`SELECT COUNT(*) AS n FROM providerConnections WHERE provider = ?`, [providerId])?.n || 0;
    db.run(`DELETE FROM providerConnections WHERE provider = ?`, [providerId]);
    db.run(`DELETE FROM connectionRuntime WHERE provider = ?`, [providerId]);
    bumpScopeRevisions(db, connectionScopes([providerId]));
  });
  invalidateProviders(db, [providerId]);
  return count;
}

export async function reorderProviderConnections(providerId) {
  const db = await getAdapter();
  db.transaction(() => { reorderInTx(db, providerId); bumpScopeRevisions(db, connectionScopes([providerId])); });
  invalidateProviders(db, [providerId]);
}

export async function cleanupProviderConnections() {
  const db = await getAdapter();
  const fieldsToCheck = [
    "displayName", "email", "globalPriority", "defaultModel", "quotaCaps",
    "accessToken", "refreshToken", "expiresAt", "tokenType",
    "scope", "projectId", "apiKey", "testStatus",
    "lastTested", "lastError", "lastErrorAt", "rateLimitedUntil", "expiresIn",
    "consecutiveUseCount",
  ];
  let cleaned = 0;
  db.transaction(() => {
    const rows = db.all(`SELECT * FROM providerConnections`);
    for (const row of rows) {
      const conn = readConnection(db, row.id);
      let dirty = false;
      for (const f of fieldsToCheck) {
        if (conn[f] === null || conn[f] === undefined) {
          if (f in conn) { delete conn[f]; cleaned++; dirty = true; }
        }
      }
      if (conn.providerSpecificData && Object.keys(conn.providerSpecificData).length === 0) {
        delete conn.providerSpecificData;
        cleaned++;
        dirty = true;
      }
      if (dirty) upsert(db, conn);
    }
  });
  if (cleaned > 0) invalidateConnectionCache();
  return cleaned;
}
