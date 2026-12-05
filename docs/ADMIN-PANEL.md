# Admin panel — full-page area

The two admin dialogs that used to sit on top of the library are gone. Management now lives
at `/admin`, with its own sidebar, its own addresses and the browser's history working.
Every page reads and writes the existing authenticated admin routes; there is no second API.

## Addresses

| Address | Page |
| --- | --- |
| `/admin` | Overview: measured counts and what needs attention |
| `/admin/works` | Works, with search and a format filter |
| `/admin/works/new` | Add a work: file, record, upload progress |
| `/admin/works/<id>` | Work detail: record / files / collections / access / activity |
| `/admin/collections` | Collections, create and list |
| `/admin/collections/<id>` | Collection detail: search, add/remove works, effect on access |
| `/admin/files` | Files and formats, linked/missing storage, content status |
| `/admin/users` | Users, groups and grants (three tabs) |
| `/admin/users/<id>` | User detail: account actions, groups, access definitions, diagnosis |
| `/admin/settings` | Feature settings (platform administrator only) |
| `/admin/system` | Running version, scope counts, backup statement |
| `/admin/audit` | Tenant activity feed |

These paths are answered with `index.html` by `server.mjs` (`APP_PAGE_PATH`), so a reload, a
bookmark and a shared link all work. The client router is `public/router.mjs`.

## Who sees what

- `admin` and `librarian` see the content, file and access pages; the server checks
  `canManageAccess()` again on every request, so hiding a link is not the control.
- `/admin/settings` and `/admin/system`'s platform values are limited to the deployment's own
  administrator (`role = admin` **and** the tenant is `DEMO_TENANT_ID` on the server). A tenant
  administrator gets an explicit "platform administrator only" page, not an empty form.
- Every query is tenant-scoped by `withTenant()` and row-level security. The activity feed
  also carries an explicit `tenant_id` filter; the tenant tests prove that removing it lets
  another tenant's rows through, so both layers are deliberate.
- A reader who opens `/admin` is redirected to `/` with a short notice.

## Managing users

`user-admin.mjs` serves `/api/admin/users`; `public/admin-users.mjs` draws it.

