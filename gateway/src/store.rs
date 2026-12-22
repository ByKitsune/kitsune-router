//! SQLite compatibility layer. Existing v1 snapshots are **never** opened
//! writable. Live writes use an isolated file created by this module.
use anyhow::{anyhow, ensure, Context, Result};
use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde_json::{json, Value};
use std::{
    fs::{self, OpenOptions},
    path::Path,
    sync::{Arc, Mutex, MutexGuard},
    time::Duration,
};

mod config;
mod projection;
mod usage;

pub use config::{Combo, ProviderConnection};

const SCHEMA: &str = include_str!("../catalog/schema.sql");
const APPLICATION_ID: i32 = 0x4B525332; // "KRS2", reserved for isolated state.
const TABLES: &[&str] = &[
    "_meta",
    "settings",
    "providerConnections",
    "providerNodes",
    "proxyPools",
    "apiKeys",
    "combos",
    "kv",
    "catalogPricingObservations",
    "connectionRuntime",
    "usageOutbox",
    "usageHistory",
    "usageDaily",
    "requestDetails",
];

/// A connection and short transactions shared by the gateway's blocking workers.
/// Do not hold a database lock across network I/O.
#[derive(Clone)]
pub struct Store {
    db: Arc<Mutex<Connection>>,
    writable: bool,
}

fn regular_file(path: &Path, private: bool) -> Result<()> {
    let meta = fs::symlink_metadata(path)?;
    ensure!(meta.is_file(), "expected a regular SQLite file");
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        ensure!(meta.nlink() == 1, "refusing hard-linked database");
        ensure!(
            !private || meta.mode() & 0o077 == 0,
            "database must be owner-only"
        );
    }
    #[cfg(not(unix))]
    let _ = private;
    Ok(())
}

// immutable=1 also prevents creating a WAL or shared-memory file on inspection.
// It is safe only for offline snapshots. Explicitly reject uncheckpointed inputs.
fn immutable(path: &Path) -> Result<Connection> {
    regular_file(path, false)?;
    let absolute = fs::canonicalize(path)?;
    let raw = absolute.to_str().context("snapshot path must be UTF-8")?;
    #[cfg(windows)]
    let normalized = {
        let drive = raw.strip_prefix(r"\\?\").unwrap_or(raw);
        ensure!(
            drive.as_bytes().get(1) == Some(&b':'),
            "use a local snapshot path"
        );
        format!("/{}", drive.replace('\\', "/"))
    };
    #[cfg(windows)]
    let raw = normalized.as_str();
    let mut uri = String::from("file:");
    for byte in raw.bytes() {
        if byte.is_ascii_alphanumeric() || b"/:._-".contains(&byte) {
            uri.push(byte as char);
        } else {
            use std::fmt::Write;
            write!(uri, "%{byte:02X}")?;
        }
    }
    uri.push_str("?immutable=1&mode=ro");
    let db = Connection::open_with_flags(
        uri,
        OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_URI
            | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    db.execute_batch("PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;")?;
    Ok(db)
}

fn verify(db: &Connection) -> Result<()> {
    let check: String = db.query_row("PRAGMA quick_check(1)", [], |r| r.get(0))?;
    ensure!(check == "ok", "database integrity check failed");
    for name in TABLES {
        let present: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?1)",
            [name],
            |row| row.get(0),
        )?;
        ensure!(present, "incomplete v1 schema: missing {name}");
    }
    let versions = versions(db)?;
    ensure!(
        versions == (6, 4),
        "unsupported database schema, expected target 6 and migration 4"
    );
    let unique: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM pragma_index_list('usageHistory')
         WHERE name='idx_uh_event' AND [unique]=1 AND partial=0
         AND (SELECT group_concat(name) FROM pragma_index_info('idx_uh_event'))='eventId')",
        [],
        |r| r.get(0),
    )?;
    ensure!(unique, "usage event uniqueness is not enforced");
    for (column, predicate) in [
        ("accessRestricted", "accessRestricted=1"),
        ("tokenLimit", "tokenLimit>0"),
    ] {
        let legacy: bool = db.query_row(
            "SELECT EXISTS(SELECT 1 FROM pragma_table_info('apiKeys') WHERE name=?1 COLLATE NOCASE)",
            [column], |r| r.get(0),
        )?;
        if legacy {
            let restricted: bool = db.query_row(
                &format!("SELECT EXISTS(SELECT 1 FROM apiKeys WHERE isActive=1 AND {predicate})"),
                [],
                |r| r.get(0),
            )?;
            ensure!(!restricted, "unsupported legacy API key restrictions");
        }
    }
    Ok(())
}

