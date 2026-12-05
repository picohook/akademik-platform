# Kurum markası (kurum modu)

Bir kurum için ayrı çalışan kurulumda (bizim barındırdığımız ya da kurumun kendi sunucusu) giriş
sayfası kurumun adı ve logosuyla açılır.

## Ayarlar

| Ayar | Anlamı |
|---|---|
| `BRAND_MODE` | `institution`: kurum modu. Boş ya da `libedge`: LibEdge görünümü (varsayılan, değişmedi). Başka bir değerle uygulama açılmaz. |
| `BRAND_NAME` | Kurum adı. Kurum modunda zorunlu, en çok 120 karakter. |
| `BRAND_TAGLINE` | İsteğe bağlı kısa alt yazı. |
| `BRAND_LOGO_FILE` | İsteğe bağlı. Sunucudaki (container içindeki) logo dosyasının yolu: PNG, JPEG ya da WebP, en çok 1 MB. SVG kabul edilmez. |
| `SUPPORT_EMAIL` | Alt bilgideki destek bağlantısı. |
| `LOCAL_USER_ADMIN` | `1`: yönetici panelden kullanıcı ekleyip yönetebilir (varsayılan kapalı, bkz. `ADMIN-PANEL.md`). |

Logo dosyası okunamazsa kütüphane logosuz açılır; nedeni uygulama kaydına yazılır
(`[brand] BRAND_LOGO_FILE not used: ...`). Logo ya da ad değişince uygulama yeniden başlatılır.

Docker Compose ile logo dosyasını container'a salt okunur bağlayın, örneğin:

```yaml
    volumes:
      - ./brand/logo.png:/app/brand/logo.png:ro
```

ve `BRAND_LOGO_FILE=/app/brand/logo.png` yazın.

## Kurum modunda ne değişir

- Giriş sayfasında kurum adı ve logosu; "LibEdge" yazısı ve bağlantısı yok.
- E-posta ve parola formu herkese açık gelir ("Yönetici girişi" başlığı yok).
- Uygulama içinde, LibRead logosunun altında kurum adı.
- LibEdge ile giriş (`/auth/libedge/...`) ve herkese açık tanıtım (`/demo`) kapalıdır.
- Araştırma panosuna gönderme kapalıdır; LibEdge sitesi bu kurulumdaki kitap listesini okuyamaz.

Ürün adı (LibRead) ve LibRead simgesi aynı kalır.

## Sınırlar

- Marka kurulum başınadır: aynı kurulumda birden çok kuruma ayrı giriş sayfası yoktur.
- Tarayıcı simgesi ve ana ekrana eklenen uygulama simgesi LibRead simgesidir.
- "Parolamı unuttum" akışı yoktur.
