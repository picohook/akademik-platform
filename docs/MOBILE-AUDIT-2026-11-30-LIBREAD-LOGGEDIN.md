# LibRead giriş yapılmış mobil denetim — 2026-11-30

**Durum: AÇIK — 0 KRİTİK, 0 ORTA, 1 DÜŞÜK, 2 ÖNERİ. Giriş sonrası ekranlar DOĞRULANDI.**

- Hedef: `https://elibrary.libedge.com` (LibRead), **giriş yapılmış** durum.
- Önceki rapor (`MOBILE-AUDIT-2026-11-30-LIBREAD.md`) **girişsiz** durumu kapsar; bu rapor onu **tamamlar**, çelişmez.
- Tarih: 2026-11-30 (Europe/Istanbul).
- Araç: Playwright 1.64.1 + Chromium 1248 (headless, `deviceScaleFactor: 2`).
- Cihazlar: **360×740**, **390×844**, **768×1024**; her biri **TR + EN** → 6 kombinasyon. Ek olarak **1.4.10** için **320×700** (TR+EN).
- Denetim **salt-okunur**: not/vurgu/yer imi/ayar/profil/parola/abonelik değiştirilmedi, dosya yüklenmedi, tema-yazı tipi değiştirilmedi. Paneller yalnızca **açılıp incelendi**.

## Giriş yöntemi (önemli)

Giriş **LibEdge SSO** ile yapıldı; `/api/login` (LibRead yerel yönetici girişi) **kullanılmadı**.

1. `https://elibrary.libedge.com/auth/libedge/start?ctx=individual`
2. Yönlendirme → `https://www.libedge.com/?login=1&next=%2Felibrary%2Fhandoff%3Fstate_hash%3D…&ctx=individual`
3. Giriş formu (`#loginEmail`, `#loginPassword`, `autocomplete=current-password`, submit "Giriş Yap") — **ekran görüntüsü parola alanı boşken alındı** (`sso-01-libedge-login-empty.png`, `passwordValue: ""` doğrulandı).
4. POST → `200` (host `www.libedge.com`), handoff → `https://elibrary.libedge.com/`
5. Sonuç: başlık **"LibRead — Kütüphanem"**, `#loginScreen` gizli, kullanıcı rozeti `test@libedge.com · reader`

**Giriş denemesi: 1 / 2.** Tek denemede başarılı.

## Yetki kontrolü (kural gereği)

| Kontrol | Sonuç |
|---|---|
| Hesap rolü | `reader` — yönetici **değil** |
| `#adminBtn` | `hidden: true` |
| `#openUpload` (dosya yükleme) | `hidden: true` |
| Beklenmedik kurum verisi | **Yok** — kütüphane 11 herkese açık başlık (Dive into Deep Learning vb.) |
| Menü öğeleri | Kütüphane, Favoriler, Okuma geçmişi — yönetim öğesi yok |

Yönetici yetkisi veya beklenmedik veri **görülmedi**; durma koşulu oluşmadı.

## Denetlenen ekranlar

