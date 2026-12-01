# 2026-12-01 — v162: translation shipped off, local OCR guard preserved

## Released result

| Item | Value |
| --- | --- |
| Application version | **162** |
| Release code / build SHA | `243bfa1bf741cc1466fb6192aa224495f1bc5097` |
| Main merge tree | `243bfa1` (translation UI merge onto main) |
| Image | `libedge-oracle-v162:243bfa1-arm64` |
| Image ID | `sha256:bcda4b18f9dd9c9366fd668ebd5a21ac501cef11f086574f8d8501fac073af21` |
| Image labels | revision `243bfa1…`, version `162`, created `2026-12-01` |
| Base image | `libedge-oracle-v161:8f0bd2c-arm64` |
| Live container | `libedge-oracle-v136-web` |
| Live config | `162` / `243bfa1…`; `translationEnabled:false`; `localDocumentsEnabled:true` |
| Health | `ok`, `db` |
| Primary rollback | `libedge-oracle-v136-web-before-release-243bfa1` — v161, stopped |
| Rollback image | `libedge-oracle-v161:8f0bd2c-arm64`, `sha256:2212031d…` |
| Secondary rollback | `libedge-oracle-v136-web-before-release-8f0bd2c` — v160, stopped |
| Secondary image | `libedge-oracle-v160:49f3a4c-arm64`, `sha256:1ffcfad2…` |
| DB migration | **032 applied** (`translation_usage_daily`) |
| Translation | **off**: environment `TRANSLATION_ENABLED=0` and no stored admin setting |

## Merge order and SHAs

```text
#110  e4ad2ba  admin collection hardening (already in main)
#112  8f0bd2c  local OCR guard (already in main)
#109  fc6b963  translation backend/migration
#111  00ef930  translation UI (merged into the stacked #109 branch)
#113  243bfa1  correction: bring the #111 merge onto main
```

#111's GitHub base was still `feat/translation-endpoint-off`, so its first merge
(`00ef930`) went into the stacked branch. Corrective PR #113 then merged that exact commit
into `main` as `243bfa1`; no app code changed in the correction. The earlier #112 release
concurrently restored v161 `8f0bd2c`; v162 is deployed on top of it.

## #110 behavior included in v162

#110's admin collection hardening is in this image:

- collection create/update/item writes and their audit rows run in **one transaction**; a
  failed audit insert rolls back the mutation;
- tenant is bound inside the transaction and item rows take the collection's tenant, not a
  re-read request tenant;
- server-side limits: title 200 chars, description 2000 chars, collection 5000 items;
  over-limit writes return 400/409 instead of relying on the browser;
- a duplicate item add is a no-op and does not write a false audit event;
- the audit-failure test seam is driven from the database; the server test hook was removed;
- shell/cache version and one error string were updated with the hardening.

## #112 OCR guard preserved

`getOcrPages()` skips `/api/ocr/...` when the asset id starts with `local:` and returns an
empty manifest, so local PDF/EPUB reads fall back to the client text layer. The #112
`local-documents-network.browser.mjs` test is in the release tree and passed **9/9** on the
RC; live acceptance made no `/api/ocr` request.

## Translation remains off

- #109 backend adds the default-off endpoint, separate settings/quota and additive migration 032.
- #111 adds the reader panel and admin settings UI.
- The deployed environment sets `TRANSLATION_ENABLED=0`; the admin `translation` setting is
  absent (`0` rows). The admin panel shows **Kapalı**, its toggle is disabled, and a
  translation POST returns **503 `translation_disabled`** before any provider call.
- No Cloudflare/Gemma request was made. The 48-example Gemma pilot was not rerun.

## Database backup and migration 032

Backup before migration:

```text
/home/ubuntu/libedge-oracle-v136/backups/akademik-pre-v161-translation-20261201T191901Z.dump
bytes=213035
sha256=09509a835419280084edc0639e1e62a97a253d53d2eb5a1d68a93c1f50e9bc9c
pg_restore -l items=390
```

