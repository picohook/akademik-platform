# Anahtar teslim kurulum (kurumun kendi sunucusu)

Tek sunucu, tek kurum. Dosyalar: `docker-compose.turnkey.yml`, `.env.turnkey.example`,
`db/setup.mjs`, `infra/Caddyfile.turnkey`.

> **Durum:** Kuruma teslime henüz hazır değil. Yönetici başka kullanıcı **ekleyemiyor**;
> aşağıdaki "Bilinen eksikler" bölümüne bakın. Veritabanı kurulumu ve uygulama gerçek
> PostgreSQL ile denendi; Docker imajlarının derlenmesi ve Compose ile uçtan uca açılış
> henüz denenmedi.

## 1. Gereksinimler

- Docker ve Docker Compose bulunan bir sunucu
- Kütüphane adresi için DNS kaydı (ör. `kutuphane.universite.edu.tr`)
- Açık 80 ve 443 portları (sertifika otomatik alınır)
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
  farklı, uzun ve rastgele olmalı; yalnız harf ve rakam kullanın.
- `APP_DB_PASSWORD` en az 16, `SESSION_SECRET` en az 32, `ADMIN_PASSWORD` en az 12 karakter.
- `ADMIN_EMAIL` yalnız İngilizce harfler içermeli.

## 3. İlk açılış

```
docker compose --env-file .env.turnkey -f docker-compose.turnkey.yml up -d --build
```

`setup` servisi veritabanını kurar, ilk yöneticiyi oluşturur ve kapanır. Sonucu görmek için:

```
docker compose --env-file .env.turnkey -f docker-compose.turnkey.yml logs setup
```

Sonra `https://ADRESINIZ` adresinden yönetici hesabıyla girin ve `.env.turnkey` içindeki
`ADMIN_PASSWORD` değerini silin. Demo hesap ve demo kitap yüklenmez.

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

## Bilinen eksikler

- Yönetici kullanıcı ekleyemiyor, davet gönderemiyor, parola sıfırlayamıyor.
- Giriş ekranında ve bazı başlıklarda "LibEdge" adı ve LibEdge giriş düğmesi görünüyor.
- Uygulama imajında `/demo/` sayfası ve örnek dosyalar duruyor.
- Paketlenmiş teslim biçimi, lisans dosyası, otomatik yedek ve kaynak ihtiyacı ölçümü yok.
