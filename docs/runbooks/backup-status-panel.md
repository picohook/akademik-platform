# Backup and restore status in the admin panel

This feature is opt-in. Deploying application code alone does not connect a status
source, run a backup, or prove a restore. No production installation was performed
when preparing this change.

## Status source

Provision a dedicated directory containing only `backup.json` and `restore.json`.
Set `LIBREAD_OPS_STATUS_DIR` to that directory for the backup/restore scripts.
Deploy `scripts/ops-status.sh` alongside both scripts. The directory must already
exist and be writable by their execution user. Published files are atomic replacements
with mode 0644; provision directory traversal/read permissions for the application UID.
Do not change permissions on the backup or secrets directories.

Mount only this status directory read-only into the web container and set its
`LIBREAD_OPS_STATUS_DIR` to the container path. Never mount backup archives, age
identities, environment files or Docker's socket into the web container.

The GET `/api/admin/ops-status` endpoint requires an authenticated platform admin
and uses `Cache-Control: no-store`. It returns only fixed status fields; filenames,
paths, logs and unknown JSON fields are excluded. Tenant administrators cannot read it.

## Meaning of each record

- `backup.json`: the **last successful backup**, published after the existing backup
  process completes. Scope `offsite` means the remote copy passed its existing size
  and SHA-256 round-trip verification; `local` does not claim an offsite copy.
  It does not report subsequent failed/running attempts. The previous success is
  preserved when a later backup fails. Older than 36 hours is marked stale.
- `restore.json`: the **latest completed restore attempt** while status publication
  was configured. `success` and `failed` are separate from `production` (configured
  checks enabled) and `generic` (limited checks). It is published on normal exit,
  including preflight failure. SIGKILL/host failure cannot publish a result; the
  displayed completion timestamp must not be treated as a liveness signal.
  Older than 30 days is marked stale.
- Matching archive SHA-256 values associate a restore record with the last successful
  backup. A matching hash alone does not imply the test passed.
- Missing, unreadable, oversized, invalid or future-dated records are never shown as
  successful. Records are not synthesized from deployment notes or file modification time.
- These scripts do not back up R2 book content. A status record is not proof of full
  database/file point-in-time consistency; the existing backup runbook's limits apply.

If the restore runs on another machine, its sanitized `restore.json` must be
transferred to this dedicated directory through the operator's established channel.
This change does not transfer it automatically and must not move the age private key
onto the production server.

## Acceptance before activation

Use an isolated fixture to run a successful backup, a full restore, a limited restore
and a failed restore. Verify actual report files, archive hashes and process exit codes.
The restore script's migration expectations must match an independently verified
registry for the tested archive: its legacy defaults (31 / 031-book-favorites.sql)
must not be assumed current after v166's additional migrations. Do not disable checks
to obtain a green status.

Then verify TR/EN rendering, missing source, stale dates, tenant-admin denial and
that the container can read only the dedicated status files. Node and shell fixture
tests do not replace a real PostgreSQL restore or production mount verification.

Rollback: remove the web container's status mount/environment option to disconnect
the panel; omit the script environment option to stop publication. Existing backup
archives, retention policy and database schema are unchanged.
