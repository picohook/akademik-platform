# 2026-12-03 — v168: admin warning links, backup status read path (stage 1)

## Released result

| Item | Value |
| --- | --- |
| Application version | **168** |
| Main merge | `fef8120556fb57062e49890879c8aa521afc614d` |
| Main tree | `ee982caad4955cc7b431621e5f3693768267fa60` |
| Image | `libedge-oracle-v168:fef8120-arm64` |
| Image ID | `sha256:431ecbb68792592ed290504c292e58e229b0d6b602fcdd293e1e95cda015c711` |
| Base image | `libedge-oracle-v167:1e88b62-arm64` |
| Live container | `libedge-oracle-v136-web` |
| Primary rollback | `libedge-oracle-v136-web-before-v168` — v167, stopped |
| Rollback image | `libedge-oracle-v167:1e88b62-arm64`, `sha256:6158817f22722e7ebac39cb7f7a2ca258cf79c6dd8e2f9e2f908a33fc6f1a5d4` |
| Migrations | none in v168 |
| Translation | **Beta open**, unchanged |
| Quotas | 3/min, 20/user/day, 60/global/day; attempts 40/120 |
| Local documents | enabled |

## Scope and activation

This is **application-only** deployment. The backup/restore status source is **not
connected**: no status directory was created or mounted, no `LIBREAD_OPS_STATUS_DIR`
was added, and no backup/restore script was changed or run. The panel therefore shows
the “status source is not connected” state. Backup/restore status activation is a
separate stage.

New/changed application files in the image:

```text
spike/app/server.mjs
spike/app/ops-status.mjs                 (new)
spike/app/public/admin-panel.mjs
spike/app/public/admin-warnings.mjs      (new)
```

`spike/app/test/`, `docs/` and `scripts/` are not part of the image layer. The image
inherits the base image's existing `/app/scripts` directory; no script was copied by
this build.

## Preflight and image verification

- v167 image source hashes matched `spike/app` at `1e88b62` for server, admin panel,
  app.js, i18n, index and documents page.
- v168 image hashes matched `fef8120` for all changed files:
  - `server.mjs` `07a90c67fcafb88477daecdc51e705005e85460c18b2abe83a722e865f0afc71`
  - `ops-status.mjs` `e4246eca6a9014af43049dbf0a0dbdc5a1e1743279d3e58616daf0e95b737f12`
  - `public/admin-panel.mjs` `08b9cf1dfbfec6ed1e342fd5e3b5f43019d2085d9f3042bdc8eb7ea106dc1929`
  - `public/admin-warnings.mjs` `38d90a2f1e44087bef1734dffe482e4d22d57a4db61ce156af261adc173739df`
- Unchanged `app.js`, `i18n.mjs`, `index.html` and `documents-page.mjs` hashes matched
  the v167 image.
- Disk before build: 31 GB free (31% used).

The running v167 container's 50 env names and four mounts were copied exactly to the
v168 container. No new mount or env name was added; `LIBREAD_OPS_STATUS_DIR` is absent.
The four mounts remain: seed RO, backups RW, uploads RW, OCR RW.

## Deployment and checks

- Live container started after the explicit cutover approval.
- `GET /api/config`: version **168**, buildSha `fef8120556fb57062e49890879c8aa521afc614d`.
- Public HTML references `app.js?v=fef8120556fb57062e49890879c8aa521afc614d`.
- `GET /` response: `cf-cache-status: DYNAMIC`, not an old `HIT`.
- `public/admin-panel.mjs` and `public/admin-warnings.mjs` served with 200 and contain
  the new warning/scope/status strings.
- `/api/admin/workspace` and `/api/admin/ops-status` return 401 without authentication.
- Production UI fixture (real assets, mocked API auth/workspace/status):
  - overview heading, scope label, four warning links present;
  - system page shows “Yedek durum kaynağı bağlı değil” with no page errors.
- Authenticated live login, book opening and a real platform-admin browser session were
  **not executed**: no authorized production credentials were available, and the task
  forbids changing the DB or creating a test user. This remains a deployment
  verification gap, not a change to the application. The no-auth API protections and
  static module delivery were verified.

## Rollback

```text
container: libedge-oracle-v136-web-before-v168  (stopped)
image:     libedge-oracle-v167:1e88b62-arm64
image ID:  sha256:6158817f22722e7ebac39cb7f7a2ca258cf79c6dd8e2f9e2f908a33fc6f1a5d4
```

No migration is involved. To roll back, stop/replace the v168 container with the preserved
v167 container; do not remove the v168 image until the release is accepted.