Migration 032 applied as database owner `akademik` with `ON_ERROR_STOP=1`:

```sql
create table translation_usage_daily (day, scope, subject, used, attempts)
```

Verified after apply:

- columns: `day,scope,subject,used,attempts`
- app role grants: select/insert/update/delete = `true`
- RLS: `false` (shared global counter; no tenant content)
- `app_settings` key `translation`: **0 rows**
- no provider call, no translation content stored

## RC / image traceability

- Tested RC tree: `e328db8`.
- Final app tree `243bfa1` is **byte-identical** to `e328db8`:
  `git diff e328db8..243bfa1 -- spike/app db/migrations` was empty.
- The RC image was built from `e328db8`; the release image was rebuilt from final `243bfa1`
  on the v161 base, with labels revision `243bfa1` and version `162`.
- Temporary demo check of the release image: `version=162`, `buildSha=243bfa1…`,
  `translationEnabled:false`; app.js/admin-panel served 200.
- No separate backend/UI deploy: one image carries both.

## Tests on the released tree

```text
translation-endpoint.integration   57 checks PASS
translation-endpoint unit          6/6 PASS
translation-ui.browser             35 checks PASS
translation-ui-epub.browser        10 checks PASS
local-documents-network.browser    9 checks PASS
selection-note.browser             53 checks PASS
admin-navigation.browser           21 checks PASS
i18n-language.test                 4/4 PASS
admin-workspace.integration        114 checks PASS
client-ip.integration              39 checks PASS
session-startup + access-rules     14/14 PASS
```

UI/backend tests use provider doubles only.

## Live acceptance — 2026-12-01 — PASS

Authenticated production session copied into isolated browser contexts; existing user
local documents were not opened or changed.

- `/api/config`: version 162, build `243bfa1…`, `translationEnabled:false`,
  `localDocumentsEnabled:true`.
- Admin `/admin/settings`: translation card **Kapalı**, toggle disabled; server says
  translation is not enabled.
- Disabled translation POST: **503 `translation_disabled`**, no provider call.
- Catalogue PDF opened; catalogue EPUB opened.
- TR → EN → TR language switch passed.
- Isolated local PDF: note and green highlight created; after close and reopen the note was
  listed and `#highlights .hl.green` count was 1.
- No `/api/ocr` request; no local document id/name/note/payload sent to any API.
- No page JavaScript errors in acceptance context.

## #110 collection live acceptance — session-authenticated API, not browser UI

This check used the existing admin SSO cookie and CSRF token through the production API
(`POST`, `PATCH`, `POST /items`, `DELETE /items`, `GET /api/admin/activity`). It was **not**
a browser form interaction and is not a UI acceptance.

Test collection:

```text
Title: TEST v162 live acceptance 2026-12-01T19:49:55Z
ID:    8aaef768-6fc1-422c-b860-9d8fbea4c298
```

Results:

- 201-character title: **400** `title too long: max 200 characters`
- 200-character title: **201 Created**
- rename: **200**
- add work `0de0fa03-a7ba-5500-87a2-c5010ec90c8f`: **201**, `item_count` 1
- remove that work: **200**, `item_count` 0
- audit events verified for `collection.create`, `collection.update`,
  `collection.item.add`, and `collection.item.remove`
- no collection-delete API exists; the test collection was left **empty**
- no SQL delete was used; existing works and grants were not changed

## Rollback

Primary (v161, current pre-translation release):

```bash
sudo docker stop libedge-oracle-v136-web
sudo docker rename libedge-oracle-v136-web libedge-oracle-v136-web-v162-failed-243bfa1
sudo docker rename libedge-oracle-v136-web-before-release-243bfa1 libedge-oracle-v136-web
sudo docker start libedge-oracle-v136-web
```

Secondary v160 container/image remains stopped. Migration 032 is additive and is **not**
dropped on rollback; v161/v160 ignore the table. No local user data is part of the rollback.

## Constraints observed

- Translation was not enabled; no real provider call.
- No 48-example pilot run.
- Existing local documents/notes/positions were not deleted or migrated.
