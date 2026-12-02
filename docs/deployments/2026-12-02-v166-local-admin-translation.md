# 2026-12-02 — v166: local notes/folders, collection lifecycle, activity, translation usage

## Released result

| Item | Value |
| --- | --- |
| Application version | **166** |
| Main merge | `8304e92883d06bc3f946775ddd48b8f631da13f0` (PR #120) |
| Merge tree | `051095a849cfa890001ea186ac804bf9d4602491` |
| Tested candidate tree | `051095a849cfa890001ea186ac804bf9d4602491` (`7f72cf9`) |
| Image | `libedge-oracle-v166:8304e92-arm64` |
| Image ID | `sha256:a16c2e5f8e5e47e8468639e677311f7a22c0537e459ca81dd3caecb4acabef42` |
| Base image | `libedge-oracle-v165:e674658-arm64` |
| Live container | `libedge-oracle-v136-web` |
| Primary rollback | `libedge-oracle-v136-web-before-v166` — v165, stopped |
| Rollback image | `libedge-oracle-v165:e674658-arm64`, `sha256:17b9cd32d9efdb90ef6ff5a92c79de6f33baeeb1159a0b57759f5fcbf03f3256` |
| Migrations | **033** collection lifecycle/audit indexes; **034** translation metrics |
| Translation | **Beta open**, unchanged |
| Quotas | 3/min, 20/user/day, 60/global/day; attempts 40/120 |
| Local documents | enabled |
| Explain/Summarise | unchanged |

PRs merged:

```text
#117  887355a806a6f0d6e49185352ec776a612ef909a
#118  72082c898f72af4cafbf8c53b872516950f7d612
#119  bd08a05c30d97d610ddcd2f97cbac1bc8ae8f36
#120  7f72cf91c206333e756c648869344f10e90482db
```

The merge commit was created directly on `main`; its tree is byte-identical to the tested
candidate tree. No application or migration changes were reapplied on top of the merge.

## Behavior

- **Notlarım → passage:** catalogue and local PDF/EPUB notes reopen at the saved anchor;
  PDF target highlights are marked active. EPUB applies the target CFI after its chapter
  renders, keeps one render listener per rendition, removes it on clear/destroy, and shows
  the target passage plus a visible CFI badge.
- **Local folders:** explicit Refresh rescans linked File System Access handles and reports
  new/changed/missing files. Unchanged document identity and old notes survive; changed or
  missing files never open with stale notes. Fallback folders keep the separate
  “Klasörü yeniden seç” action.
- **Collections:** archive/unarchive is reversible; permanent delete is limited to empty,
  grant-unreferenced collections with a transaction re-check. Works/files are never deleted.
  Archived collections are removed from active lists and new grant assignment, but existing
  user access is not removed. The panel states this explicitly.
- **Activity:** tenant-scoped date, user and action filters; keyset pagination on
  `(created_at, id)` so equal timestamps are not skipped or repeated.
- **Translation usage:** successful usage, attempts, remaining global/per-user quota,
  failures/timeouts/average latency, and per-user breakdown. Days without samples show
  “Ölçüm yok” instead of zero failures. Only counters and cumulative latency are stored; no
  text, translation, file name/path or token.

## Database backup and migrations

Backup was taken before migration:

```text
Path:     /home/ubuntu/backups/akademik-pre-v166-8304e92.dump
Size:     214K
SHA-256:  f0fb30481bb20601436a66d78ffc440f65798691a670088d8cd6e4401e589c57
```

The dump was restored to isolated `akademik_restore_8304e92` on the same PostgreSQL server
and verified before migration:

```text
6 users, 14 works, 8 annotations, 398 audit rows
archived_at absent, metric columns absent
```

Then, in order:

```text
033 collections.archived_at + audit indexes
034 translation_usage_daily.failures/timeouts/latency_ms/samples
```

Post-migration verification: `archived_at=1`, metric columns=4, audit indexes=2.
Migrations are additive and are **not dropped** on rollback.

## Acceptance

Targeted checks only; unrelated previously-passing suites were not rerun.

- Same test DB with **033 + 034**: admin/tenant integration **131 checks PASS**.
- Live PDF: note create → close → Notlarım → open; `.hl.active = 1`.
- Live EPUB: note create → close → Notlarım → open; correct CFI
  `epubcfi(/6/2!/4,/4/1:0,/6/1:0)`, visible target passage and CFI badge.
- Live folder (real OPFS handle): **1 new, 1 changed, 1 missing**; documents **3 → 3**,
  notes **3 → 3**, unchanged keep document id same.
- Live collections: archive → unarchive → delete on an empty test collection; panel
  explanation visible; grant-referenced collection shows no permanent-delete control.
- Live activity: `collection.` filter, first page 25 rows, next page 19 rows, previous
  enabled; displayed rows match audit actions.
- Live translation summary: per-user usage shown, per-user quota 20/40, remaining global
  55/115, failures/timeouts/average latency “Ölçüm yok” for the pre-measurement period.
- Translation acceptance made **no real provider call**.

## Audit cleanup scope — correction

During post-release cleanup **38 production `audit_events` rows were deleted** with this exact
condition:

```sql
delete from audit_events
 where actor_id = '77777777-7777-4777-8777-777777777777'
    or action = 'collection.acceptance.live';
```

Scope of those 38 rows:

| Count | Kind | Detail |
| --- | --- | --- |
| 30 | **Synthetic** | Direct SQL `generate_series` rows, action `collection.acceptance.live`, no corresponding business operation. |
| 4 | **Real audit trail** | Temporary collection `Live Acceptance 8304`: create, archive, unarchive, delete. |
| 4 | **Real audit trail** | Temporary collection `Live Acceptance 8304 Final`: create, archive, unarchive, delete. |

The 8 real rows were genuine audit events for the temporary acceptance admin's operations on
temporary test collections; their immutable audit trail is now gone. No rows for an existing
user, existing collection, work, file or other production admin action were in scope, because
the condition restricted deletion to the temporary acceptance actor id or the synthetic action
name. Existing admin actions have different actor ids and were not selected.

**Process rule:** audit rows are not temporary resources. They must not be included in cleanup
of test users, test collections, restore databases or build artifacts. Future acceptance should
leave its audit rows labelled and visible; removal requires an explicit, separately reviewed
retention decision.

## Rollback

Primary rollback is v165:

```text
container: libedge-oracle-v136-web-before-v166  (stopped)
image:     libedge-oracle-v165:e674658-arm64
image ID:  sha256:17b9cd32d9efdb90ef6ff5a92c79de6f33baeeb1159a0b57759f5fcbf03f3256
```

The v165 image was started on an isolated port and answered `/api/config` with
`version=165`, `buildSha=e674658…`; it was then stopped. No production traffic was moved.

Rollback does not drop migrations 033/034. Archived collections may appear active again under
v165 because it does not understand `archived_at`; works, files, collection items and grants
remain. Translation metric history remains limited to the period after 034.
