# 2026-12-02 — v164: translation Beta, guarded and switched on

## Released result

| Item | Value |
| --- | --- |
| Application version | **164** |
| Merge | `048fcc00152a82047a39baf9bdff77a519627b77` (PR #115) |
| Image | `libedge-oracle-v164:048fcc0-arm64` |
| Image ID | `sha256:cdaaaf670902080d62d0377f0d4add8c607c6d52e585ef30e78851f0c029993a` |
| Base image | `libedge-oracle-v163:b83b960-arm64` |
| Live container | `libedge-oracle-v136-web` |
| Primary rollback | `libedge-oracle-v136-web-before-release-048fcc0` — v163, stopped |
| Rollback image | `libedge-oracle-v163:b83b960-arm64`, `sha256:18c70074603cf0e3d950cfbe363ea2d178094b6de58c8577408893e301423f1c` |
| DB migration | none in v164; 032 remains applied |
| Translation | **Beta, open** |
| Translation setting | `enabled:true`; 3/min, 20/user/day, 60/global/day; attempts 40/120 |
| Local documents | enabled |
| Explain/Summarise | unchanged (no `ai` setting or `LIBREAD_AI_*` change) |

## Release sequence

1. v164 image was deployed with `TRANSLATION_ENABLED=0` and no `translation` admin
   setting. `/api/config` reported `translationEnabled:false`; admin panel showed
   **Kapalı** and the toggle disabled.
2. A separate `TRANSLATION_*` environment was enabled using translation-only field names.
   The admin setting was still absent, so config remained `false`.
3. Admin API enabled the stored `translation` setting with the required quotas. Audit
   recorded `translation.settings.update` with before/after values.
4. The Beta UI notice is shown in TR and EN:
   - TR: “Beta — çeviri hata içerebilir; önemli bilgileri kaynakla karşılaştırın.”
   - EN: “Beta — translation may contain errors; compare important information with the
     source.”

## Live acceptance

- 4 real provider calls total; no automatic retry.
- Catalogue PDF and catalogue EPUB; local PDF and local EPUB.
- All four calls returned successfully; provider usage counter is `used=4`, `attempts=4`.
- Synthetic input remained below the 4,000-character cap.
- Local submit was disabled and `/api/translation` request count stayed **0** before consent.
- Valid `tr↔en` pair required by the language guard; missing/same language cannot submit.
- Note draft and reading position remained unchanged by translation on the local PDF.
- Document text is read-only in the panel; no notes/progress API was called.
- Admin close: stored setting changed to `enabled:false`; `/api/config` reported
  `translationEnabled:false`; a new translation request returned **503
  `translation_disabled`** and made no provider call.
- Admin reopen: stored setting returned to `enabled:true`; config true; Beta left open.
- Audit rows for enable, close and reopen were observed under the existing admin identity.
- No user text or secret values were written to the release record.

## Test evidence

- Isolated v163 Gemma acceptance: 4 provider calls, catalog/local PDF/EPUB, local consent
  and language guard; recorded in `docs/deployments/2026-12-02-gemma-acceptance.md`.
- Guard PR #115: 46 targeted browser checks, including zero network on missing language;
  EPUB regression 10 checks; i18n 4/4.
- SSO fresh login acceptance: `docs/deployments/2026-12-01-v163-sso-campus-nat.md`.

**These are provider/functional acceptances, not a human quality evaluation.**

## Rollback

Primary rollback is v163 `b83b960`/`libedge-oracle-v163:b83b960-arm64`; v162 and deeper containers remain.
Migration 032 is additive and is not rolled back or dropped. Turning translation off is
possible without rollback: set the admin translation setting off, or set
`TRANSLATION_ENABLED=0` and restart the same image.

## Cleanup / constraints

- Temporary catalogue EPUB used for acceptance was deleted through the admin API.
- No production users, grants, existing works or local user data were modified.
- No new provider calls were made after the four acceptance calls.
