# Anahtar teslim kurulum (kurumun kendi sunucusu)

Tek sunucu, tek kurum. Dosyalar: `docker-compose.turnkey.yml`, `.env.turnkey.example`,
`db/setup.mjs`, `infra/Caddyfile.turnkey`.

> **Durum:** Kuruma teslime henüz hazır değil; aşağıdaki "Bilinen eksikler" bölümüne bakın.
> 2026-12-05'te bir Windows bilgisayarda Docker ile kurulum, güncelleme, yeniden başlatma ve
> yedek denendi (`localhost`, 8088/8443 portlarıyla). 80/443 ile açılış ve gerçek alan adında
> otomatik sertifika **denenmedi**.

Bu kurulum **kurum modunda** açılır (giriş sayfasında kurumun adı, LibEdge bağlantısı yok,
bkz. [KURUM-MARKASI.md](KURUM-MARKASI.md)) ve yönetici kendi kullanıcılarını ekleyebilir
(`LOCAL_USER_ADMIN`, bkz. [ADMIN-PANEL.md](ADMIN-PANEL.md)). İkisi de Compose dosyasında
hazır gelir.

## 1. Gereksinimler

- Docker ve Docker Compose bulunan bir sunucu
- Kütüphane adresi için DNS kaydı (ör. `kutuphane.universite.edu.tr`)
- Açık 80 ve 443 portları (sertifika otomatik alınır). Bu portları başka bir program ya da
  kapsayıcı kullanıyorsa kurulum başlamaz.
- Aynı makinede `libread` adlı başka bir Compose projesi olmamalı (`docker compose ls -a` ile
  bakın); bu dosya o adı kullanır.
- Yedekler için ayrı disk ya da sunucu dışında bir kopya

## 2. Ayarlar

`.env.turnkey.example` dosyasını `.env.turnkey` adıyla kopyalayıp boş değerleri doldurun.

PowerShell:

```powershell
Copy-Item .env.turnkey.example .env.turnkey
```

Linux:

```bash
cp .env.turnkey.example .env.turnkey
```

- Üç gizli değer (`POSTGRES_PASSWORD`, `APP_DB_PASSWORD`, `SESSION_SECRET`) birbirinden
  farklı, uzun ve rastgele olmalı; yalnız harf ve rakam kullanın. `@ : / #` gibi karakterler
  bağlantı adresini bozar. Veritabanı `POSTGRES_PASSWORD` ile ilk açılışta kurulur; sonradan
  dosyada değiştirmek veritabanındaki parolayı değiştirmez.
- `APP_DB_PASSWORD` en az 16, `SESSION_SECRET` en az 32, `ADMIN_PASSWORD` en az 12 karakter.
- `ADMIN_EMAIL` yalnız İngilizce harfler içermeli.
- `INSTITUTION_NAME` giriş sayfasında görünür; en çok 120 karakter.
- Logo (isteğe bağlı): dosyayı `brand` klasörüne koyup `BRAND_LOGO_FILE=/app/brand/logo.png`
  yazın. PNG, JPEG ya da WebP, en çok 1 MB.

## 3. İlk açılış

```
docker compose --env-file .env.turnkey -f docker-compose.turnkey.yml up -d --build
```

`setup` servisi veritabanını kurar, ilk yöneticiyi oluşturur ve kapanır. Sonucu görmek için:

```
docker compose --env-file .env.turnkey -f docker-compose.turnkey.yml logs setup
```

Kayıtta `recorded without running` (yeni veritabanında bazı eski güncellemelerin
çalıştırılmadan işaretlenmesi) ve numaralarda atlama olması normaldir. Başarılı kurulumun son
satırı `setup complete` olur; hata varsa `setup failed:` ile yazılır.

Sonra `https://ADRESINIZ` adresinde yönetici e-postası ve parolasıyla girin (giriş formu açık
gelir) ve `.env.turnkey` içindeki `ADMIN_PASSWORD` değerini silin. Demo hesap ve demo kitap
yüklenmez. Kullanıcılar **Yönetim → Kullanıcılar** sayfasından tek tek ya da CSV ile eklenir.

`ADMIN_EMAIL` adresini yanlış yazıp giriş yapamıyorsanız ve henüz hiçbir veri girmediyseniz,
`.env.turnkey` dosyasını düzeltip kurulumu baştan yapın. **`down -v` bütün veriyi siler**;
kullanımdaki bir kurulumda çalıştırmayın:

```
docker compose --env-file .env.turnkey -f docker-compose.turnkey.yml down -v
docker compose --env-file .env.turnkey -f docker-compose.turnkey.yml up -d --build
```

## 4. Güncelleme

1. Yedek alın (bölüm 5).
2. Yeni sürümün dosyalarını yerleştirin ve `.env.turnkey` içindeki `APP_VERSION` değerini yazın.
3. Uygulamayı durdurun, sonra yeniden derleyip başlatın:

```
docker compose --env-file .env.turnkey -f docker-compose.turnkey.yml stop web
docker compose --env-file .env.turnkey -f docker-compose.turnkey.yml up -d --build
```

`setup` yalnız bekleyen veritabanı güncellemelerini uygular; yönetici ve parolası değişmez.

## 5. Yedek

Windows sunucuda:

```powershell
.\scripts\backup.ps1 -ComposeFile docker-compose.turnkey.yml -EnvFile .env.turnkey
```

Kurulumu `-p BASKA_AD` ile başlattıysanız yedekten önce aynı adı verin, yoksa betik çalışan
kurulumu bulamaz: PowerShell'de `$env:COMPOSE_PROJECT_NAME = "BASKA_AD"`.

Yedek otomatik **değildir**; zamanlanmış görev ekleyin ve kopyayı sunucu dışına alın.
`.env.turnkey` dosyasını da güvenli bir yerde saklayın. Linux için hazır yedek betiği ve
bu kurulumdan geri yükleme provası henüz yoktur.

## 6. Notlar

- Önde kendi ters vekil sunucunuzu kullanacaksanız `CF-Connecting-IP` başlığını gerçek
  istemci adresiyle **üzerine yazmalıdır** (`infra/Caddyfile.turnkey` bunu yapar). Aksi
  halde hatalı giriş sınırı aşılabilir.
- `db/setup.mjs` yalnız boş ya da kendi kurduğu veritabanında çalışır; başka bir
  veritabanını reddeder.
- LibEdge girişi ve çeviri/yapay zekâ ayarları tanımlanmadığı için kapalıdır.
- `/api/config` içindeki `buildSha` boş görünür; sürümü `APP_VERSION` belirtir.

## Bilinen eksikler

- E-posta ile davet, "parolamı unuttum" ve ilk girişte zorunlu parola değişimi yok. Yönetici,
  başkalarının parolasını panelden yeniler.
- Tek yönetici parolasını unutursa hazır bir kurtarma yolu yok (`setup` var olan yöneticiye
  dokunmaz). Kurulumdan hemen sonra **ikinci bir yönetici** ekleyin.
- Uygulama imajında `/demo/` örnek dosyaları duruyor; kurum modunda sunulmaz.
- Tarayıcı ve ana ekran simgesi LibRead simgesidir.
- Paketlenmiş teslim biçimi, lisans dosyası, otomatik yedek ve kaynak ihtiyacı ölçümü yok.
