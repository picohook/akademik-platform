# 2026-11-30 — Release candidate: local documents + reader language

This record began as a read-only pre-release verification. The candidate was later
merged and deployed; the deployment and live-acceptance result is appended below.

## Released result

| Item | Value |
| --- | --- |
| Released code `main` | `3737852c95fb65235100221e3be1764491d8c44e` |
| Running image | `libedge-oracle-v158:3737852-arm64` |
| Running image ID | `sha256:79f33115a2d77fe07e62ade1d6a313dbc470653fd0626ffb9274a9ed24486199` |
| Live build | `158` / `3737852c95fb65235100221e3be1764491d8c44e` |
| Preserved v157 rollback | `libedge-oracle-v136-web-before-release-3737852` |
| Old v156 backup | `libedge-oracle-v136-web-before-session-20261105T213329Z` |

Merge order included #101/#102 target changes that arrived while #100 was open; the
released application tree therefore differs from the original `2a1a664` candidate in
`public/index.html`, `public/styles.css` and `public/sw.js`. The final `main` tree was
tested before release.

## Live acceptance — 2026-11-30

Real production browser session (`reader`) through LibEdge SSO:

- `GET /api/config`: `version=158`, `buildSha=3737852c95fb65235100221e3be1764491d8c44e`,
  **`localDocumentsEnabled:false`**
- `/api/health`: `ok`, `db`
- SSO login: **PASS** (role `reader`)
- Catalog: 12 accessible books, 11 PDF + **1 EPUB** (`Scientific Writing for Health Research`)
- Live PDF: `A Guide to Responsible Research · PDF`, canvas rendered
- Live EPUB: `Scientific Writing for Health Research · EPUB`, iframe rendered
- Both formats: `Görünüm` → `Appearance` → `Görünüm`
- Document text and EPUB position unchanged across the language switch
- `Belgelerim` menu hidden; **not opened**
- Page errors: none; 31 acceptance checks passed

The temporary validation container was demo-mode only (no `DATABASE_URL`), stopped and
removed before traffic switch. The protected env snapshot was mode 0600 and deleted;
no secret values were read or recorded.

For the pre-release details below, “no deploy” reflects that earlier phase.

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

The normalized comparison above proves only the **shape** (restart policy, network,
ports, mount set, unique environment-key names). It does **not** prove that secret or
environment **values** match. New releases must inherit the actual values from the
existing protected production configuration; key matching alone is insufficient.

## Primary rollback target: the running v157 container

The current v157 container is the primary rollback target. Preserve it, with its
configuration, before replacing it.

| Item | Value |
| --- | --- |
| Primary rollback container | `libedge-oracle-v136-web` (before release) |
| Primary rollback image tag | `libedge-oracle-v157:session-76bef4b-20261105t213329z` |
| Primary rollback image ID | `sha256:20f0c37f793574d5821615d8e77318a6dc70b8f59ff8d91624d65dfb2fc39e67` |
| Restart policy | `unless-stopped` |
| Network | `libedge-oracle-v136` |
| Ports | `127.0.0.1:3001`, `127.0.0.1:3004` → `3000` |
| State | running at verification time |

```text
secure release sequence:
1. Create the new image/container but bind a temporary/alternate port first.
2. Reuse the existing protected env files; never print, copy to logs, or commit values.
3. Validate new container health/config/reader before touching the traffic container.
4. Stop and rename the running v157 container to a unique preserved name, e.g.
   libedge-oracle-v136-web-before-release-<candidate-sha>.
5. Attach the new container to the same network/mounts/ports and start it.
6. If validation fails: stop/remove the new container, rename the preserved v157
   container back to libedge-oracle-v136-web, and start it.
```

The v157 image and preserved container must not be removed or overwritten during the
release. No secret values may appear in logs, shell traces, PR text or evidence.

### Protected production configuration sources

Only paths, owners and modes were checked; contents were not read or recorded.

```text
/home/ubuntu/libedge-oracle-v136/config/web-runtime.env                         0600 ubuntu:ubuntu
/home/ubuntu/libedge-oracle-v137/config/production-integration/reader-integration.env  0600 ubuntu:ubuntu
/home/ubuntu/libedge-oracle-v137/releases/b12a6e4-20261103T1038Z/config/web-release.env 0600 ubuntu:ubuntu
```

The new container must use the protected files that produced the current production
environment (or an equivalent root/owner-only snapshot), via `--env-file`/protected
runtime configuration. Do not reconstruct values from environment-key names. Do not
use `set -x`, echo environment values, or pipe `docker inspect` env values to logs.

## Old backup only

The previous v156 container is retained only as an older fallback, not the primary
rollback:

| Item | Value |
| --- | --- |
| Old backup container | `libedge-oracle-v136-web-before-session-20261105T213329Z` |
| Old backup image tag | `libedge-oracle-v156:public-1f051ee-arm64` |
| Old backup image ID | `sha256:5d37eb1865b6bb734ce4e1e393c47fabf8b8e7629b279fa0582c3b51ab238376` |
| State | `exited (137)` |

Keep DB, network, mounts, credentials and tunnel unchanged. No rollback was executed
while preparing this record.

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

## Belgelerim enabled — live acceptance (2026-11-30)

Platform admin setting was enabled through the existing admin API, not SQL:

- `GET /api/admin/local-documents` before: `{ enabled:false }`
- `PUT /api/admin/local-documents` body `{ "enabled": true }` → 200 `{ ok:true, enabled:true }`
- `/api/config` after: **`localDocumentsEnabled:true`** (version 158 / buildSha 3737852c95fb65235100221e3be1764491d8c44e)
- Audit row: `local_documents.settings.update`, actor `8e6abd5f-...`, before `null`, after `{ enabled:true }`, at `2026-11-30T17:57:47Z`

Live local-document acceptance used safe sample PDF/EPUB files in the admin browser:

| Check | Result |
| --- | --- |
| Belgelerim visible after enable | PASS |
| Initial local document list | empty on this admin profile |
| Persistent PDF `live-acceptance-persistent.pdf · PDF` | PASS |
| Highlight/note saved | PASS — 2 annotations |
| TR→EN→TR with open draft | PASS — title, document text, draft and page preserved |
| Persistent reload | PASS — document and 2 notes reopened |
| Session-only PDF after reload | PASS — not persistently stored |
| Local EPUB `live-acceptance.epub · EPUB` | PASS |
| EPUB advance and TR→EN→TR | PASS — title, text and position preserved |
| Backup export with files | PASS |
| Restore in separate browser profile | PASS — 4 checks; note count 2 |
| Local document/note API requests | none for notes; a later v160 check found a pre-existing OCR lookup (see correction below) |
| External HTTP(S) requests from local operations | none (only same-origin `blob:` URL observed) |

The feature remains **enabled**. No existing user local records were cleared, and
“Belgelerim” was not used to remove records. The preserved v157 rollback container
remains untouched.

> **Correction (2026-12-01):** the v160 live acceptance found four
> `400 /api/ocr/local:<uuid>` requests when a local PDF was opened. Only the local UUID
> left the device (no title, path, text or note). This was pre-existing v159 behaviour; the
> local-OCR fix skips the OCR lookup for `local:` assets and adds a no-content-API request
> test. The YouTube CSP finding is separate and the policy was not loosened.
