# 2026-12-02 — SSO and Gemma end-to-end acceptance

**Status:** provider acceptance, not a human quality evaluation. No new provider calls were made while recording this file. Production translation remains **off**.

## Fresh SSO login — PASS

A separate clean Chrome profile was opened; no existing admin session was used as proof.

- The account is an **individual** LibEdge account.
- First two attempts used `ctx=institution`; the account is not institution-bound, so they were rejected as `unknown_tenant`. These consumed **2 of the 20** failed-callback slots; no failed-budget stress test was run.
- Successful path:

```text
GET  /auth/libedge/start?ctx=individual  -> 302
POST /auth/libedge/callback              -> 303
final page                               -> https://elibrary.libedge.com/
Reader                                   -> #reader present
GET /api/me                              -> 200
identity                                 -> altan@libedge.com, role: reader
```

Login was performed by the account holder in the separate window; no password was posted to chat.

## Four real Gemma provider calls — PASS

Environment: isolated `libedge-oracle-v163:b83b960-arm64` container, separate PostgreSQL
container, production DB not connected. The authorized development identity was copied
into translation-specific variables only (values are not recorded here):

```text
LIBREAD_AI_ACCOUNT_ID  -> TRANSLATION_CLOUDFLARE_ACCOUNT_ID
LIBREAD_AI_API_TOKEN   -> TRANSLATION_CLOUDFLARE_API_TOKEN
model                  -> TRANSLATION_MODEL=@cf/google/gemma-4-26b-a4b-it
```

Provider usage in the isolated DB:

```text
global: used=4 attempts=4
user:   used=4 attempts=4
total input chars: 230 (limit 4,000)
```

| Flow | Direction | Provider result |
| --- | --- | --- |
| Catalog PDF | TR → EN | ok, 53 input chars, 470 ms |
| Catalog EPUB | EN → TR | ok, 62 input chars, 685 ms |
| Local PDF | EN → TR | ok, 62 input chars |
| Local EPUB | TR → EN | ok, 53 input chars |

Local outputs observed in the UI:

```text
Local PDF EN→TR:
"Yapay zeka, araştırmalarda veri analizini hızlandırır."

Local EPUB TR→EN:
"Artificial intelligence accelerates data analysis in research."
```

Catalog results were rendered in the UI and the provider log recorded `outcome:ok`; the
run was stopped by the harness during the local step, so exact catalog translation strings
were not retained. They are reported as successful provider/UI flows, not as saved text.

An additional local attempt was rejected **before provider dispatch** with
`unsupported_language` (0 chars, no reservation) because the source language had not been
selected. It is not counted among the four provider calls. No automatic retry occurred.

### Local consent

- Before consent, `/api/translation` requests: **0**.
- Submit was disabled for local PDF and local EPUB before consent.
- After consent, one expected request per flow.

**This is not a human quality assessment.** No human rating was done.

## Environment cleanup

After the evidence above was recorded, only this test's resources were removed:

- `gemma-test-app` and `gemma-test-db` containers
- `gemma-test-net` network
- `/home/ubuntu/gemma-test` test files/upload directory
- `/root/gemma-test-app.env` credential copy
- local temporary test files and SSH tunnel

Production `libedge-oracle-v136-web` and production database were not touched. Production
translation remains `translationEnabled:false`.

## Small follow-up

Language-pair guard PR: `fix/translation-language-guard` — SHA
`ba468cb9782342ec149f96ad86965f3b7394fdfd` (PR #115, draft).

- Missing/same source-target language disables Çevir.
- TR/EN explanation is shown.
- Targeted browser test: **43 checks PASS**; missing-language path makes **zero**
  `/api/translation` requests.
- EPUB regression: **10 checks PASS**.
- Not merged or deployed; new provider calls were not made.
