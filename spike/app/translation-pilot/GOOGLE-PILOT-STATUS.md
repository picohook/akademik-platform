# Google Cloud Translation Advanced — pilot durumu

**Tarih:** 2026-12-01  
**Durum:** API etkinleştirildi; **48/48 teknik çağrı tamamlandı**. İnsan kalite değerlendirmesi yapılmadı; `PASS` değil.

## Proje / hesap

```text
active account:  agursel@gmail.com
project:         libedge-drive-integration (819576189288)
billing:         getBillingInfo OK — billingEnabled: true
service:         translate.googleapis.com — state: ENABLED
quota project:   libedge-drive-integration
```

- `altan@libedge.com` bu projede servis/faturalandırma okuma izinlerine sahip değildi.
- `agursel@gmail.com` ile proje düzeyi `getBillingInfo`, servis durumu ve kota okunabildi.
- `testIamPermissions` şu izinleri doğruladı:
  - `cloudtranslate.generalModels.predict`
  - `cloudtranslate.generalModels.get`
  - `cloudtranslate.locations.get`
  - `serviceusage.services.use`

## Yapılan tek değişiklik

Proje yöneticisi yetkisiyle **yalnız Cloud Translation API** etkinleştirildi:

```text
translate.googleapis.com: DISABLED → ENABLED
```

- Yeni faturalandırma hesabı açılmadı.
- Kota artırımı yapılmadı.
- Servis hesabı/anahtarı oluşturulmadı.
- Başka Google servisi etkinleştirilmedi.
- Pilot hesabına Service Usage Admin verilmedi.

## Quota project düzeltmesi

İlk 48 çağrı, OAuth isteğinde `x-goog-user-project` olmadığı için `403 SERVICE_DISABLED / quota project` döndü. Tek bir tanılama çağrısı nedeni gösterdi; adaptöre

```text
x-goog-user-project: libedge-drive-integration
```

eklendi. Pilot **bir kez** yeniden çalıştırıldı; otomatik retry döngüsü yok.

## Pilot sonucu

| Metrik | Değer |
|---|---:|
| İstenen | 48 |
| Başarılı | **48** |
| Hata | **0** |
| Hata oranı | **0%** |
| Ortalama gecikme | **309 ms** |
| Medyan | 321 ms |
| p95 | 430 ms |
| En düşük / en yüksek | 143 / 699 ms |
| Giriş karakteri | **10.257** |
| Çıktı karakteri | 11.000 |
| Tahmini liste maliyeti | **~$0,21** (`~$20/1M karakter`; mevcut billing) |

İlk 403’lü 48 istek **teknik altyapı hatasıydı**, kalite hatası değil. Nihai pilot 48/48 başarılıdır; yine de insan değerlendirmesi olmadan kalite `PASS` değildir.

## Gözlenen çeviri sorunları — ön inceleme

İnsan puanlaması değildir; yalnızca açık hata taramasıdır.

- **Kritik sayı hatası:** `long-tr-500`: 128 öğrenci → “Twelve undergraduate students” (128→12).
- **Kritik sayı hatası:** `long-tr-2000`: 312 öğrenci → “Thirty-two undergraduate students” (312→32).
- `construct validity` → “yapısal geçerlilik”; yaygın karşılık “yapı geçerliliği”.
- `randomized controlled trial` → “randomized controlled experiment” (standart terim değil).
- Tek kelimelerde bağlam yetersizliği: `significant` → “önemli”, `bias` → “ön yargı”; istatistiksel anlam kaybı.
- Belirgin son-cümle atlaması görülmedi; yine de cümle atlama/ekleme insan tarafından ayrıca puanlanmalı.

## Kör karşılaştırma tablosu

- [blind-comparison.csv](blind-comparison.csv): 48 satır.
- Kaynak metin + çeviri yönü görünür.
- Sağlayıcı adı yok.
- A/B sırası her örnek için ayrı rastgeleleştirildi.
- 47/48 çift tam; `word-tr-04` m2m100 sağlayıcı hatası nedeniyle bir taraf `[ÇEVİRİ ALINAMADI]`.
- Koordinatör eşlemesi `pilot-output/blind-key.coordinator.json` içinde ve commit edilmedi.

## İnsan değerlendirmesi

**YAPILMADI.** `threshold_result: NOT_EVALUATED`. Beş boyutlu rubrik ve ayrı dosyalar:

- `evaluation-words.csv` (10)
- `evaluation-terms.csv` (10)
- `evaluation-passages.csv` (28)

PASS kararı, insan puanları ve kritik hata kontrolü tamamlanmadan verilemez.

## Üretim sınırı

Production entegrasyonu yok; admin/kullanıcı arayüzü dosyalarına dokunulmadı. Sağlayıcı otomatik değiştirilmedi.
