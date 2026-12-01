# Translation production configuration and launch plan

**Current state:** translation is **off** in production (v163). Do not enable it until a
separate launch decision. This document prepares the configuration; it does not apply it.
Explain/Summarise (`LIBREAD_AI_*` and the `ai` admin setting) are untouched.

## Separate translation configuration

Use a translation-only credential and these environment fields. The values are injected
from the secret store at launch; they are not stored in this repository or the admin panel.

```text
TRANSLATION_ENABLED=0                    # keep 0 until launch
TRANSLATION_PROVIDER=cloudflare
TRANSLATION_MODEL=@cf/google/gemma-4-26b-a4b-it
TRANSLATION_CLOUDFLARE_ACCOUNT_ID=<translation-account>
TRANSLATION_CLOUDFLARE_API_TOKEN=<translation-token>
TRANSLATION_TIMEOUT_MS=60000

TRANSLATION_USER_PER_MINUTE=3
TRANSLATION_USER_PER_DAY=20
TRANSLATION_GLOBAL_PER_DAY=60
TRANSLATION_USER_ATTEMPTS_PER_DAY=40
TRANSLATION_GLOBAL_ATTEMPTS_PER_DAY=120
```

- `TRANSLATION_*` is a separate namespace; do not derive production values from
  `LIBREAD_AI_*`.
- The admin stored setting is `translation` and must stay `enabled:false` until launch.
- The existing `ai` setting and the Explain/Summarise credentials are not changed.
- Migration 032 (`translation_usage_daily`) is already additive and applied; no translation
  launch migration is required.

## Opening checklist (separate approved change)

1. Confirm migration 032 and the additive table are present; do not drop it.
2. Store `TRANSLATION_CLOUDFLARE_*` in the production secret store; confirm they are
   translation-only credentials.
3. Set `TRANSLATION_ENABLED=0` while deploying the image, then verify the admin panel shows
   **Kapalı** and submit is disabled.
4. Change only the translation environment/quotas and restart the same image.
5. Have a platform admin open the translation setting from `/admin/settings` with the
   intended quotas: `3/min`, `20/user/day`, `60/global/day`, attempts `40/120`.
6. Verify `/api/config` reports `translationEnabled:true` and a permitted translation request
   reaches the provider. This is a separate launch action; no provider call is made by this
   preparation document.
7. Run the normal admin/catalogue/local acceptance and monitor quota/error counters.

## Closing path

Two independent stops:

1. **Admin stop:** `/admin/settings` → translation card → turn the feature off and save.
   The stored `translation` setting becomes `enabled:false`; requests return
   `translation_disabled` before any provider call.
2. **Environment stop (emergency):** set `TRANSLATION_ENABLED=0` and restart/redeploy the
   same image. The admin panel then shows **Kapalı** and its toggle is disabled, even if the
   stored setting is still true.

The admin stop is immediate for requests; the environment stop is the hard control because
it disables the feature before the admin setting is consulted. Neither path changes the
Explain/Summarise settings or deletes user data.

## Current status

- Production image: v163 / `b83b960`; translation `false`; Belgelerim `true`.
- Language-pair guard PR #115 (`ba468cb`) is not merged/deployed.
- No production translation enablement and no new provider calls in this preparation.
