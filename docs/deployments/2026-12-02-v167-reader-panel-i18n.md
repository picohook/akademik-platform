# 2026-12-02 — v167: reader panel and in-place TR/EN fixes

## Released result

| Item | Value |
| --- | --- |
| Application version | **167** |
| Main merge | `1e88b62a0c0d10e405f7cdebec4ea9d0e8c5be7b` (PR #121) |
| Merge tree | `918d7063cebaec03086cb800647a232617a03406` |
| Image | `libedge-oracle-v167:1e88b62-arm64` |
| Image ID | `sha256:6158817f22722e7ebac39cb7f7a2ca258cf79c6dd8e2f9e2f908a33fc6f1a5d4` |
| Base image | `libedge-oracle-v166:8304e92-arm64` |
| Live container | `libedge-oracle-v136-web` |
| Primary rollback | `libedge-oracle-v136-web-before-v167` — v166, stopped |
| Rollback image | `libedge-oracle-v166:8304e92-arm64`, `sha256:a16c2e5f8e5e47e8468639e677311f7a22c0537e459ca81dd3caecb4acabef42` |
| Migrations | none in v167 |
| Translation | **Beta open**, unchanged |
| Quotas | 3/min, 20/user/day, 60/global/day; attempts 40/120 |
| Local documents | enabled |

## Behavior

- Footer panel toggle now controls the reader navigation panel (`tocPanel`), not the
  catalogue sidebar. It sits beside the bookmark, with synchronized visible label,
  tooltip, `aria-label`, `aria-controls` and `aria-expanded`.
- Language switching is in-place on library, reader, documents, notes and admin screens;
  it does not reload the page. Selection, draft, user note text, reading position,
  document identity and translation source/target choices are preserved.
- `Çevir`/`Translate` dictionary entry added; `t()` supports parameter interpolation.
- Folder refresh stores `{new, changed, missing}` and renders the parameterized sentence
  in the active language.
- User-content containers are excluded from generic DOM translation.
- Admin language repaint preserves unsaved form fields/selections and keeps the leave
  guard active.

## Acceptance

```text
reader-local-epub-panel.browser       78 checks PASS
reader-panel-i18n.browser            216 checks PASS
reader-language-preservation           8 checks PASS
admin-language-unsaved.browser         9 checks PASS
documents-page.browser                39 checks PASS
translation-ui.browser                56 checks PASS
translation-ui-epub.browser           18 checks PASS
i18n-language                          4/4 PASS
```

Live v167 acceptance (production, temporary reader, local browser data only):

- Three designs: classic, light, salon.
- Desktop and 390px: panel open → close → reopen, matching visible/aria/label states,
  bookmark visible and no overlap.
- `Çevir` ↔ `Translate` in all designs; **0** `/api/translation` requests from language
  changes.
- Folder summary TR→EN→TR: parameterized sentences changed correctly without reload.
- Sidebar labels changed with the language.
- No existing user documents/notes and no audit rows were modified; the temporary live
  reader was removed.

## Rollback

Primary rollback is v166:

```text
container: libedge-oracle-v136-web-before-v167  (stopped)
image:     libedge-oracle-v166:8304e92-arm64
image ID:  sha256:a16c2e5f8e5e47e8468639e677311f7a22c0537e459ca81dd3caecb4acabef42
```

v167 has no migration, so rollback is application-only. The v166 image/container and
the deeper v165 rollback remain preserved. The admin form and reader selection
preservation do not change database state.
