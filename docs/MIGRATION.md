# Moving to Kitsune Router

Kitsune Router is the ByKitsune-maintained continuation of ZenRouter. The CLI
package is `@bykitsune/router`, and its command is `kitsune-router`.

Use the [published 1.1.2 launcher](INSTALLATION.md#launcher-112) or pin an exact
source commit. The [later reliability changes](audit/2026-12-25-upstream-reliability.md)
and [December 28 work on master](audit/2026-12-28-upstream-reconciliation.md)
retain **schema 8, migration ledger 5**. An installation already at those stamps
does not need another key-history conversion, a daily usage rebuild or a price
rewrite. Keep the installation secrets. Older state still follows the
[verified upgrade path](#sqlite-schema-upgrades).

## Automatic local-data migration

1. Stop ZenRouter, its tray, and its MITM/tunnel helpers. Do not run both gateways
   against the same state.
2. Back up the **entire** old data directory, not just `db/data.sqlite`. Include
   `secrets.json`, `machine-id`, `auth/`, and `mitm/`; they contain the keys needed
   to read existing credentials and certificates. A v2 MITM password requires
   the matching `auth/mitm-password.key`. A database export alone cannot restore
   it. Keep the backup private.
3. Install/start Kitsune Router. If there is no new data directory, it discovers
   `~/.zenrouter` (or older `~/.9router`) and migrates into `~/.kitsune-router`.
   Windows uses the corresponding directories under `%APPDATA%`.
4. The migration checks database integrity, takes a SQLite-consistent snapshot,
   copies persistent files with owner-only permissions and verifies copied content.
   A destination lock and incomplete marker prevent the application from opening
   partial state; the marker is removed only after publication is verified.
   The source stays available for rollback. `.migration.json` records the source and verification inventory;
   it contains no plaintext credential values and is private.
5. Check your accounts, keys, combos, settings, usage and optional MITM features.
   Apply the newly named provider configuration to your external tools when
   you are ready; the old tool-provider names are not silently rewritten.

If a source is busy, damaged, a symbolic link, ambiguous, or already being
migrated, startup fails rather than creating an apparently empty installation.
Close the old process or resolve the reported issue, then retry. Do not remove
ownership/lock files without confirming the old process has stopped.

### Operator controls

| Setting | Behavior |
| --- | --- |
| `DATA_DIR=/absolute/path` | Keep using that exact state directory, without relocating it. Back it up first. |
| `KITSUNE_ROUTER_MIGRATE_FROM=/absolute/legacy/path` | Select the source when multiple legacy installations exist or it was stored elsewhere. |
| `KITSUNE_ROUTER_MIGRATION=skip` | Skip legacy discovery and copying. Use the default target if it exists, or start fresh there if absent. This does not erase existing state or skip SQLite schema checks. |

An existing new data directory is never merged or overwritten. Runtime binaries,
dependency caches, temporary files, stale PID/socket files and updater logs are
regenerated rather than migrated. The old source installation is not uninstalled.
There is one narrow installer exception: a target containing **only** recognized
regenerable installer directories (such as `node/` and `app/`) may receive the
verified persistent state under the same locks and incomplete-marker guard.
Those installer directories are kept, not replaced. Mixed/unknown contents,
existing secrets or databases, and an arbitrary empty target still refuse
automatic merge. Portable executable helpers in `bin/` retain private execute
permissions; they are not treated as disposable dependencies.
An explicitly selected migration source must not be silently ignored: a
conflicting existing target (including secrets-only state) refuses startup.
An already completed migration may reopen only when its recorded source matches
the selected source; `DATA_DIR` and the explicit `KITSUNE_ROUTER_MIGRATION=skip` option remain
authoritative. Keep the private migration record with the migrated installation.

For SQLite migration use the Bun runtime with its native `bun:sqlite` module.
There is no unsafe raw-file fallback if that snapshot API is unavailable.
Keep the old gateway stopped throughout migration: an older process does not
understand the new migration lock. Ownership and content are checked repeatedly,
but the source lock cannot stop an unmodified old binary from being restarted.
Windows relocation requires a clean shutdown with no leftover WAL file, even
an empty one. macOS refuses relocation if open-file ownership cannot be
established. Linux tests and synthetic platform fixtures do not establish
behavior on native Windows or macOS.
On restricted Linux systems, an unreadable process descriptor for the same
user (including root when running as root) also prevents automatic relocation:
permissions are not evidence of a stopped database. After stopping the old
gateway and taking a verified full backup,
either resolve inspection permissions through an operator-reviewed maintenance
session or keep using the old state in place with an explicit absolute
`DATA_DIR`. Do not remove this safeguard or delete state to force migration.
Unit-test process inventories are isolated to their owned synthetic fixtures;
that deterministic harness does not certify unrestricted host-wide inspection
for an unprivileged user.

## Containers and source deployments

An explicit mounted `DATA_DIR` remains in place. Keep the same persistent volume
and mount target when switching images; do not replace it with an empty new
volume just to rename the container. Never copy a live SQLite database using
ordinary file copying. Stop the old service and back up all keys and files first.

The `KITSUNE_ROUTER_*` environment prefix replaces the project-specific old
prefix. Unprefixed operator secrets (`JWT_SECRET`, `API_KEY_SECRET`,
`MACHINE_ID_SALT`) and `DATA_DIR` retain their meanings and values. Consult
`.env.example` for the new names. Do not paste secret values into an issue.
Startup migration recognizes legacy-prefixed operator options without rewriting
your environment files; explicitly configured current names take precedence.
Boot-generated trusted-peer proof tokens are never migrated from legacy names.
Only a `.env` at the data-directory root is recovered automatically. For an old
source install, transfer effective settings from its checkout's `app/.env`,
shell environment or service definition explicitly and privately. The source
application directory is not copied as persistent state. Keep its original
signing/API/identity secrets rather than following fresh-install generation steps.

## Integrations and trust

### Switching from 1.1.2 to current source

1. Finish or cancel outstanding OAuth prompts, drain traffic, stop all writers and back up the complete private installation. Preserve the service environment outside the build directory. Start the selected source build and reload open dashboard tabs. Pending browser login receipts do not survive a restart. Start a fresh login if needed, rather than reusing an old callback.
2. Check **Providers** for disabled, paused, restricted and sign-in-required connections. Review [the access decision](OPERATIONS.md#provider-access-decisions) before reconnecting. A matching OAuth login preserves operator settings such as model choices, usage caps and proxy assignments. It cannot lift an account restriction or manual pause. For Codex, check the workspace as well as the email. An identical email can belong to more than one workspace.
3. Review `KITSUNE_GOOGLE_OAUTH_RISK_ACCEPTED` in the launch environment. The default is off. Copying `DATA_DIR/.env` cannot grant consent. An opt-in covers every saved and new connection on the named profile and does not confer provider permission. Third-party use can lead to suspension or permanent loss of access.
4. Check saved compatible-node URLs, protocol choices and proxy assignments before testing. A missing or invalid custom endpoint is not a request to send that key to the publisher's public API. Existing models keep the node's API unless explicitly overridden. If a save or deletion returns 409, reload the current record and review it again. Credential checks and paid model tests serve different purposes.
5. Keep any old `logs/translator` files under the previous working directory private. Later source builds do not import or erase them. The [new workflow](OPERATIONS.md#trace-a-failed-request) uses local file selection and explicit downloads. Review retained `DATA_DIR/logs` separately: an optional [file budget](OPERATIONS.md#logging-bounds-and-sharing) counts existing files but never rotates or sanitizes them.
6. Verify gateway health, configured model discovery and a permitted request. If using Session Sticky, an existing conversation can select a different eligible account once as the ranking changes. Check the selected account, corresponding usage and confirmed provider charges before deciding to retry interrupted work. Do not run the older launcher against the upgraded live directory.

### Client identities

- `/v1/*` and `/v1beta/*` keep their standard protocol names and port 20128.
- New tool-provider configuration uses `kitsunerouter`; extension headers use
  `x-kitsune-router-*`. Re-apply tool presets rather than deleting an entire
  client configuration file.
  Back up the actual client profiles separately from `DATA_DIR`. Check the
  destination and selected profile before applying a preset. A change to more
  than one file is not a single crash-safe transaction. If a rollback is
  incomplete, compare each file with its backup before running the client.
- Existing encryption derivation constants deliberately remain unchanged; they
  are compatibility inputs, not current branding.
- An existing SAML installation's implicit legacy entity ID is persisted during
  upgrade, including stored empty/null values that previously selected the
  legacy fallback. Nonempty custom issuers stay unchanged. Fresh installations use the new
  `urn:kitsunerouter:sp` default. Custom IdP configuration is never overwritten.
- Existing interception roots retain their original certificate subject and
  private key. Renaming a certificate is not a cosmetic operation: replacing
  one would require another trust-store installation. Do not delete a working
  root simply because its historical name differs.
- Autostart migration changes only recognized default records and retains a
  backup. Customized records and historical source-checkout paths may require
  manual review. Disable or update them before the next login, otherwise an old
  gateway could restart against its retained source directory.
- ByKitsune sponsors the project but no ByKitsune account or hosted API purchase
  is required. Provider choice and existing connection ordering are preserved.

## SQLite schema upgrades

An existing SQLite installation upgrades in place even when `DATA_DIR` opts out
of directory relocation. Stop all gateway processes and other writers during the
upgrade. When the stored schema target or migration ledger is older than the
running release, startup creates a private
`db/backups/schema-*-to-*/data.sqlite` snapshot and verifies it with SQLite
`PRAGMA integrity_check`. The snapshot includes committed WAL changes, settings,
credentials, usage, queued accounting, request details, indexes and triggers.
Allow disk space for a full database copy during the upgrade. Automatic rotation
keeps the three most recent completed generations. Retain your separate full
data-directory backup for recovery beyond this window.

Schema target 5 adds `idx_uo_fifo` on the acceptance timestamp and
`idx_uo_failed` on rows with a positive attempt count. Startup installs them
on the existing usage outbox and recomputes its depth and byte counters from
stored rows. Queued payloads retain their original tokens, frozen prices,
retry times and leases. The versioned migration ledger for target 5 is 3. A verified
pre-upgrade snapshot provides the rollback database for a version 4 install.

Schema target 6 and migration 4 add `catalogPricingObservations`. On startup, valid observations in `DATA_DIR/model-pricing-observations/` are imported once with their original timestamps and checksums. The source files stay in place. A damaged record keeps its timestamp and marks pricing unavailable for that observation. Directory access failures leave the import pending for the next startup. Bundled prices remain available subject to their original validity window. Catalog updates keep operator overrides and previously accepted usage quotes. New observations append to SQLite, so rolling back to the schema 5 backup restores the earlier database state and its original files.

Schema target 7 retains migration ledger 4 and adds the partial index `idx_uh_key_ts` for usage reports filtered by API key. The first startup builds the index after creating a verified backup. Plan for additional disk space and startup time proportional to keyed history. No existing usage record or provider credential needs conversion. Before rolling back to an older server that rejects target 7, stop the service and restore the verified pre-upgrade database with its matching installation secrets. Keep a separate copy of newer activity. Restoring an older snapshot excludes later writes. Treat all snapshots as sensitive. [Upgrade tests and measurements](audit/2026-12-22-storage-followup.md)

### Schema 8: client keys in usage records

Stop all writers, including older gateway instances, before the first startup.
Keep the full private backup and allow space for the SQLite snapshot, WAL and
replacement index. The upgrade scans history, daily summaries and pending usage
receipts, so its duration depends on the volume of retained usage. It runs once,
after the verified snapshot. The migration ledger advances to 5.

- Usage records keep the configured key ID and a masked display label. A key
  rotation under the same ID retains its usage. Reusing a credential under
  another ID does not transfer previously recorded events. If the key was
  already absent during conversion, a digest distinguishes it from other keys
  with the same mask. This is a grouping identifier, not a new credential.
- Daily summaries are converted in place, including days with no corresponding
  retained history. The conversion preserves recorded charges, unknown totals,
  frozen quotes, pending retries and leases. Invalid summary or receipt JSON
  stops the upgrade without committing a partial conversion. Preserve the
  original database and repair it offline before restarting.
- Check **Usage → Usage by API Key** and your [configured-key totals](OPERATIONS.md#per-key-usage-reports)
  after the upgrade. Compare the same gateway-local dates and key IDs, not
  display names. An older daily total can survive without attributable request
  history. Rebuilding daily totals from remaining requests would lose that
  activity. Missing token splits and prices cannot be inferred from a total.
- The offline `inspect` command accepts snapshots from schema 6 or 7 with
  ledger 4, and schema 8 with ledger 5. It never upgrades a snapshot.

Current source keeps a queued usage receipt for repair if its event ID does not
match or a retained daily summary cannot be read. A missing report row is not
evidence that the provider did no work. Preserve the database and queue, check
the storage error and reconcile with provider records. Do not clear the queue
or repeat the inference to fill a gap.

**This is not secure erasure or database encryption.** The key configuration,
exports, original legacy JSON and pre-upgrade backups can still contain full
credentials. Old SQLite pages and WAL files can also retain previous bytes.
Restrict access to the whole data directory and rotate exposed keys. To roll
back, stop every writer and restore the verified pre-upgrade copy with its
matching secrets. Older writers must not open the upgraded database.

### Upgrade consistency

The schema and its version stamps commit in one transaction. Startup checks
the prepared schema again while holding the SQLite write lock. It can accept
a completed upgrade by a peer running the same release. An unreadable snapshot,
an unsupported newer schema or an unexpected change during preparation stops
startup. Resolve the reported storage or writer issue and restart. Existing
SQLite data takes precedence over old JSON files. A first JSON import uses the
verified snapshot copies of the original files and keeps those originals in
place.

Keep the same persistent volume and effective `DATA_DIR` when upgrading a
supported older installation. Startup checks the SQLite layout even when the
migration ledger is already current. Clear additive repairs receive a verified
snapshot before startup creates missing tables, optional columns or indexes.
It creates columns before running migrations that depend on them. The legacy
JSON importer also accepts a UTF-8 byte order mark and preserves explicit zero
token counters and disabled records encoded as zero.

Startup stops when a schema is corrupt, uses an incompatible primary key, or
contains active legacy API-key restrictions that the current authorization layer
cannot enforce. Keep the original volume for recovery. Look for the migration
error in the server log before making any changes to the database.

## SQLite engine ownership and recovery

Stop all users of the database before changing engines or rolling back. For
ordinary same-host access by several native processes, use a local volume with
working SQLite file locks and shared memory. Check each loaded engine for the
WAL-reset fix before enabling shared writes. [Shared deployment requirements](INSTALLATION.md#shared-sqlite-state-on-one-host)

Current source requires Bun 1.4.4 or newer and its built-in `bun:sqlite`.
There is no fallback engine. `KITSUNE_ROUTER_SQLJS_SINGLE_PROCESS=true` was
an option for older software, not a recovery switch for this gateway. Native
SQLite locks coordinate current connections. The absence of an old ownership
marker does not establish that the database is idle. Check every process,
container and external SQLite tool using the volume.

**Legacy ownership markers.** Automatic relocation refuses a nonempty
`db/data.sqlite.native-owners/` directory, `db/.sqljs-owner` or
`db/data.sqlite.sqljs-owner`. An empty native ownership directory stays at the
source. Stop all owners and verify they have exited before removing only
confirmed stale, empty `handle-*` entries or a confirmed stale, empty
`data.sqlite.sqljs-owner` directory. Leave the native owner parent directory
in place. Have an operator review unfamiliar markers. Keep state and backups
private, including owner-only access controls on Windows.

**Interrupted writes.** Preserve the database and its matching WAL, SHM and
journal files together. Never delete a sidecar to satisfy a migration check.
If an older installation reports `SQLJS_WAL_RECOVERY_REQUIRED`, let a compatible
native SQLite engine recover committed writes under exclusive access. Run
`PRAGMA wal_checkpoint(TRUNCATE)`, confirm the checkpoint completed, close
cleanly and check the WAL is absent or empty before any legacy SQL.js recovery.
For Windows relocation it must be absent. Recover a nonempty rollback journal
with the original compatible engine before attempting relocation. Bun on macOS
uses Apple's system SQLite, which can retain sidecars after close.
[Bun WAL sidecar cleanup](https://bun.com/docs/runtime/sqlite#wal-sidecar-file-cleanup)

A normal passive checkpoint may leave work pending while readers are active.
With WAL and `synchronous=NORMAL`, recent commits can be lost after a power
failure or system crash. A clean process restart and a verified backup are
different safeguards.

## Rollback

Stop Kitsune Router before restarting the original application with its original
data directory. New activity written after migration is not automatically merged
back. Keep both directories and your verified backup until the new installation
has been checked; do not run concurrent writers or delete either copy blindly.

For a schema rollback within the same installation, stop all writers and
preserve the current data directory. Copy your full pre-upgrade data directory
to a private rollback location, or use a private copy of the matching state
files and the pre-schema SQLite snapshot. Verify the snapshot with
`PRAGMA integrity_check` before putting it at `db/data.sqlite` in that copy.
Use a fresh database directory in the rollback copy so WAL and SHM sidecars
from the newer database cannot be paired with the older snapshot. Start the
previous release with `DATA_DIR` pointing to the rollback copy and check that
the saved credentials, settings and usage are readable there.
