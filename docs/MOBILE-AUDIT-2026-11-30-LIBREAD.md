# LibRead mobil uyumluluk denetimi — 2026-11-30

> **Not (2026-12-29):** Bu rapor PR #101'de kaynak gösterildi ama o tarihte commit edilmemişti. #101 (2026-11-30) giriş alanlarını 16 px yaptı, görünür etiket ekledi ve altbilgi kontrastını düzeltti. Kalan bulgular bu notta yeniden doğrulanmadı. Aşağıdaki "Durum" satırı denetim günündeki durumdur.

**Durum: AÇIK — 3 ORTA, 4 DÜŞÜK bulgu. Giriş sonrası ekranlar DOĞRULANMADI.**

- Hedef: `https://elibrary.libedge.com` (LibRead), yalnız herkese açık sayfalar.
- Denetim **salt-okunur**. Giriş denemesi, hesap oluşturma, form gönderme, kitap açma **yapılmadı**; veri oluşturulmadı/silinmedi/gönderilmedi.
- Tarih: 2026-11-30 (Europe/Istanbul). Site yanıtı `200`, `CF-RAY a629d4addeab847a-MXP`.
- Araç: Playwright 1.64.1 + Chromium 1248 (headless, `deviceScaleFactor: 2`, `isMobile`, `hasTouch`).
- Cihazlar: **360×740**, **390×844**, **768×1024**. Her biri için dil **TR + EN**; tema **light** ve **salon** (ayrıca `classic` doğrulaması). Toplam **12 kombinasyon**.
- Yöntem: `documentElement.scrollWidth > innerWidth`, her görünür öğe için `getBoundingClientRect()`, hedef genişlik/yükseklik, `getComputedStyle` ile WCAG AA kontrast hesabı, `elementFromPoint` ile örtme kontrolü, ağ/konsol dinleyicileri.

**Koyu tema:** Ürün koyu tema sunmuyor. `prefers-color-scheme: dark` kuralı **0**; üç tasarımın arka planı `#f8f9fc` / `#f7f3eb` / `#fafbf8` — hepsi açık. "Koyu tema" kontrolü **N/A**.

## Denetlenen sayfalar (sorun-yok iddialarının kapsamı)

| # | Sayfa | Nasıl açıldı | Durum |
|---|---|---|---|
| 1 | Kök `/` — ürün tanıtım + giriş ekranı (`div#loginScreen.login-screen.product-screen`) | Tarayıcıda açıldı, 12 kombinasyon | Denetlendi |
| 2 | `/` arka plan çalışma alanı (`div.lr-workspace`, `aside#lrSidebar`) | Giriş ekranının (`z-index:100`) altında kalıyor | **DOĞRULANMADI (giriş gerekir)** |
| 3 | Kütüphane listesi, kitap okuyucu (PDF/EPUB), notlar, hesap | Erişim yok | **DOĞRULANMADI (giriş gerekir)** |
| 4 | Ayrı hata sayfası | Herkese açık böyle bir rota bulunamadı | **DOĞRULANMADI** |

Girişsiz **herkese açık katalog yok**: `/` yalnızca tanıtım + giriş ekranı gösteriyor.

## Bulgular

| ŞİDDET | sayfa | boyut/tema/dil | sorun | kanıt (ölçülen değer / selector) |
|---|---|---|---|---|
| ORTA | `/` giriş ekranı | 360×740, 390×844, 768×1024 / light+salon / TR+EN | Giriş alanları **12 px**. iOS Safari 16 px altındaki alana odaklanınca otomatik sayfa yakınlaştırması yapar; form kayar, kullanıcı elle geri yakınlaştırmak zorunda kalır. | `#loginEmail` `font-size: 12px`; `#loginPassword` `font-size: 12px` (6/6 kombinasyonda aynı). Kanıt: `mobile-evidence/2026-11-30-libread/ort-1-12px-alanlar-390x844.png` |
| ORTA | `/` giriş ekranı | 360×740, 390×844 | Giriş formu **ilk ekranda görünmüyor**. 360'ta form üstü `y=589`, `#ssoLogin` `y=882`; 390'da form üstü `y=559`, `#ssoLogin` `y=821`. İlk ekranın tamamı tanıtım metni; giriş için kaydırmak zorunlu. | `#loginScreen.scrollHeight` = 1788 px (360), 1702 px (390); `#ssoLogin top` = 882 / 821. Kanıt: `ort-1-giris-390x844-ilk-ekran.png`, `ort-2-giris-form-360x740.png` |
| ORTA | `/` giriş ekranı | 360×740, 768×1024 / tüm tema+dil | Alanların **görünür etiketi yok** ve **erişilebilir adı da yalnız placeholder**. `label[for]` sayısı 0, `aria-label` yok. Placeholder odak/yazım sırasında kaybolunca alanın ne olduğu anlaşılmıyor. | `#loginEmail`: `labelCount=0`, `ariaLabel=null`, yalnız `placeholder="E-posta"`; `#loginPassword`: `placeholder="Parola"`. Kanıt: `ort-3-etiket-yok-390x844.png` |
| DÜŞÜK | `/` giriş ekranı | 360×740, 768×1024 / tüm tema+dil | "LibEdge ürünleri" bağlantısı **24×24 altı** (WCAG 2.2 SC 2.5.8). | `header.product-header > a:nth-child(2)` = **101×21** |
| DÜŞÜK | `/` giriş ekranı | 360×740, 390×844 / tüm tema+dil | Dil değiştirici küçük: 31×24, `font-size: 10.5px`. | `button.lang-link` = **31×24** |
| DÜŞÜK | `/` giriş ekranı | tüm boyutlar / tüm tema+dil | Altbilgi metni WCAG AA altında: **4.01:1** (gereken 4.5:1), 12 px. | `.product-footer span` `color: rgb(107,125,112)` / `bg: rgb(246,245,239)` |
| DÜŞÜK | `/` giriş ekranı | 360×740 | 44×44 önerisinin altında iki hedef daha. | `a.product-explore` = **156×24**; `form.login-card button.primary[type=submit]` = **254×42** |