fn versions(db: &Connection) -> Result<(u32, u32)> {
    let version = |key: &str| -> Result<u32> {
        let value: String =
            db.query_row("SELECT value FROM _meta WHERE key=?1", [key], |r| r.get(0))?;
        Ok(value.parse()?)
    };
    Ok((version("backupSchemaVersion")?, version("schemaVersion")?))
}

impl Store {
    /// Inspect an offline SQLite snapshot without creating or migrating any file.
    /// Accept the file itself or a DATA_DIR containing db/data.sqlite.
    pub fn open(path: &Path) -> Result<Self> {
        let file = if path.is_dir() {
            path.join("db/data.sqlite")
        } else {
            path.to_owned()
        };
        for suffix in ["-wal", "-journal"] {
            let mut sidecar = file.as_os_str().to_owned();
            sidecar.push(suffix);
            match fs::symlink_metadata(&sidecar) {
                Ok(metadata) => ensure!(
                    metadata.is_file() && metadata.len() == 0,
                    "use an offline SQLite snapshot without outstanding WAL or journal data"
                ),
                Err(err) if err.kind() == std::io::ErrorKind::NotFound => (),
                Err(err) => return Err(err.into()),
            }
        }
        let db = immutable(&file)?;
        verify(&db)?;
        Ok(Self {
            db: Arc::new(Mutex::new(db)),
            writable: false,
        })
    }

    /// Clone a verified offline snapshot to a *new* owner-only file. The
    /// destination contains private keys and should never be checked in.
    /// VACUUM INTO reads the immutable source through SQLite's pager.
    pub fn isolated_copy(snapshot: &Path, new_file: &Path) -> Result<Self> {
        let source = Self::open(snapshot)?;
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let file = options
            .open(new_file)
            .context("destination must be a new file")?;
        let path = fs::canonicalize(new_file)?;
        let name = path.to_str().context("destination must be UTF-8")?;
        let source = source.lock()?;
        // query_only also blocks a VACUUM INTO even on a read-only handle.
        // This dedicated handle is still immutable and opened with mode=ro.
        source.execute_batch("PRAGMA query_only=OFF")?;
        source.execute("VACUUM main INTO ?1", [name])?;
        file.sync_all()?;
        drop(file);
        regular_file(new_file, true)?;
        let db = Connection::open_with_flags(
            new_file,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL;")?;
        verify(&db)?;
        // Even a copy of a Rust-created store is an import. Never grant the
        // native projector ownership of any imported accounting records.
        db.execute("DELETE FROM _meta WHERE key='nativeUsageStore'", [])?;
        db.pragma_update(None, "application_id", APPLICATION_ID)?;
        Self::initialize(db, false, false)
    }

    /// Create a private database or reopen a file previously initialized here.
    /// The parent directory must already exist. Never upgrades a legacy file.
    pub fn create(path: &Path) -> Result<Self> {
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        let fresh = match options.open(path) {
            Ok(_) => true,
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => false,
            Err(err) => return Err(err.into()),
        };
        regular_file(path, true)?;
        if !fresh {
            let header = immutable(path)?;
            let id: i32 = header.query_row("PRAGMA application_id", [], |r| r.get(0))?;
            ensure!(
                id == APPLICATION_ID,
                "refusing to write a non-Rust database"
            );
        }
        let db = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        Self::initialize(db, fresh, false)
    }

    pub fn memory() -> Result<Self> {
        Self::initialize(Connection::open_in_memory()?, true, true)
    }

    fn initialize(mut db: Connection, fresh: bool, memory: bool) -> Result<Self> {
        db.busy_timeout(Duration::from_secs(5))?;
        db.execute_batch(
            "PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;",
        )?;
        if fresh {
            let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
            tx.execute_batch(SCHEMA)?;
            tx.execute(
                "INSERT INTO _meta(key,value) VALUES('nativeUsageStore',?1)",
                [uuid::Uuid::new_v4().to_string()],
            )?;
            tx.pragma_update(None, "application_id", APPLICATION_ID)?;
            tx.commit()?;
        }
        let id: i32 = db.query_row("PRAGMA application_id", [], |r| r.get(0))?;
        ensure!(id == APPLICATION_ID, "wrong database owner");
        verify(&db)?;
        if !memory {
            let mode: String = db.query_row("PRAGMA journal_mode=WAL", [], |r| r.get(0))?;
            ensure!(mode == "wal", "SQLite WAL mode is required");
        }
        Ok(Self {
            db: Arc::new(Mutex::new(db)),
            writable: true,
        })
    }

    fn lock(&self) -> Result<MutexGuard<'_, Connection>> {
        self.db
            .lock()
            .map_err(|_| anyhow!("database worker failed"))
    }

