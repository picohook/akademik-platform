# Belgelerim — local document prototype

This is an isolated prototype on top of the current Reader. It is not wired to the
catalogue, the admin upload path, AI, translation, the research board or server
annotation sync.

## Run

```bash
cd spike/app
npm install
LOCAL_DOCUMENTS_PROTOTYPE=1 npm start
```

The platform setting defaults to **off**. In database mode an admin changes it at:

```text
GET /api/admin/local-documents
PUT /api/admin/local-documents  {"enabled": true|false}
```

`LOCAL_DOCUMENTS_PROTOTYPE=1` is a local/demo override only and is ignored in
production.

## What is local

- PDF and EPUB bytes are read with a file picker and stored in IndexedDB
  (`libread-local-documents`), separate from `akademik-offline` downloaded books.
- Notes, highlights, bookmarks and progress are kept in the same local database.
- “Bu oturumda aç” keeps the blob in memory; “Bu cihazda sakla” persists it.
- Re-linking uses the SHA-256 of the selected file. A changed file is rejected and
  old notes are not applied.
- Backup export can optionally include document files. Import without files leaves
  the record needing a re-link.
- Removing a local record deletes only the local copy; the source file is untouched.
- Local document paths do not call `/api/upload`, `/api/books/:id/file`,
  `/api/progress`, `/api/annotations`, `/api/ai/selection` or the research board.

## Acceptance tests

```bash
# Real PostgreSQL for platform-admin authorization and audit
node test/local-docs-admin.integration.mjs

# Default-off / production demo-flag guard and store/audit unit tests
node --test test/local-docs-settings.test.mjs test/local-docs-demo-flag.test.mjs

# Real Chrome/Playwright: PDF/EPUB rendering, selection, isolation,
# session-only files, network privacy and setting-off behavior
PLAYWRIGHT_MODULE=file:///C:/Users/OWNER/node_modules/playwright/index.js \
CHROME_PATH='C:/Program Files/Google/Chrome/Application/chrome.exe' \
  node test/local-documents.acceptance.browser.mjs

# Backup with/without files, re-link hash mismatch, quota failure
PLAYWRIGHT_MODULE=file:///C:/Users/OWNER/node_modules/playwright/index.js \
CHROME_PATH='C:/Program Files/Google/Chrome/Application/chrome.exe' \
  node test/local-documents-backup.browser.mjs
```

## Known limits

- Browser storage can be cleared; export notes/positions.
- File handles are not kept across reloads; persistent documents use the stored blob,
  otherwise re-link is required.
- The prototype does not encrypt IndexedDB. Account-scoped records are hidden after
  logout, but this is not encryption.
- The corporate catalogue, admin design, mixed reading lists, OCR, DOCX and translation
  are out of scope.
- The setting is checked again for every local open. Turning it off does not delete
  existing local records; the footer “Yerel veriler” entry remains available for
  export/removal, and an already-open reader is not interrupted.
- First-load failure is fail-closed: no cached setting means off. If the server is
  offline, the last known setting is used; an unknown setting is never treated as on.