## Ölçümle doğrulanan "sorun yok" kontroller

| Kontrol | Sonuç | Ölçüm |
|---|---|---|
| Yatay taşma | Sorun yok | 12/12 kombinasyonda `scrollWidth == innerWidth` (360/360, 390/390, 768/768). Sayfa sonuna kaydırmadan sonra da taşma yok. |
| `meta viewport` | Sorun yok | `width=device-width, initial-scale=1`; `user-scalable=no` / `maximum-scale=1` **yok** — yakınlaştırma engellenmiyor. |
| 24×24 altı hedef | 1 adet (DÜŞÜK'te) | 360×740'ta 227 görünür hedef; 24 altı yalnız "LibEdge ürünleri". |
| Satır yüksekliği | Sorun yok | 14 gövde metni öğesinin tamamı `line-height/font-size ≥ 1.5`; 1.3 altı **0**. |
| Form alanı sığması ve türü | Sorun yok | `#loginEmail` 254×40 (360) / 209×40 (768), dikey taşma yok. `type=email`, `type=password`, `autocomplete=username/current-password` doğru. |
| Sabit/yapışkan öğe içeriği kapatıyor mu | Sorun yok | Giriş ekranında görünür sabit öğe yalnız `#loginScreen` (`z-index:100`); `a.skip-link` `top:-100` (ekran dışı). Sayfa sonunda altbilgi alt satırı `y=708` (740), `y=812` (844), `y=992` (1024); `elementFromPoint` altbilgiyi döndürüyor — örtme yok. |
| Görsel / tablo taşması | Sorun yok | Taşan `img/video/iframe` **0**, `table` **0**, `pre/code` **0**. |
| Konsol hatası / kırık kaynak | Sorun yok | 31 istek: 30 × `200`, 1 × `401 /api/me` (girişsiz ziyaretçinin beklenen yanıtı). `requestfailed` **0**. Konsolda 1 `error` (aynı 401) + 1 `verbose` (tarayıcı şifre-formu ipucu). Gerçek JS hatası yok. |
| i18n | Sorun yok | `uiLang=en` iken `documentElement.lang="en"`, metinler İngilizce; TR'de `lang="tr"` (390/768 doğrulandı). |
| Tema uygulanması | Sorun yok | `light`/`salon`/`classic` üçü de `data-design` ile uygulanıyor; kart `rgb(255,253,248)`, vurgu `rgb(31,92,74)`. |

## DOĞRULANMADI

- **Menü (hamburger) aç/kapa, klavye ve odak tuzağı:** `#lrOpenNav` (36×36) ve `#lrCloseNav` (32×36) DOM'da var, ancak giriş ekranının (`z-index:100`, tam ekran) altında kalıyor. `elementFromPoint` merkezlerinde `#lrWorkspace` döndü; Playwright tıklaması 6 sn zaman aşımına uğradı. Bu menü **giriş sonrası** çalışma alanına ait → **giriş gerekir**.
- Kütüphane listesi, kitap okuyucu, notlar, yönetici ekranları → **giriş gerekir**.
- Gerçek iOS Safari otomatik yakınlaştırması: emülasyonla ölçüldü (12 px < 16 px), fiziksel cihazda gözlenmedi.
- Ekran okuyucu (VoiceOver/TalkBack): denenmedi.
- 200%/400% yakınlaştırma ve forced-colors modu: bu oturumun kapsamı dışı, denenmedi.

## Öneriler (öncelik sırası)

1. `#loginEmail` / `#loginPassword` `font-size` ≥ `16px` yapın (ORTA-1).
2. Mobilde formu ilk ekranın içine alın: tanıtım bloğunu kısaltın veya formu yukarı taşıyın (ORTA-2).
3. Alanlara `<label for>` ile görünür etiket ve `aria-label` ekleyin (ORTA-3).
4. "LibEdge ürünleri" (101×21), dil değiştirici (31×24), "LibRead hakkında" (156×24) ve "Giriş yap" (254×42) hedeflerini ≥ 44×44 yapın.
5. Altbilgi metin rengini koyulaştırın (≥ 4.5:1).

## Kapsam dışı bırakılanlar (bilgi)

`#editForm`, `#uploadForm`, `#grantForm`, `#passwordForm`, `#adminAiForm`, `#hlComposer` formları DOM'da duruyor ve girişli ekranlara ait; bu denetimde **ölçülmedi** (giriş gerekir).

Kanıt görselleri: `docs/mobile-evidence/2026-11-30-libread/`.

