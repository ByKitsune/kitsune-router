import fs from "node:fs";
import path from "node:path";

const sqlJsOwnerPath = filePath => `${filePath}.sqljs-owner`;
const nativeOwnersPath = filePath => `${filePath}.native-owners`;

function ownershipError(code, message, cause) {
  return Object.assign(new Error(message, { cause }), { code });
}

function ownershipUnavailable(cause) {
  return ownershipError("SQLITE_OWNERSHIP_UNAVAILABLE", "[DB] Cannot verify or update SQLite ownership markers", cause);
}

function readMarker(markerPath) {
  try { return fs.lstatSync(markerPath, { throwIfNoEntry: false }); }
  catch (cause) { throw ownershipUnavailable(cause); }
}

function removeOwnedDirectory(markerPath) {
  let released = false;
  return () => {
    if (released) return;
    try { fs.rmdirSync(markerPath); }
    catch (cause) { throw ownershipUnavailable(cause); }
    released = true;
  };
}

export function assertNoSqlJsOwner(filePath) {
  if (readMarker(sqlJsOwnerPath(filePath))) {
    throw ownershipError("SQLJS_EXCLUSIVE_OWNER", "[DB] SQL.js ownership marker exists. Stop all participants and verify ownership before switching SQLite engines.");
  }
}

function checkNativeOwnerDirectory(directory) {
  const marker = readMarker(directory);
  if (marker && (!marker.isDirectory() || (process.platform !== "win32" && (marker.mode & 0o077) !== 0))) {
    throw ownershipUnavailable(new Error("Native SQLite ownership directory must be a private directory"));
  }
  return Boolean(marker);
}

function reserveNativeHandle(filePath) {
  const directory = nativeOwnersPath(filePath);
  try { fs.mkdirSync(directory, { mode: 0o700 }); }
  catch (cause) { if (cause.code !== "EEXIST") throw ownershipUnavailable(cause); }
  if (!checkNativeOwnerDirectory(directory)) throw ownershipUnavailable();

  let reservation;
  try { reservation = fs.mkdtempSync(path.join(directory, "handle-")); }
  catch (cause) { throw ownershipUnavailable(cause); }
  const release = removeOwnedDirectory(reservation);
  // Register before probing the exclusive marker. An SQL.js opener registers
  // in the opposite order, so both can never pass their checks at once.
  try { assertNoSqlJsOwner(filePath); }
  catch (error) { release(); throw error; }
  return release;
}

function hasNativeReservation(filePath) {
  const directory = nativeOwnersPath(filePath);
  if (!checkNativeOwnerDirectory(directory)) return false;
  try {
    const owners = fs.opendirSync(directory);
    try { return owners.readSync() !== null; }
    finally { owners.closeSync(); }
  } catch (cause) { throw ownershipUnavailable(cause); }
}

export function claimSqlJsOwnership(filePath) {
  const marker = sqlJsOwnerPath(filePath);
  try { fs.mkdirSync(marker, { mode: 0o700 }); }
  catch (cause) {
    throw ownershipError("SQLJS_EXCLUSIVE_OWNER", "[sql.js] Exclusive owner unavailable. Verify existing SQLite ownership before reopening.", cause);
  }
  const release = removeOwnedDirectory(marker);
  try {
    if (hasNativeReservation(filePath)) {
      throw ownershipError("SQLJS_NATIVE_OWNER", "[sql.js] Native SQLite ownership reservation exists. Stop all participants and verify ownership before switching engines.");
    }
  } catch (error) { release(); throw error; }
  return release;
}

export function openManagedNativeDatabase(filePath, { prepareFile, open, initialize, closeDatabase = db => db.close() }) {
  const release = filePath === ":memory:" ? () => {} : reserveNativeHandle(filePath);
  let db;
  let closed = false;
  const close = () => {
    if (db && !closed) {
      try { closeDatabase(db); }
      catch (cause) { throw ownershipUnavailable(cause); }
      closed = true;
    }
    release();
  };
  try {
    prepareFile?.();
    db = open();
    initialize?.(db);
  } catch (error) {
    close();
    throw error;
  }
  return { db, close };
}
