# 2026-12-02 — v165: linked translation language pair

## Released result

| Item | Value |
| --- | --- |
| Application version | **165** |
| Merge | `e674658df80a1840a5412d733452ca4bb8ed0cb8` (PR #116) |
| Image | `libedge-oracle-v165:e674658-arm64` |
| Image ID | `sha256:17b9cd32d9efdb90ef6ff5a92c79de6f33baeeb1159a0b57759f5fcbf03f3256` |
| Base image | `libedge-oracle-v164:048fcc0-arm64` |
| Live container | `libedge-oracle-v136-web` |
| Primary rollback | `libedge-oracle-v136-web-before-release-e674658` — v164, stopped |
| Rollback image | `libedge-oracle-v164:048fcc0-arm64`, `sha256:cdaaaf670902080d62d0377f0d4add8c607c6d52e585ef30e78851f0c029993a` |
| DB migration | none in v165 |
| Translation | **Beta open**, unchanged |
| Quotas | 3/min, 20/user/day, 60/global/day; attempts 40/120 |
| Local documents | enabled |
| Explain/Summarise | unchanged |

## Behavior

- Source Turkish → target English.
- Source English → target Turkish.
- Changing the target flips the source to the opposite language.
- UI language remains independent.
- A language change:
  - does not submit a translation request;
  - clears the previous result;
  - aborts an in-flight old request so its response cannot overwrite the panel;
  - resets local-document transfer consent.

## Tests

```text
translation-ui.browser       56 checks PASS
translation-ui-epub.browser  18 checks PASS
i18n-language                4/4 PASS
```

The browser tests use a provider route double. No real provider call was made by this
release acceptance.

## Live acceptance — 2026-12-02 — PASS

Live v165 UI, PDF and EPUB panels, with `/api/translation` fulfilled by a browser route
double:

- Source/target pair matched in both directions in PDF and EPUB.
- Changing source/target produced **0** `/api/translation` requests.
- Existing result was cleared on language change.
- In-flight result protection is covered by the targeted tests.
- Local PDF and local EPUB consent reset on language change and required re-check.
- 27 live checks passed; 2 mocked translation responses; **0 real provider calls**.
- `translationEnabled:true`, `localDocumentsEnabled:true`.
- Effective quotas remained 3/20/60 and 40/120.

Production usage table at the time showed `2026-12-02: global 5 used / 5 attempts`. The
acceptance itself made only 2 mocked browser requests and no provider call; that counter
increase is not attributable to this acceptance. No translation text was logged.

## Rollback

Primary rollback is v164 `048fcc0`:
`libedge-oracle-v136-web-before-release-e674658` plus
`libedge-oracle-v164:048fcc0-arm64`. Deeper v163/v162 containers remain. Migration 032 is
not dropped; translation can also be closed from the admin setting or
`TRANSLATION_ENABLED=0`.
