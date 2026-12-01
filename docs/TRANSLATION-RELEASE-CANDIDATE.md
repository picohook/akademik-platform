# Translation release candidate — migration 032 and rollback notes

**Status:** release candidate preparation only. No merge, deploy or production migration has been performed. Translation stays off.

## Base / difference

```text
current main:       0f54929  docs: record the authenticated v160 live acceptance
previous report:    a7c2d00
difference:         docs-only
                    PROJECT-STATE.md
                    docs/deployments/2026-12-01-v160-fullpage.md
```

`a7c2d00..0f54929` contains no application, migration or runtime change. The panel acceptance record is `0f54929`; the earlier `a7c2d00` was the previous docs snapshot.

## Candidate order

1. **#109** backend endpoint/settings/quota/migration.
2. **#111** reader/admin UI (stacked on #109).
3. Only after both are reviewed, rebase/merge in that order. #111 must be rebased onto the final #109 merge commit; the UI branch is not independently mergeable.

Final candidate SHAs are reported by the last test run and PR head values; this document does not authorize a merge.

## Migration 032 — additive table

`db/migrations/032-translation-usage.sql` creates:

```text
translation_usage_daily
  day       date
  scope     text check (global|user)
  subject   text          ('-' for global, user id for user)
  used      integer       completed translations (refunded on error/timeout/cancel)
  attempts  integer       provider attempts (never refunded)
  primary key (day, scope, subject)
```

It adds an index, grants `select, insert, update, delete` to `akademik_app`, and has no RLS policy. The table contains only counters; it has no tenant content, selected text, translation, token or provider payload. The lack of RLS is deliberate because the global counter is shared across tenants; API access remains admin-only and the translation response exposes no counters.

## Rollout order

1. Back up the database and record the current application image/container.
2. Apply migration 032 as the database owner (not `akademik_app`).
3. Deploy the #109 application with `TRANSLATION_ENABLED=0` and no stored `translation` setting. The new table is unused.
4. Deploy #111 UI only after #109 is settled.
5. Translation remains off until an authorized platform admin enables it; enabling is a separate operational decision.

The migration is additive. It does not alter `works`, `collections`, grants, `ai_usage_daily` or any existing counter.

## Backward compatibility / rollback

- The **old application** before #109 does not reference `translation_usage_daily`; the extra table is inert.
- Rolling back #111 alone is safe: the #109 endpoint remains default-off.
- Rolling back #109 alone is safe for the old application; leave the table in place while any new-version request can still reach the database. Do not drop the table as part of an application rollback.
- To remove the feature permanently: turn translation off, wait for in-flight requests, roll back both applications, then drop the table in a separately approved migration. No selected text or translation is stored, so there is no content cleanup.
- The table has no RLS, so rollback does not require tenant-policy changes.
- The old application's startup does not run migration 032; migration application is an explicit deployment step.

## Test boundary

- Translation integration/unit tests use a local HTTP provider double; they do not call Cloudflare/Gemma.
- UI tests use Playwright route doubles; they do not call a provider.
- The prior 48-example Gemma pilot is a separate research result and is **not rerun** by this release candidate.
- Production translation remains off; no production migration is applied in this work.