    fn write<T>(&self, op: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        ensure!(self.writable, "read-only snapshot");
        let mut db = self.lock()?;
        let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
        let result = op(&tx)?;
        tx.commit()?;
        Ok(result)
    }

    fn read<T>(&self, op: impl FnOnce(&Connection) -> Result<T>) -> Result<T> {
        let mut db = self.lock()?;
        let tx = db.transaction()?;
        let result = op(&tx)?;
        tx.commit()?;
        Ok(result)
    }

    /// Only numeric counts, schema stamps and effective gate status. Never return
    /// column values from accounts, keys, logs, installation identity or aliases.
    pub fn summary(&self) -> Result<Value> {
        self.read(|db| {
            let mut counts = json!({});
            for name in TABLES {
                let count: i64 =
                    db.query_row(&format!("SELECT count(*) FROM {name}"), [], |r| r.get(0))?;
                counts[*name] = count.into();
            }
            let (target, ledger) = versions(db)?;
            Ok(json!({
                "readOnly": !self.writable, "backupSchemaVersion":target, "schemaVersion":ledger,
                "tables":counts, "requireApiKey":api_key_required(db)?
            }))
        })
    }

    pub fn require_api_key(&self) -> Result<bool> {
        self.read(api_key_required)
    }

    pub fn validate_api_key(&self, key: &str) -> Result<bool> {
        if key.is_empty() || key.len() > 4096 {
            return Ok(false);
        }
        self.read(|db| {
            Ok(db.query_row(
                "SELECT EXISTS(SELECT 1 FROM apiKeys WHERE key=?1 AND isActive=1)",
                [key],
                |r| r.get(0),
            )?)
        })
    }
}

fn settings(db: &Connection) -> Result<Value> {
    let data: Option<String> = db
        .query_row("SELECT data FROM settings WHERE id=1", [], |r| r.get(0))
        .optional()?;
    let Some(raw) = data else {
        return Ok(json!({}));
    };
    let data: Value = serde_json::from_str(&raw).map_err(|_| anyhow!("invalid settings JSON"))?;
    ensure!(data.is_object(), "invalid settings shape");
    Ok(data)
}

fn api_key_required(db: &Connection) -> Result<bool> {
    Ok(std::env::var("REQUIRE_API_KEY").as_deref() == Ok("true")
        || settings(db)?["requireApiKey"].as_bool().unwrap_or(true))
}

#[cfg(test)]
mod tests;
