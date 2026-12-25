# Localhost Deployment

The dashboard and API share port **20128**. After [installing the 1.1.2 launcher](/en/getting-started/installation/) with Bun 1.4.4 or newer, set a strong `INITIAL_PASSWORD` privately and bind explicitly to loopback:

```bash
kitsune-router --host 127.0.0.1
```

- Dashboard: `http://localhost:20128/dashboard`
- OpenAI-compatible base: `http://localhost:20128/v1`
- Health: `http://localhost:20128/api/health`
- Default state: `~/.kitsune-router` or `%APPDATA%\kitsune-router`

## Explicit state

```bash
DATA_DIR=/absolute/private/path kitsune-router --host 127.0.0.1
```

Use this **instead of** the first command, replacing the path with your actual directory. An explicit `DATA_DIR` skips relocation, not schema upgrades. If the dashboard appears empty, check the path and service user before adding accounts. The launcher can stop another instance; it is not a replica supervisor.

Stop gracefully through the launcher or `Ctrl+C`. Before upgrades, stop all writers and back up the whole private directory: SQLite and its sidecars, secrets, machine identity, auth keys and optional certificates. Keep matching external secrets with the backup.

## Migration

Default startup can verify/copy stopped `~/.zenrouter` or `~/.9router` into `~/.kitsune-router`, preserving originals and refusing existing destination overwrite. Review [migration](https://github.com/ByKitsune/kitsune-router/blob/master/docs/MIGRATION.md) first. Existing crypto derivation inputs and trusted certificate roots stay unchanged.

## What stays local?

Loopback limits inbound access. Prompts still go to the configured upstream, and optional external token savers may process content. Choose a [local model](/en/providers/free/) and review enabled services if data must stay on this machine. An editor feature running elsewhere cannot reach your `localhost`; use an [authenticated HTTPS deployment](/en/deployment/cloud/) rather than opening the dashboard port.

For a source build use `HOSTNAME=127.0.0.1`, an absolute `DATA_DIR` and the external environment described in [installation](/en/getting-started/installation/). No ByKitsune account is required.