**Off by default.** Set `LOCAL_USER_ADMIN=1` only on a deployment that owns its users (an
institution's own installation). Without it the list can be read but every change answers
409 `USER_ADMIN_OFF`. Do not set it on a deployment that serves LibEdge customers without
first checking that every such tenant carries a LibEdge mark.

| Request | Who | Effect |
| --- | --- | --- |
| `GET /api/admin/users?q=&offset=` and `/<id>` | admin, librarian | list (50 per page) / one account |
| `POST /api/admin/users` | admin | create; returns a temporary password once |
| `POST /api/admin/users/import` `{csv}` | admin | up to 500 rows: e-mail, name, role (`,` or `;`) |
| `PATCH /api/admin/users/<id>` `{name, role}` | admin | rename or change role |
| `POST /api/admin/users/<id>/password` | admin | new temporary password (also reopens a closed account) |
| `POST /api/admin/users/<id>/disable` | admin | remove the password; nothing is deleted |

Rules the server enforces:

- only the signed-in tenant (row-level security and an explicit `tenant_id` filter), and the
  actor's role is re-read from the database;
- tenants with any LibEdge mark (`libedge_kind`, `libedge_ref`, or a user with
  `libedge_user_id`) are read-only here (409), even when user management is on;
- nobody changes their own role, closes their own account or resets their own password here;
- a role change, reset or close ends the user's sessions;
- an import cannot create administrators; an address already used by any tenant is refused,
  because sign-in resolves the tenant from the address;
- changes are audited as `user.create`, `user.update`, `user.password_reset`, `user.disable`,
  never with a password.

Not provided yet: e-mail invitations, a forced password change at first sign-in, groups in the
import file. The grant and diagnosis dropdowns still read the workspace's first 200 users.
Local accounts sign in under **Yönetici girişi** on the sign-in screen, whatever their role
(in institution mode, `BRAND_MODE=institution`, the form is open to everyone).

## Where the numbers come from

`GET /api/admin/workspace` returns this tenant's works (with assets), collections, users,
groups and group membership, plus the tenant name and the acting role. `GET /api/grants`
returns the tenant's grants. `GET /api/admin/activity` is the read-only audit feed
(`audit_events`), with an optional `objectType=work|collection` filter.

The pages never invent a value:

- no storage-byte totals (the schema has none);
- no backup timestamp or success state (the application does not measure backups; the page
  says so and points at the operations procedure);
- a format badge only appears when a real asset row exists;
- a missing `storage_key` is shown as "file not linked", not as ready.

## Adding a work

`/admin/works/new` is the panel's own upload. It posts the same multipart `/api/upload` route the
library dialog uses (`file`, `title`, `subtitle`, `authors`, `language`, `year`,
`publisher`, `subjects`) plus `contentType`: **Kitap** (`monograph`), **Makale**
(`article`) or **Tez** (`thesis`). The server stores the type in `works.content_type`.

- The upload is an `XMLHttpRequest` because the browser upload event gives a real percentage;
  the page shows the bytes and never navigates away mid-upload.
- A duplicate, a file over 300 MB, a wrong format or a network failure is shown in place; the
  form keeps its values and the button becomes **Yeniden dene**, so the file does not have to
  be chosen again.
- On success the cached workspace is refreshed and the same flow opens the new work's detail
  page; the old library dialog is not shown.
- Admins and librarians are sent here by the library's **Kitap ekle** button; a publisher keeps
  the dialog because the panel is closed to that role.

## Work detail

Five tabs, all on the same address:

- **Künye** — bibliographic fields with an edit form. A shared (global) catalogue record is
  refused by the server and the refusal is shown; a tenant cannot edit it from here.
- **Dosyalar** — one row per asset: format, storage link, page count, content status and the
  copy/download/print/watermark flags.
- **Koleksiyonlar** — memberships with add/remove; removing a work never deletes it.
- **Erişim** — the grants that cover this work, computed with the same `grantMatchesBook()`
  the reader enforces, plus the existing `diagnoseAccess()` result for a chosen reader.
- **İşlem geçmişi** — audit rows for the work: record edits, asset reads/downloads and
  collection membership changes.

## Collection detail

Search works, add and remove them, and see the access consequence on the same screen: the
collection-scoped grants, their state, and how many of this collection's works each grant
covers. Membership changes widen or narrow a grant's coverage; the grant row itself is never
rewritten.

## Tests

```bash
# Full panel against a real PostgreSQL (tenant isolation, grants, activity feed, browser flow)
PLAYWRIGHT_MODULE=file:///C:/Users/OWNER/node_modules/playwright/index.mjs \
CHROME_PATH='C:/Program Files/Google/Chrome/Application/chrome.exe' \
  node test/admin-workspace.integration.mjs

# Feature settings page, in place language switch, phone width
PLAYWRIGHT_MODULE=... CHROME_PATH=... node test/admin-ai-ui.browser.mjs

# Add a work: progress, duplicate/retry, content type, success navigation
PLAYWRIGHT_MODULE=... CHROME_PATH=... node test/admin-upload.browser.mjs

# Addresses, reader redirect, session expiry, unsaved form, activity limits
PLAYWRIGHT_MODULE=... CHROME_PATH=... node test/admin-navigation.browser.mjs

# Browser back/forward with an unsaved form: dismiss keeps the values, accept navigates
PLAYWRIGHT_MODULE=... CHROME_PATH=... node test/admin-form-history.browser.mjs

# Router table
node --test test/router.test.mjs

# User management: roles, tenant isolation, sessions, CSV import, LibEdge read-only
node test/user-admin.integration.mjs
node --test test/user-admin.test.mjs
```

The activity endpoint's two controls were verified by mutation: removing the role guard makes
the "reader activity 403" check fail, and bypassing `tenant_id` makes "B cannot read A
activity through an id" fail.

## Known limits

- The panel is not a catalogue editor for shared records; that stays with LibEdge staff.
- Upload stays on the library's "Kitap ekle" dialog (publisher/admin) rather than moving to
  the panel in this change.
- The activity feed shows the last 100 tenant rows (the work tab the last 50) and says so on the
  page. There is no pagination or date filter yet.
- Unsaved form edits ask before an internal link, a reload/close (`beforeunload`) or the
  browser's back/forward buttons. Dismissing the question restores the same entry and keeps the
  form's values; accepting it performs the navigation. A successful save clears the state, so
  the next navigation does not ask.
- A session that expires while a page is open is shown as **Oturum sona erdi** with a sign-in
  link; direct addresses after expiry fall back to the login screen.

