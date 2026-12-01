# Belgelerim — local documents as a full page

`/documents` is the reader's own workspace: documents that never leave the device. It is a
normal page now, not the small dialog it started as. The platform switch is still owned by the
platform administrator (`/admin/settings`); turning it off does not delete anything and the
page remains reachable for backup and removal.

## What the page does

- Lists single files the reader opened (session-only or stored on this device) **and** the
  PDF/EPUB files found in folders the reader linked.
- Search, sort (newest, title, size, status), format filter, list and cover views.
- A compact "continue reading" strip for the most recent local reading position.
- Linked folders and their subfolders in the left panel, with counts.
- Note backup/export and import, with or without single-file blobs.

## Linking a folder

`Klasör bağla` asks for a folder and lists its supported files in place.

- **File System Access API** (Chromium): a directory handle is kept in IndexedDB. Permission is
  queried on every visit; "İzni yenile" calls `requestPermission({ mode: 'read' })` from a
  click. Permission and continued access are never guaranteed: the browser can forget the
  handle, the reader can revoke it, and a moved folder breaks it.
- **Fallback** (Safari, Firefox): `<input type="file" webkitdirectory>` supplies the files for
  this page load only. Metadata is stored; the files are not. After a reload the folder is
  listed and "Klasörü yeniden seç" asks for it again.
- Only read permission is requested. Nothing in this path uploads, edits or deletes a source
  file, and no file name, path, document text or note is sent to the server or a third party.
- Opening a local PDF/EPUB, closing/reopening it and reloading make no server content API
  request. In particular there is no OCR lookup for a `local:` asset: the reader falls back to
  the PDF text layer. The app shell still calls its session/config/catalog endpoints during a
  page load, but those calls carry no local document id, title, path, content or note. A v160
  live check found four `400 /api/ocr/local:<uuid>` requests on a local PDF open (the local
  UUID only); this was pre-existing v159 behaviour and is removed by the local-OCR fix.
- Folder contents are **not** copied into IndexedDB. A document record keeps the hash, notes
  and reading position; the bytes are read from the folder when the document is opened.
- A folder file's identity is its owner, folder and relative path (with its hash): reopening
  the same file reuses the same document row, so its notes and position are found again. The
  old build could create a second row on reopen; page load now merges rows with the same path
  and hash into the oldest row, moving every note and the latest reading position first, and
  only then deleting the duplicate. The move is one IndexedDB transaction and an error calls
`tx.abort()` explicitly, so notes or a position cannot commit while the source row is still
there; running the repair again finishes it, and a second run on clean data is a no-op. A
changed file at the same path is a different hash and is
  not merged, so old notes are not moved onto new bytes.

## Reading a file from a folder

Opening reads the file, computes its SHA-256 and compares it with the stored hash:

- first open: the hash and the file's size/timestamp snapshot are recorded;
- hash matches: the document opens with its notes and reading position;
- size or timestamp changed: the row says **İçerik değişti**, no plain "open" action is
  offered, and the page says old notes will not be applied. "Yeniden bağla" expects a file
  with the same content; "Bağlantıyı kaldır" detaches the record without deleting its notes;
- file no longer in the folder: the row stays as **Dosya bulunamadı**; its notes stay, and
  re-linking the same content brings them back.

The hash check on the single-file path (`relinkLocalDocument`) is unchanged, so a different
file is still refused rather than silently gaining another document's notes.

## Two separate removals

- **Bağlantıyı kaldır** (folder or single document): removes the link/file row and detaches
  the record (`folderId: null`, `detachedAt`). Documents, notes, highlights and reading
  positions are kept and remain exportable.
- **Yerel notları sil** (on a detached or single-file record): deletes the local record, its
  notes and its reading position. This is a separate, explicitly labelled action.

## Backup

`Not yedekleme ve geri yükleme` exports a JSON file with notes, highlights, positions and
document metadata. Single-file blobs are optional. Folder contents are never added to the
backup. Import restores the records; a record whose bytes are not in the package asks for a
re-link.

## Reader integration

The existing PDF.js / epub.js reader is reused: `openDocument()` hands it the file and the
local record, so notes and positions go through the same local code paths as before. The page
keeps its folder selection, filters and scroll position when a document is opened and closed;
while reading, the left panel can be folded away with the bottom-left button.

## Native picker verification

Checked by hand in a headed Chrome 157 with a dedicated persistent profile and a disposable
test folder (`makale.pdf` plus `alt/kitap.epub`):

| Step | Observed |
| --- | --- |
| Link | The Windows picker opens; the page asks `showDirectoryPicker({mode:'read'})` only |
| Grant | Chrome asks to view and copy files; after Allow the folder and both files appear |
| Reload | Files are still listed; no picker and no permission request |
| Restart | The handle survives a browser restart with the same profile |
| Cancel | Esc in the native picker adds no folder and leaves the page usable |
| Permission loss | The row asks for permission again and does not request it until clicked |
| Re-grant | Clicking the renewal action asks for read access and the files return |

This is not a CI test: it drives a native Windows dialog and Chrome's permission bubble through
UI Automation on an interactive desktop. Chrome's bubble is not shown in every run (selection
alone can grant the handle), and `Browser.resetPermissions` does not always revoke a File
System Access grant, so the matrix above is evidence from manual runs, not a deterministic
assertion. The automated suite below covers the page logic through the directory-input
fallback.

## Tests

```bash
# Folder linking (fallback path), opening, notes, missing/changed files, unlink vs delete,
# privacy and account isolation, against a real Chrome
PLAYWRIGHT_MODULE=file:///C:/Users/OWNER/node_modules/playwright/index.mjs \
CHROME_PATH='C:/Program Files/Google/Chrome/Application/chrome.exe' \
  node test/documents-page.browser.mjs

# Existing local-document guarantees, now driven through the page
PLAYWRIGHT_MODULE=... CHROME_PATH=... node test/local-documents.acceptance.browser.mjs
PLAYWRIGHT_MODULE=... CHROME_PATH=... node test/local-documents-backup.browser.mjs
PLAYWRIGHT_MODULE=... CHROME_PATH=... node test/integration-local-language.browser.mjs

# Folder scan, tree and path handling without a browser
node --test test/local-folders.test.mjs

# Notes survive close/open, F5 and a re-open from the folder (PDF + EPUB), and an older
# duplicate row is merged without losing notes or position
PLAYWRIGHT_MODULE=... CHROME_PATH=... node test/local-notes-reopen.browser.mjs

# The repair rolls back if interrupted and is idempotent: no source row is deleted before
# the note and position move commits
PLAYWRIGHT_MODULE=... CHROME_PATH=... node test/local-notes-merge-safety.browser.mjs

# Local PDF/EPUB open, close/open and F5: no content API call, no OCR call, no local id sent
PLAYWRIGHT_MODULE=... CHROME_PATH=... node test/local-documents-network.browser.mjs
```

## Known limits

- Browser storage can still be cleared; export notes/positions.
- The fallback folder path cannot re-read a folder without a new pick; that is a browser
  limitation, stated in the UI.
- A detached record whose bytes exist only in the file picker is "ready" for this page load;
  after a reload it asks for the file again.
- IndexedDB is not encrypted; account-scoped records are hidden after sign-out, not encrypted.
- OCR, DOCX and translation are out of scope.

