# 2026-12-01 — v163: SSO campus-NAT start/failure budgets

## Released result

| Item | Value |
| --- | --- |
| Application version | **163** |
| Release code / build SHA | `b83b960a797614a39aabbd5216f6b39be6020934` |
| Merge | `b83b960` — PR #114 merged into main |
| Image | `libedge-oracle-v163:b83b960-arm64` |
| Image ID | `sha256:18c70074603cf0e3d950cfbe363ea2d178094b6de58c8577408893e301423f1c` |
| Image labels | revision `b83b960…`, version `163`, created `2026-12-01` |
| Base image | `libedge-oracle-v162:243bfa1-arm64` |
| Live container | `libedge-oracle-v136-web` |
| Live config | `163` / `b83b960…`; `translationEnabled:false`; `localDocumentsEnabled:true` |
| Health | `ok`, `db` |
| Primary rollback | `libedge-oracle-v136-web-before-release-b83b960` — v162, stopped |
| Rollback image | `libedge-oracle-v162:243bfa1-arm64`, `sha256:bcda4b18…` |
| DB migration | **none this release**; 032 remains applied, unchanged |
| Translation | **off** (`TRANSLATION_ENABLED=0`; no `translation` admin setting) |

## Change — #114

`GET /auth/libedge/start` and `POST /auth/libedge/callback` no longer share one
20/15-minute attempt counter.

Counter contract:

```text
GET  /auth/libedge/start   -> ssoStartAttempts +1
POST callback, success     -> ssoFailureAttempts +1 then -1; ssoStartAttempts unchanged
POST callback, failure     -> ssoFailureAttempts +1; ssoStartAttempts unchanged
```

Limits:

- **120 starts per IP per 15 minutes.** A successful login spends **one** start and its
  successful callback does **not** spend a start, so the ceiling is **120 successful
  logins/IP/15 min** (not 60; the old 60 figure belonged to the shared two-request budget).
- **20 failed callbacks per IP per 15 minutes.** A success refunds only its own failure
  reservation and does not clear earlier failures.
- **Explicit consequence:** after 20 failed callback attempts from one IP, **valid logins
  from that same IP are temporarily blocked too** with 429 + `Retry-After` until the
  15-minute window resets. This is the trade-off that keeps the abuse budget intact for
  campus NAT.
- `clientIp()` / `CF-Connecting-IP` is the identity; `X-Forwarded-For` is still never read.
  A client-supplied forwarding header cannot create a fresh budget.

## Tests

```text
sso-http.integration       134 checks PASS
SSO unit                    34/34 PASS
```

Small-limit HTTP test (`NODE_ENV=test`, start 3 / failure 2):

- 3 starts accepted, 4th **429**
- 3 full successful logins; 4th start **429** (successful callback did not consume start)
- fail → success → fail → success → fail: failures survive successes; success at limit 429
- 5 successful callbacks then 2 failures fit; 3rd **429** (no negative reservation)
- 4 concurrent starts: 3×302 + 1×429
- 3 concurrent failures: 2×403 + 1×429
- forged `X-Forwarded-For`: **429**

## Live acceptance — 2026-12-01

Public and host-local config were fetched at **20:14Z** and matched:

```json
{"version":"163","buildSha":"b83b960…","translationEnabled":false,
 "localDocumentsEnabled":true}
```

- `/api/health`: `ok`, `db`.
- Existing admin SSO session (`altan@libedge.com`, role admin) is valid; no failed login
  attempts were made.
- Admin `/admin/settings`: translation card **Kapalı**, toggle disabled.
- Catalogue PDF opened; catalogue EPUB opened.
- No page JavaScript errors.
- **Fresh SSO-login limitation:** a new `/auth/libedge/start?ctx=institution` was opened.
  LibEdge had no active site session in the test browser, so it redirected to
  `https://www.libedge.com/?login=1...` and no callback was posted. This consumed one start
  slot and **zero failed-callback slots**. A fresh end-to-end SSO credential login therefore
  was not completed; the existing real admin SSO session and isolated SSO tests were used.
- No production failed-login budget test was run.

## Rollback

```bash
sudo docker stop libedge-oracle-v136-web
sudo docker rename libedge-oracle-v136-web libedge-oracle-v136-web-v163-failed-b83b960
sudo docker rename libedge-oracle-v136-web-before-release-b83b960 libedge-oracle-v136-web
sudo docker start libedge-oracle-v136-web
```

Primary rollback is v162 `243bfa1`; v161 and v160 containers/images remain as deeper
rollbacks. No DB migration is rolled back; 032 is additive and remains.

## Constraints

- Translation was not enabled; no real provider call.
- No 48-example pilot was run.
- New migration: none (032 unchanged).