| # | Ekran | Nasıl açıldı | Durum |
|---|---|---|---|
| 1 | LibEdge giriş formu (SSO) | `auth/libedge/start` → yönlendirme | Denetlendi (parola boşken görüntü) |
| 2 | Kütüphane (`/`) — "Kütüphanem." | Giriş sonrası | **VERIFIED** (6/6) |
| 3 | Gezinme menüsü (`#lrOpenNav`) | Düğme | **VERIFIED** (<768 px; 768'de menü kalıcı → N/A) |
| 4 | Okuyucu — içerik | `.open-btn` → `?book=…&page=6` | **VERIFIED** (6/6) |
| 5 | Okuyucu — üst çubuk | Okuyucu açıkken | **VERIFIED** |
| 6 | Okuyucu — alt çubuk (sayfa 6/1151) | Okuyucu açıkken | **VERIFIED** |
| 7 | Okuyucu — içindekiler (`#toggleToc`) | Panel açıldı | **VERIFIED** |
| 8 | Okuyucu — görünüm/ayarlar (`#themeBtn`) | Panel açıldı, **ayar değiştirilmedi** | **VERIFIED** |
| 9 | Okuyucu — arama (`#railSearch`) | Panel açıldı | **VERIFIED** |
| 10 | Favoriler (`[data-view=favorites]`) | Menüden | **VERIFIED** (TR+EN, 390) |
| 11 | Okuma geçmişi (`[data-view=history]`) | Menüden | **VERIFIED** (TR+EN, 390) |
| 12 | Hesap/profil bilgisi (rozet) | Menü | **VERIFIED** (salt görüntüleme) |
| 13 | Not / yer imi listeleri | Yalnızca görüntüleme ("Notlar 0") | **VERIFIED** (boş durum) |


## WCAG 2.2 kontrol tablosu

| Kriter | Durum | Ölçüm |
|---|---|---|
| **2.5.8** Hedef boyutu (en az 24×24) | **VERIFIED — karşılanıyor** | Kütüphane/menü/favoriler/geçmiş: 24 altı hedef **0**. Okuyucu araç çubuğu: en küçük **32×32** (`#themeBtn`, `#moreMenuBtn`), diğerleri 36×36 – 214×38. Yalnız `#readerFocus` (13×13, şeffaf odak hedefi, `aria-label` yok) ve `.toc-fold` (0×0) 24 altı — **gerçek dokunma hedefi değil**. `button.pdf-link` satır içi istisnası. |
| **1.4.3** Kontrast (4.5:1 / büyük 3:1) | **VERIFIED — ihlal yok** | Görünür 120+ metin öğesi tarandı; hesaplanan ihlal **1**, incelemede **yanlış pozitif**: `div.title` "Dive into Deep Learning" beyaz/ beyaz görünüyordu çünkü öğe **1×1 px** (görselin alternatif adı). Gerçek görünür metinlerde ihlal **0**. Kütüphane gövde metni `rgb(52,64,84)` / `rgb(255,255,255)` ≈ **10.6:1**. |
| **1.4.10** Yeniden akış (320 px) | **VERIFIED — yatay kaydırma yok** | 320×700'de `scrollWidth == innerWidth` (320/320), TR ve EN. `overflowX: false`. |
| **1.4.4** Metni yeniden boyutlandırma | **PARTIALLY VERIFIED** | Yatay taşma 320 px'te yok (1.4.10 ile aynı ölçüm). %200 yakınlaştırma ayrıca ölçülmedi. |
| **16 px altı giriş alanı** | **VERIFIED — 1 örnek** | Yazı kabul eden alanların **tamamı 16 px** (`#search` 16, `#libraryYearFrom` 16, `#libraryYearTo` 16). Tek istisna `#librarySort` (`<select>`, 12.5 px) → DÜŞÜK bulgu. Okuyucu içinde form alanı yok. |

### Ölçülen kontrast örnekleri

| Öğe | Renk / arka plan | Oran | Gereken | Sonuç |
|---|---|---|---|---|
| Kütüphane gövde metni | `rgb(52,64,84)` / `rgb(255,255,255)` | ~10.6:1 | 4.5 | Geçer |
| `#librarySort` seçenekleri | tarayıcı varsayılanı (`<select>`) | ölçülmedi (native) | 4.5 | — |
| Okuyucu araç çubuğu etiketleri | `rgb` tarayıcı varsayılanı | ihlal yok | 4.5 | Geçer |

> Not: `<select>` açılır listesinin seçenekleri native olarak çizildiği için DOM üzerinden kontrast **ölçülemedi**; uydurulmadı.

## Doğrulanmayan / kapsam dışı

| Konu | Durum | Neden |
|---|---|---|
| Not ekleme, vurgu, yer imi **oluşturma** | **NOT VERIFIED (kapsam dışı)** | Salt-okunur kural — yalnız mevcut boş listeler görüntülendi. |
| Tema / yazı tipi **değiştirme** | **NOT VERIFIED (kapsam dışı)** | Kural gereği yalnız panel açıldı ve görünüm incelendi. |
| Parola / profil / abonelik değiştirme | **NOT VERIFIED (kapsam dışı)** | Salt-okunur kural. |
| Dosya yükleme akışı | **NOT APPLICABLE** | `reader` rolünde `#openUpload` gizli. |
| Yönetici ekranları | **NOT APPLICABLE** | Hesap yönetici değil. |
| Menü düğmesi @768×1024 | **NOT APPLICABLE** | `#lrOpenNav` yok; menü kalıcı olarak açık (masaüstü düzeni). |
| Ekran okuyucu (NVDA/VoiceOver) ile tam gezinme | **NOT VERIFIED** | Otomatik araçla yapılmadı. |
| Ağ yavaşlığı / çevrimdışı mod | **NOT VERIFIED** | "Çevrimdışı" düğmesi **açılmadı** (durum değiştirir). |

## Konsol ve ağ

| Ölçüm | Sonuç |
|---|---|
| Konsol hataları (kütüphane/okuyucu, 6 kombinasyon) | Oturum öncesi 3× `401` (SSO başlamadan önceki `/api/me` çağrıları) — giriş sonrası **0** |
| Sayfa hatası (`pageerror`) | **0** |

## Çıkış

| Adım | Sonuç |
|---|---|
| Önce | rozet `test@libedge.com · reader`, `#loginScreen` gizli |
| `#logoutBtn` tıklandı | beklenildi |
| Sonra | `#loginScreen` **görünür**, `/api/me` → **401** — oturum gerçekten sonlandı |

Kanıt: `after-logout-390x844.png`

## Sonuç

Giriş sonrası ekranlar (kütüphane, okuyucu içerik/üst-alt çubuk, içindekiler, görünüm, arama, favoriler, okuma geçmişi, hesap rozeti, menü) **360×740 / 390×844 / 768×1024** ve **TR/EN** kombinasyonlarında **KRİTİK ve ORTA bulgu vermedi**. Yatay taşma yok, 2.5.8 karşılanıyor, yazı alanları 16 px. Tek DÜŞÜK bulgu kütüphane sıralama menüsünün 12.5 px olması.

## Bulgular

| ÖNEM | ekran | boyut/dil | sorun | ölçüm / kanıt |
|---|---|---|---|---|
| DÜŞÜK | Kütüphane — sıralama | 360/390/768, TR+EN | `#librarySort` açılır menüsü **12.5 px**. Yazı kabul eden alan değil (`<select>`), bu yüzden 16 px kuralının doğrudan ihlali **değil**; ancak iOS Safari 16 px altı denetimlerde otomatik yakınlaştırma yapabilir. Diğer tüm alanlar 16 px. | `#librarySort` = `select`, `font-size: 12.5px`. Karşılaştırma: `#search` 16 px, `#libraryYearFrom/To` 16 px, `#libraryLanguage` 16 px. Kanıt: `library-390x844-tr.png` |
| ÖNERİ | Okuyucu — üst çubuk | 360×740, TR+EN | 44 px dokunma önerisinin altında kalan düğmeler var (2.5.8 **karşılanıyor**, 24×24 üstü). 360 px'te üst çubuk sıkışık; "Diğer" düğmesi sağ kenara ~4 px kalıyor (kırpılma yok). | `#themeBtn` 77×32, `#moreMenuBtn` 56×32, `#logoutBtn` 48×34, `#raBtn` 63×38 — hepsi ≥24. Kanıt: `reader-360x740-tr.png` |
| ÖNERİ | Okuyucu — PDF içi bağlantılar | Tüm boyutlar | `button.pdf-link` hedefleri **6 px** yüksekliğinde (şeffaf, `position:absolute`, metnin üzerine bindirilmiş). **2.5.8 satır içi istisnası** kapsamında → ihlal sayılmadı; yine de parmakla isabet zor. | `button.pdf-link` = 49×6, 51×6, 74×6… (`opacity:1`, `background: transparent`, `position: absolute`) |
