# 2026-11-30 — Release candidate: local documents + reader language

Read-only production verification for PR #100. No merge, image push or production
deploy was performed while preparing this record.

## Candidate

| Item | Value |
| --- | --- |
| Tested code candidate | `2a1a664202f7ac4bf2abd5633196710f425a25a4` |
| Test-only auth assertion | `2f1f7d8cbe629ad4be2659d90d90d925e34fc9b9` |
| Candidate branch | `integration/97-98-99` |
| Base | `main` at `76bef4b` (unchanged at verification time) |

## Actual production Reader

The historical container name is **not** evidence of the running version.

| Item | Value |
| --- | --- |
| Traffic-serving container | `libedge-oracle-v136-web` |
| Host ports | `127.0.0.1:3001` and `127.0.0.1:3004` → container `3000` |
| Running image tag | `libedge-oracle-v157:session-76bef4b-20261105t213329z` |
| Running image ID | `sha256:20f0c37f793574d5821615d8e77318a6dc70b8f59ff8d91624d65dfb2fc39e67` |
| Restart policy | `unless-stopped` |
| Network | `libedge-oracle-v136` |
| Started at | `2026-11-05T21:34:03Z` |
| Live version/build | `157` / `b12a6e4-public-1f051ee-session-76bef4b` |

Traffic proof: `http://127.0.0.1:3001/api/config` and the public
`https://elibrary.libedge.com/api/config` both report version `157`; the container
publishes both `3001` and `3004`. `cloudflared tunnel info libedge-oracle` reports
origin IP `92.5.157.233` (linux/arm64). No container-name filter (`v136`) was used
to infer the image.

## Preserved restart configuration

Read-only `docker inspect` confirmed the current container has all required keys;
secret values were not read or recorded.

- Environment key set is complete (only key names checked).
- Restart policy `unless-stopped`.
- Network `libedge-oracle-v136`.
- Port bindings `3000/tcp → 127.0.0.1:3001` and `:3004`.
- Mounts:
  - `/home/ubuntu/libedge-oracle-v136/seed` → `/app/public/seed` (RO)
  - `/home/ubuntu/libedge-oracle-v136/backups` → `/backups` (RW)
  - `/home/ubuntu/libedge-oracle-v136/data/uploads` → `/app/public/uploads` (RW)
  - `/home/ubuntu/libedge-oracle-v136/data/ocr` → `/app/public/ocr` (RW)

A normalized comparison of current vs rollback container (restart policy, network,
ports, mount set, unique environment-key set) was **empty**.

## Rollback target

| Item | Value |
| --- | --- |
| Rollback container | `libedge-oracle-v136-web-before-session-20261105T213329Z` |
| Rollback image tag | `libedge-oracle-v156:public-1f051ee-arm64` |
| Rollback image ID | `sha256:5d37eb1865b6bb734ce4e1e393c47fabf8b8e7629b279fa0582c3b51ab238376` |
| State | `exited (137)` |
| Restart policy | `unless-stopped` |

**Rollback plan:** stop and uniquely rename the current container, rename the rollback
container to the expected traffic name if needed, and start the retained rollback
container. Keep the DB, network, mounts, credentials and tunnel unchanged. The current
container image remains the rollback for the next release. Do not run this while
preparing the candidate.

## Post-deploy gate

`GET /api/config` must return exactly:

```json
"localDocumentsEnabled": false
```

“Belgelerim” remains off. No migration is required: the switch uses existing
`app_settings` and `admin_audit_log`. If a platform admin enables it later, the setting
is explicit; missing configuration is treated as off.

## Authorization gate

- Anonymous `GET/PUT /api/admin/local-documents` → **401 authentication required**.
- Signed-in librarian, reader or other-tenant admin → **403 yetkiniz yok**.

The integration admin test now asserts both cases: 20/20 PASS.

## Test note

No application code changed after the candidate tests. Only the auth integration test
was changed and rerun. Other previously passed suites were not rerun for this
documentation record.
